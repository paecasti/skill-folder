import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Catalog, CatalogData, getSkill, Installation, Skill } from './catalog';
import {
  CheckCancelled, checkedDirectory, cleanStaging, contains, entry, fingerprint, identityOf, overlaps, portableSegment,
  publishDirectory, samePath, skillEntries,
} from './filesystem';
import { addManaged } from './managed';
import { readSkill, skillTitle, validInstallationName } from './manifest';

export type InstallationState = 'available' | 'installed' | 'occupied' | 'conflict' | 'modified' | 'updated' | 'pending';
export const defaultSkillsPath = '.agents/skills';

export function skillsDirectory(root: string, configured: string): string {
  const segments = configured.split(/[/\\]/u);
  if (!segments.every(portableSegment)) throw new Error('Configure a valid relative path for project skills.');
  return path.join(root, ...segments);
}

export function destinationFor(root: string, configured: string, name: string): string {
  if (!validInstallationName(name)) throw new Error('The installation name is invalid.');
  return path.join(skillsDirectory(root, configured), name);
}

export async function verifyInstallation(record: Installation): Promise<void> {
  if (record.staging || record.retiring || !record.identity || samePath(record.root, record.destination)) {
    throw new Error('Could not verify the selected installation. Refresh and try again.');
  }
  await checkedDirectory(record.root, record.destination);
  if (identityOf(await entry(record.destination)) !== record.identity) {
    throw new Error('Could not verify the selected installation. Refresh and try again.');
  }
}

export async function getVerifiedInstallation(data: CatalogData, selected: Installation): Promise<Installation> {
  const record = data.installations?.find(installation =>
    samePath(installation.root, selected.root) && samePath(installation.destination, selected.destination) &&
    installation.skillId === selected.skillId && installation.identity === selected.identity);
  if (!record) throw new Error('The selected installation is no longer in the project. Refresh and try again.');
  await verifyInstallation(record);
  return record;
}

export async function saveInstallationAsFavorite(
  catalog: Catalog, selected: Installation, category: string | null, signal?: AbortSignal,
): Promise<Skill> {
  const check = () => signal?.throwIfAborted();
  check();
  const record = await getVerifiedInstallation(await catalog.read(), selected);
  if (overlaps(record.destination, await fs.realpath(catalog.directory))) {
    throw new Error('The installed copy overlaps with the library storage.');
  }
  return addManaged(catalog, category, async directory => {
    if (!(await entry(path.join(directory, 'SKILL.md')))?.isFile()) {
      throw new Error('SKILL.md must be a regular file in the selected installation.');
    }
    const manifest = await readSkill(directory);
    return {
      title: `${record.title} (Project Copy)`, origin: { kind: 'created', directory },
      manifestTitle: manifest.name, description: manifest.description,
      installationName: manifest.problem ? undefined : manifest.name,
    };
  }, async directory => {
    check();
    await verifyInstallation(record);
    const copied = await fingerprint(record.destination, check, directory);
    if (await fingerprint(directory, check) !== copied) {
      throw new Error('The installed copy changed during copying. Try saving again.');
    }
  }, signal, async data => { await getVerifiedInstallation(data, record); });
}

