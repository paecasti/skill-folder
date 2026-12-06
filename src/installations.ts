import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Catalog, CatalogData, getSkill, Installation, Skill } from './catalog';
import {
  CheckCancelled, checkedDirectory, cleanStaging, entry, fingerprint, identityOf, overlaps, portableSegment,
  publishDirectory, samePath,
} from './filesystem';
import { readSkill, skillTitle, validInstallationName } from './manifest';

export type InstallationState = 'available' | 'installed' | 'occupied' | 'conflict' | 'modified' | 'updated' | 'pending';
export const defaultSkillsPath = '.agents/skills';

export function skillsDirectory(root: string, configured: string): string {
  const segments = configured.split(/[/\\]/u);
  if (!segments.every(portableSegment)) throw new Error('Configura una ruta relativa válida para las skills del proyecto.');
  return path.join(root, ...segments);
}

export function destinationFor(root: string, configured: string, name: string): string {
  if (!validInstallationName(name)) throw new Error('El nombre de instalación no es válido.');
  return path.join(skillsDirectory(root, configured), name);
}

export async function inspect(record: Installation, skill?: Skill): Promise<InstallationState> {
  if (record.staging || record.retiring) return 'pending';
  let hash: string;
  try {
    await checkedDirectory(record.root, path.dirname(record.destination));
    const stat = await entry(record.destination);
    if (!stat) return 'available';
    if (identityOf(stat) !== record.identity) return 'conflict';
    try {
      hash = await fingerprint(record.destination);
    } catch {
      return identityOf(await entry(record.destination)) === record.identity ? 'modified' : 'conflict';
    }
    if (identityOf(await entry(record.destination)) !== record.identity) return 'conflict';
    if (hash !== record.fingerprint) return 'modified';
  } catch {
    return 'conflict';
  }
  if (skill) {
    const originHash = await fingerprint(skill.origin.directory).catch(() => undefined);
    if (originHash && originHash !== hash) return 'updated';
  }
  return 'installed';
}

function removeRecord(data: CatalogData, record: Installation): void {
  data.installations = data.installations?.filter(entry => entry !== record);
}

async function recoverPending(data: CatalogData, root?: string): Promise<void> {
  for (const record of data.installations ?? []) {
    if (root && !samePath(record.root, root)) continue;
    if (record.retiring) {
      const { directory, identity } = record.retiring;
      assertTemporary(record.root, directory);
      await checkedDirectory(record.root, path.dirname(record.destination));
      const held = path.join(directory, 'skill');
      const heldEntry = await entry(held);
      if (heldEntry) {
        if (identityOf(await entry(directory)) !== identity || identityOf(heldEntry) !== record.identity || await entry(record.destination)) {
          throw new Error(`No se pudo restaurar la retirada interrumpida. La copia original sigue en ${held}.`);
        }
        await publishDirectory(held, record.destination);
      }
      await cleanStaging(directory, identity);
      delete record.retiring;
    }
    if (!record.staging) continue;
    const { directory, identity } = record.staging;
    assertTemporary(record.root, directory);
    await checkedDirectory(record.root, path.dirname(record.destination));
    const stat = await entry(record.destination);
    const published = !!record.fingerprint && identityOf(stat) === record.identity;
    const ownStage = identityOf(await entry(directory)) === identity;
    if (ownStage) await cleanStaging(directory, identity);
    delete record.staging;
    const skill = data.skills.find(item => item.id === record.skillId);
    if (published && skill) skill.installationName ??= path.basename(record.destination);
    if (!published && (ownStage || !stat || !record.fingerprint)) removeRecord(data, record);
  }
}

function assertTemporary(root: string, directory: string): void {
  if (!samePath(path.dirname(directory), root) || !path.basename(directory).startsWith('.pluginskills-')) {
    throw new Error('La ruta temporal registrada no es válida.');
  }
}

