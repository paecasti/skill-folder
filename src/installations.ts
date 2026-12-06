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
  if (record.staging) return 'pending';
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
    if (!record.staging || (root && !samePath(record.root, root))) continue;
    const { directory, identity } = record.staging;
    if (!samePath(path.dirname(directory), record.root) || !path.basename(directory).startsWith('.pluginskills-')) {
      throw new Error('La ruta temporal registrada para la instalación no es válida.');
    }
    await checkedDirectory(record.root, path.dirname(record.destination));
    const stat = await entry(record.destination);
    const published = !!record.fingerprint && identityOf(stat) === record.identity;
    const ownStage = identityOf(await entry(directory)) === identity;
    if (ownStage) await cleanStaging(directory, identity);
    delete record.staging;
    if (!published && (ownStage || !stat || !record.fingerprint)) removeRecord(data, record);
  }
}

export async function reconcile(catalog: Catalog, root: string): Promise<void> {
  const snapshot = await catalog.read();
  if (!snapshot.installations?.some(record => samePath(record.root, root) && record.staging)) return;
  await catalog.update(data => recoverPending(data, root));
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