export async function inspect(record: Installation, skill?: Skill): Promise<InstallationState> {
  if (record.retiring) {
    try {
      return (await removalRecovery(record, record.retiring)).problem ? 'conflict' : 'pending';
    } catch {
      return 'conflict';
    }
  }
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

async function removalRecovery(record: Installation, { directory, identity }: NonNullable<Installation['retiring']>) {
  assertTemporary(record.root, directory);
  await checkedDirectory(record.root, path.dirname(record.destination));
  const holding = await entry(directory);
  if (!holding) return {};
  if (identityOf(holding) !== identity || !samePath(directory, await fs.realpath(directory))) {
    return { problem: `Could not verify the interrupted removal folder at ${directory}.` };
  }
  const held = path.join(directory, 'skill');
  const copy = await entry(held);
  if (!copy) return {};
  if (identityOf(copy) !== record.identity) {
    return { problem: `Could not verify the original copy from the interrupted removal at ${held}.` };
  }
  if (await entry(record.destination)) {
    return { problem: `Could not undo the interrupted removal. The original copy remains at ${held}.` };
  }
  return { held };
}

function journalDirectories(record: Installation): string[] {
  return [record.staging?.directory, record.retiring?.directory].filter((directory): directory is string => directory !== undefined);
}

async function recoverPending(data: CatalogData, root: string, destination?: string): Promise<void> {
  for (const record of data.installations ?? []) {
    if (!samePath(record.root, root) || (!record.staging && !record.retiring)) continue;
    if (destination && ![record.destination, ...journalDirectories(record)].some(directory => overlaps(directory, destination))) continue;
    if (record.retiring) {
      const { held, problem } = await removalRecovery(record, record.retiring);
      if (problem) {
        if (destination) throw new Error(problem);
        continue;
      }
      if (held) await publishDirectory(held, record.destination);
      await cleanStaging(record.retiring.directory, record.retiring.identity);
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
    throw new Error('The recorded temporary path is invalid.');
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
  if (!portableSegment(backup.name)) throw new Error('Enter a valid name for the backup folder.');
  const parent = await fs.realpath(backup.parent);
  if (!samePath(parent, backup.parent)) throw new Error('The backup destination has changed.');
  const destination = path.join(parent, backup.name);
  const excluded = [record.destination, ...backup.excluded,
    ...(data.installations ?? []).flatMap(item => [path.dirname(item.destination), ...journalDirectories(item)]),
    ...data.skills.map(skill => skill.origin.directory)];
  const components = destination.toLowerCase().split(path.sep);
  const discoveryPath = components.some((name, index) => components[index + 1] === 'skills' &&
    ['.agents', '.claude', '.codex', '.github', '.cursor', '.copilot'].includes(name));
  if (discoveryPath || excluded.some(directory => overlaps(directory, destination))) {
    throw new Error('Choose a backup location separate from the source, destination, and skill discovery paths.');
  }
  if (await entry(destination)) throw new Error(`The backup folder already exists. ${destination}`);
  const staging = await fs.mkdtemp(path.join(parent, '.pluginskills-'));
  const identity = identityOf(await entry(staging));
  if (!identity) {
    await fs.rmdir(staging);
    throw new Error('Could not verify the temporary backup folder.');
  }
  try {
    const copied = await fingerprint(record.destination, undefined, staging);
    const verified = await fingerprint(staging);
    if (copied !== hash || verified !== hash) throw new Error('The installed copy changed during backup.');
    await publishDirectory(staging, destination);
    if (identityOf(await entry(destination)) !== identity || await fingerprint(destination) !== hash) {
      throw new Error('Could not verify the backup. The installed copy was kept.');
    }
  } finally {
    await cleanStaging(staging, identity);
  }
}

export async function withdraw(catalog: Catalog, selected: Installation, backup?: Backup): Promise<void> {
  await catalog.update(async (data, save) => {
    await recoverPending(data, selected.root, selected.destination);
    const record = data.installations?.find(item => samePath(item.destination, selected.destination) && item.identity === selected.identity);
    if (!record) throw new Error('The selected installation changed. Refresh before removing it.');
    if (data.skills.some(skill => overlaps(skill.origin.directory, record.destination))) {
      throw new Error('The installed copy overlaps with a source folder in the library.');
    }
    await checkedDirectory(record.root, path.dirname(record.destination));
    if (identityOf(await entry(record.destination)) !== record.identity) throw new Error('Destination conflict. The folder was kept.');
    const hash = await fingerprint(record.destination);
    if (hash !== record.fingerprint && !backup) throw new Error('The installed copy has changes. Back it up before removing it.');
    if (backup) await saveBackup(record, data, backup, hash);
    const holding = await fs.mkdtemp(path.join(record.root, '.pluginskills-'));
    const identity = identityOf(await entry(holding));
    if (!identity) {
      await fs.rmdir(holding);
      throw new Error('Could not verify the temporary removal folder.');
    }
    const held = path.join(holding, 'skill');
    let moved = false;
    try {
      record.retiring = { directory: holding, identity };
      await save();
      await checkedDirectory(record.root, path.dirname(record.destination));
      const current = await entry(record.destination);
      if (identityOf(current) !== record.identity || current?.dev !== (await entry(holding))?.dev) {
        throw new Error('Destination conflict. The folder was kept.');
      }
      await publishDirectory(record.destination, held);
      moved = true;
      if (identityOf(await entry(held)) !== record.identity || await fingerprint(held) !== hash) {
        throw new Error('The installed copy changed during removal.');
      }
      removeRecord(data, record);
      await save();
    } catch (error) {
      if (moved) {
        try {
          await checkedDirectory(record.root, path.dirname(record.destination));
          await publishDirectory(held, record.destination);
        } catch {
          throw new Error(`Could not restore the original path. The removed folder is preserved at ${held}.`);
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

async function installationSource(catalog: Catalog, skill: Skill, destination: string): Promise<string> {
  const source = await fs.realpath(skill.origin.directory);
  if (!samePath(source, skill.origin.directory)) throw new Error('The resolved source path changed. Relink the folder.');
  if (contains(source, await fs.realpath(catalog.directory))) {
    throw new Error('The source contains the private library catalog. Choose a separate skill folder.');
  }
  if (overlaps(source, destination)) throw new Error('The source and destination overlap.');
  return source;
}

async function installationFiles(directory: string, check?: CheckCancelled) {
  const files: { relative: string; bytes: bigint }[] = [];
  for await (const item of skillEntries(directory, check)) {
    if (item.kind === 'f') files.push({ relative: item.relative, bytes: item.bytes });
  }
  return files;
}

export async function previewInstallation(catalog: Catalog, root: string, configured: string, skillId: string) {
  const skill = getSkill(await catalog.read(), skillId);
  const manifest = await readSkill(skill.origin.directory);
  if (manifest.problem) throw new Error(manifest.problem);
  const destination = destinationFor(root, configured, manifest.name);
  const source = await installationSource(catalog, skill, destination);
  const files = await installationFiles(source);
  const totalBytes = files.reduce((total, file) => total + file.bytes, 0n);
  return { source, destination, files, totalBytes };
}

type InstallationPreview = Awaited<ReturnType<typeof previewInstallation>>;

export async function install(
  catalog: Catalog, root: string, configured: string, skillId: string, expected: string, check: CheckCancelled,
  preview?: InstallationPreview,
): Promise<void> {
  await catalog.update(async (data, save) => {
    check();
    const skill = getSkill(data, skillId);
    const manifest = await readSkill(skill.origin.directory);
    if (manifest.problem) throw new Error(manifest.problem);
    const name = manifest.name;
    const destination = destinationFor(root, configured, name);
    if (!samePath(destination, expected)) throw new Error('The destination changed. Start the installation again.');
    await recoverPending(data, root, destination);
    const parent = path.dirname(destination);
    await checkedDirectory(root, parent);
    const source = await installationSource(catalog, skill, destination);
    if (preview && !samePath(source, preview.source)) throw new Error('The source changed. Start the installation again.');
    if (await entry(destination)) throw new Error(`Destination occupied. ${destination}`);
    const previous = data.installations?.find(record => samePath(record.destination, destination));
    if (previous) removeRecord(data, previous);
    const staging = await fs.mkdtemp(path.join(root, '.pluginskills-'));
    const stageIdentity = identityOf(await entry(staging));
    if (!stageIdentity) {
      await fs.rmdir(staging);
      throw new Error('Could not reliably verify the identity of the temporary folder.');
    }
    if (overlaps(source, staging) || overlaps(parent, staging)) {
      await cleanStaging(staging, stageIdentity);
      throw new Error('Copying requires a temporary folder separate from the source and destination.');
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
      if (sourceHash !== record.fingerprint || stagedManifest.problem || stagedManifest.name !== path.basename(destination)) {
        throw new Error('The source changed during copying. Try installing again.');
      }
      if (preview) {
        const staged = await installationFiles(staging, check);
        if (staged.length !== preview.files.length || staged.some(({ relative, bytes }, index) =>
          relative !== preview.files[index].relative || bytes !== preview.files[index].bytes)) {
          throw new Error('The skill files changed after preview. Start the installation again.');
        }
      }
      await save();
      check();
      await checkedDirectory(root, parent, true);
      if ((await entry(staging))?.dev !== (await entry(parent))?.dev) {
        throw new Error('The temporary folder and destination must be on the same volume.');
      }
      await publishDirectory(staging, destination);
      published = true;
      if (identityOf(await entry(destination)) !== record.identity) {
        throw new Error('Could not verify the identity of the installed folder.');
      }
      skill.installationName = name;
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