export async function reconcile(catalog: Catalog, root: string): Promise<void> {
  const snapshot = await catalog.read();
  if (!snapshot.installations?.some(record => samePath(record.root, root) && (record.staging || record.retiring))) return;
  await catalog.update(data => recoverPending(data, root));
}

export interface Backup {
  parent: string;
  name: string;
  excluded: string[];
}

async function saveBackup(record: Installation, data: CatalogData, backup: Backup, hash: string): Promise<void> {
  if (!portableSegment(backup.name)) throw new Error('Escribe un nombre de carpeta válido para el respaldo.');
  const parent = await fs.realpath(backup.parent);
  if (!samePath(parent, backup.parent)) throw new Error('El destino del respaldo cambió.');
  const destination = path.join(parent, backup.name);
  const excluded = [record.destination, ...backup.excluded,
    ...(data.installations ?? []).map(item => path.dirname(item.destination)),
    ...data.skills.map(skill => skill.origin.directory)];
  const components = destination.toLowerCase().split(path.sep);
  const discoveryPath = components.some((name, index) => components[index + 1] === 'skills' &&
    ['.agents', '.claude', '.codex', '.github', '.cursor', '.copilot'].includes(name));
  if (discoveryPath || excluded.some(directory => overlaps(directory, destination))) {
    throw new Error('Elige un respaldo separado del origen, el destino y las rutas de skills.');
  }
  if (await entry(destination)) throw new Error(`La carpeta de respaldo ya existe: ${destination}`);
  const staging = await fs.mkdtemp(path.join(parent, '.pluginskills-'));
  const identity = identityOf(await entry(staging));
  if (!identity) {
    await fs.rmdir(staging);
    throw new Error('No se pudo identificar la carpeta temporal del respaldo.');
  }
  try {
    const copied = await fingerprint(record.destination, undefined, staging);
    const verified = await fingerprint(staging);
    if (copied !== hash || verified !== hash) throw new Error('La instalación cambió durante el respaldo.');
    await publishDirectory(staging, destination);
    if (identityOf(await entry(destination)) !== identity || await fingerprint(destination) !== hash) {
      throw new Error('No se pudo verificar el respaldo. La instalación se conserva.');
    }
  } finally {
    await cleanStaging(staging, identity);
  }
}

export async function withdraw(catalog: Catalog, selected: Installation, backup?: Backup): Promise<void> {
  await catalog.update(async (data, save) => {
    await recoverPending(data, selected.root);
    const record = data.installations?.find(item => samePath(item.destination, selected.destination) && item.identity === selected.identity);
    if (!record) throw new Error('La instalación seleccionada cambió. Refresca antes de retirar.');
    if (data.skills.some(skill => overlaps(skill.origin.directory, record.destination))) {
      throw new Error('La instalación se solapa con el origen de una favorita.');
    }
    await checkedDirectory(record.root, path.dirname(record.destination));
    if (identityOf(await entry(record.destination)) !== record.identity) throw new Error('Destino en conflicto. Se conserva la carpeta.');
    const hash = await fingerprint(record.destination);
    if (hash !== record.fingerprint && !backup) throw new Error('La instalación contiene cambios. Guarda un respaldo para retirarla.');
    if (backup) await saveBackup(record, data, backup, hash);
    const holding = await fs.mkdtemp(path.join(record.root, '.pluginskills-'));
    const identity = identityOf(await entry(holding));
    if (!identity) {
      await fs.rmdir(holding);
      throw new Error('No se pudo identificar la carpeta temporal de retirada.');
    }
    const held = path.join(holding, 'skill');
    let moved = false;
    try {
      record.retiring = { directory: holding, identity };
      await save();
      await checkedDirectory(record.root, path.dirname(record.destination));
      const current = await entry(record.destination);
      if (identityOf(current) !== record.identity || current?.dev !== (await entry(holding))?.dev) {
        throw new Error('Destino en conflicto. Se conserva la carpeta.');
      }
      await publishDirectory(record.destination, held);
      moved = true;
      if (identityOf(await entry(held)) !== record.identity || await fingerprint(held) !== hash) {
        throw new Error('La instalación cambió durante la retirada.');
      }
      removeRecord(data, record);
      await save();
    } catch (error) {
      if (moved) {
        try {
          await checkedDirectory(record.root, path.dirname(record.destination));
          await publishDirectory(held, record.destination);
        } catch {
          throw new Error(`No se pudo restaurar la ruta. La carpeta retirada se conserva en ${held}.`);
        }
      }
      await cleanStaging(holding, identity);
      delete record.retiring;
      if (!data.installations?.includes(record)) (data.installations ??= []).push(record);
      await save();
      throw error;
    }
    if (identityOf(await entry(held)) === record.identity) await cleanStaging(holding, identity);
  });
}

export async function install(
  catalog: Catalog, root: string, configured: string, skillId: string, expected: string, check: CheckCancelled,
): Promise<void> {
  await catalog.update(async (data, save) => {
    check();
    await recoverPending(data, root);
    const skill = getSkill(data, skillId);
    const manifest = await readSkill(skill.origin.directory);
    if (manifest.problem) throw new Error(manifest.problem);
    const name = skill.installationName || manifest.name;
    const destination = destinationFor(root, configured, name);
    if (!samePath(destination, expected)) throw new Error('Cambió el destino. Vuelve a elegir la instalación.');
    const parent = path.dirname(destination);
    await checkedDirectory(root, parent);
    const source = await fs.realpath(skill.origin.directory);
    if (!samePath(source, skill.origin.directory)) throw new Error('Cambió la ruta efectiva del origen. Vuelve a vincular la carpeta.');
    if (overlaps(source, destination)) throw new Error('El origen y el destino se solapan.');
    if (await entry(destination)) throw new Error(`Destino ocupado: ${destination}`);
    const previous = data.installations?.find(record => samePath(record.destination, destination));
    if (previous) removeRecord(data, previous);
    const staging = await fs.mkdtemp(path.join(root, '.pluginskills-'));
    const stageIdentity = identityOf(await entry(staging));
    if (!stageIdentity) {
      await fs.rmdir(staging);
      throw new Error('No se pudo identificar con fiabilidad el directorio temporal.');
    }
    if (overlaps(source, staging) || overlaps(parent, staging)) {
      await cleanStaging(staging, stageIdentity);
      throw new Error('La copia requiere una carpeta temporal separada del origen y del destino.');
    }
    const record: Installation = {
      root, destination, skillId, title: skillTitle(skill, manifest),
      identity: stageIdentity, fingerprint: '', staging: { directory: staging, identity: stageIdentity },
    };
    (data.installations ??= []).push(record);
    let published = false;
    try {
      await save();
      const sourceHash = await fingerprint(source, check, staging);
      record.fingerprint = await fingerprint(staging, check);
      const stagedManifest = await readSkill(staging);
      if (sourceHash !== record.fingerprint || stagedManifest.problem || stagedManifest.name !== manifest.name) {
        throw new Error('El origen cambió durante la copia. Vuelve a instalar.');
      }
      await save();
      check();
      await checkedDirectory(root, parent, true);
      if ((await entry(staging))?.dev !== (await entry(parent))?.dev) {
        throw new Error('La carpeta temporal y el destino deben estar en el mismo volumen.');
      }
      await publishDirectory(staging, destination);
      published = true;
      if (identityOf(await entry(destination)) !== record.identity) {
        throw new Error('No se pudo verificar la identidad del directorio publicado.');
      }
      skill.installationName ??= name;
      delete record.staging;
    } catch (error) {
      if (!published) {
        await cleanStaging(staging, stageIdentity);
        removeRecord(data, record);
        await save();
      }
      throw error;
    }
  });
}
