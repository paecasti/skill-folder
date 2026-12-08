import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Catalog, Category, Skill, SkillOrigin, missing } from './catalog';
import {
  checkedDirectory, cleanStaging, entry, fingerprint, identityOf, isSkillDiscoveryPath,
  openRegularFile, overlaps, portableSegment, publishDirectory, samePath, skillEntries,
} from './filesystem';
import { parseGitHubUrl } from './github';
import { allocateManagedDirectory } from './managed';
import { validInstallationName } from './manifest';

type StoredOrigin = { kind: 'linked'; reference: string } |
  { kind: 'created'; fingerprint: string } |
  { kind: 'github'; fingerprint: string; repository: string; folder: string; revision: string };
type Metadata = Pick<Skill, 'title' | 'manifestTitle' | 'description' | 'privateNote' | 'installationName' | 'categories'>;
type StoredSkill = Metadata & { origin: StoredOrigin };
type LibraryBackup = { version: 1; categories: Category[]; skills: StoredSkill[] };

const manifestName = 'library.json';
const manifestLimit = 16 * 1024 * 1024;
const metadataKeys = ['title', 'manifestTitle', 'description', 'privateNote', 'installationName'] as const;
const hex = (value: string, length: number) => value.length === length && /^[a-f0-9]+$/u.test(value);

function invalid(problem: string): never {
  throw new Error('Invalid library backup. ' + problem);
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid('Expected a record.');
  return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) invalid('Expected a list.');
  return value;
}

function string(value: unknown): string {
  if (typeof value !== 'string') invalid('Expected text.');
  return value;
}

function categoryId(value: unknown): string {
  const id = string(value);
  if (!/^[\w-]{1,128}$/u.test(id)) invalid('A folder identifier is invalid.');
  return id;
}

function parseCategories(value: unknown): Category[] {
  const categories = list(value).map(item => {
    const { id, name, parent } = object(item);
    return { id: categoryId(id), name: string(name), parent: parent === null ? null : categoryId(parent) };
  });
  const byId = new Map(categories.map(category => [category.id, category]));
  if (byId.size !== categories.length) invalid('Folder identifiers must be unique.');
  for (const { name, parent } of categories) {
    if (!name.trim() || (parent !== null && !byId.has(parent))) invalid('A folder name or parent is invalid.');
  }

  const siblings = new Map<string | null, string[]>();
  const checked = new Set<string>();
  for (const { id, parent, name } of categories) {
    if (!siblings.has(parent)) siblings.set(parent, []);
    siblings.get(parent)!.push(name);

    const branch = new Set<string>();
    for (let current: string | null = id; current !== null && !checked.has(current); current = byId.get(current)!.parent) {
      if (branch.has(current)) invalid('The folder tree contains a cycle.');
      branch.add(current);
    }
    for (const member of branch) checked.add(member);
  }
  const compare = new Intl.Collator('es', { sensitivity: 'base' }).compare;
  for (const names of siblings.values()) {
    names.sort(compare);
    if (names.some((name, index) => index > 0 && !compare(name, names[index - 1]))) {
      invalid('Sibling folder names must be unique.');
    }
  }
  return categories;
}

function parseOrigin(value: unknown): StoredOrigin {
  const origin = object(value);
  if (origin.kind === 'linked') {
    const reference = string(origin.reference);
    if ((!path.posix.isAbsolute(reference) && !path.win32.isAbsolute(reference)) || reference.includes('\0')) {
      invalid('A linked reference is invalid.');
    }
    return { kind: origin.kind, reference };
  }
  if (origin.kind !== 'created' && origin.kind !== 'github') invalid('Unknown skill source.');
  const fingerprint = string(origin.fingerprint);
  if (!hex(fingerprint, 64)) invalid('A managed skill fingerprint is invalid.');
  if (origin.kind === 'created') return { kind: origin.kind, fingerprint };
  const repository = string(origin.repository);
  const folder = string(origin.folder);
  const revision = string(origin.revision);
  const { owner, repo } = parseGitHubUrl(repository);
  if (repository.toLowerCase() !== ('https://github.com/' + owner + '/' + repo).toLowerCase() ||
    !hex(revision, 40) || (folder && folder.split('/').some(part => !part || part === '.' || part === '..' || /[\\\0]/u.test(part)))) {
    invalid('GitHub provenance is invalid.');
  }
  return { kind: origin.kind, fingerprint, repository, folder, revision };
}

function parseBackup(value: unknown): LibraryBackup {
  const backup = object(value);
  if (backup.version !== 1) invalid('This backup version is unsupported.');
  const categories = parseCategories(backup.categories);
  const ids = new Set(categories.map(category => category.id));
  const imports = new Set<string>();
  const skills = list(backup.skills).map(item => {
    const skill = object(item);
    const memberships = list(skill.categories).map(categoryId);
    if (new Set(memberships).size !== memberships.length || memberships.some(id => !ids.has(id))) {
      invalid('A skill has invalid folder memberships.');
    }
    const origin = parseOrigin(skill.origin);
    if (origin.kind === 'github') {
      const key = JSON.stringify([origin.repository.toLowerCase(), origin.folder, origin.revision]);
      if (imports.has(key)) invalid('A GitHub import appears more than once.');
      imports.add(key);
    }
    const stored: StoredSkill = { categories: memberships, origin };
    for (const key of metadataKeys) if (skill[key] !== undefined) stored[key] = string(skill[key]);
    if (stored.installationName !== undefined && !validInstallationName(stored.installationName)) {
      invalid('A recorded installation name is invalid.');
    }
    return stored;
  });
  return { version: 1, categories, skills };
}

function copyMetadata(skill: Metadata): Metadata {
  const metadata: Metadata = { categories: [...skill.categories] };
  for (const key of metadataKeys) if (skill[key] !== undefined) metadata[key] = skill[key];
  return metadata;
}

async function readBackup(directory: string, signal?: AbortSignal): Promise<LibraryBackup> {
  const handle = await openRegularFile(path.join(directory, manifestName));
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of handle.createReadStream({ autoClose: false, signal })) {
      total += chunk.length;
      if (total > manifestLimit) invalid('The library index is too large.');
      chunks.push(chunk);
    }
  } finally {
    await handle.close();
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    invalid('The library index must be valid JSON.');
  }
  return parseBackup(value);
}

function contentDirectory(root: string, index: number): string {
  // The catalog's paths and archive metadata never choose managed content paths.
  return path.join(root, 'content', String(index));
}

async function copyContent(source: string, destination: string, signal?: AbortSignal): Promise<string> {
  const check = () => signal?.throwIfAborted();
  const names = new Set<string>();
  for await (const { relative, kind } of skillEntries(source, check)) {
    const key = relative.normalize('NFC').toLowerCase();
    if (names.has(key)) throw new Error('Skill file names collide on another filesystem. ' + relative);
    names.add(key);
    const from = path.join(source, relative);
    const to = path.join(destination, relative);
    await checkedDirectory(destination, path.dirname(to));
    if (kind === 'd') {
      await fs.mkdir(to);
      continue;
    }
    await checkedDirectory(source, path.dirname(from));
    const opened = await openRegularFile(from);
    try {
      const stat = await opened.stat();
      await checkedDirectory(source, path.dirname(from));
      await pipeline(opened.createReadStream({ autoClose: false }), createWriteStream(to, {
        flags: 'wx', mode: stat.mode & 0o777,
      }), { signal });
    } finally {
      await opened.close();
    }
  }
  const copied = await fingerprint(destination, check);
  if (await fingerprint(source, check) !== copied) throw new Error('Skill files changed while being copied. Try again.');
  return copied;
}

async function exportOrigin(
  root: string, skill: Skill, destination: string, signal?: AbortSignal,
): Promise<StoredOrigin> {
  const origin = skill.origin;
  if (origin.kind === 'linked') {
    return { kind: 'linked', reference: origin.directory ?? origin.previousDirectory };
  }
  if (!portableSegment(skill.id) || !samePath(origin.directory, path.join(root, 'content', skill.id))) {
    throw new Error('A skill folder is outside managed library storage.');
  }
  await checkedDirectory(root, origin.directory);
  await fs.mkdir(destination, { recursive: true });
  const fingerprint = await copyContent(origin.directory, destination, signal);
  return origin.kind === 'created' ? { kind: 'created', fingerprint }
    : { kind: 'github', fingerprint, repository: origin.repository, folder: origin.folder, revision: origin.revision };
}

export async function exportLibrary(
  catalog: Catalog, parent: string, name: string, excluded: string[] = [], signal?: AbortSignal,
): Promise<string> {
  if (!portableSegment(name)) throw new Error('Enter a valid name for the backup folder.');
  const destination = path.join(parent, name);
  await catalog.update(async data => {
    const root = await fs.realpath(catalog.directory);
    const protectedPaths = [root, ...excluded, ...data.skills.flatMap(skill => skill.origin.directory ?? []),
      ...(data.installations ?? []).flatMap(record => [
        path.dirname(record.destination), ...[record.staging, record.retiring].flatMap(item => item?.directory ?? []),
      ])];
    if (isSkillDiscoveryPath(destination) || protectedPaths.some(directory => overlaps(directory, destination))) {
      throw new Error('Choose a backup location separate from the library, source folders, and project skill paths.');
    }
    if (!samePath(parent, await fs.realpath(parent))) throw new Error('The backup location has changed.');
    if (await entry(destination)) throw new Error('A file or folder with that backup name already exists.');
    const staging = await fs.mkdtemp(path.join(parent, '.pluginskills-'));
    const identity = identityOf(await entry(staging));
    if (!identity) {
      await fs.rmdir(staging);
      throw new Error('Could not verify the temporary backup folder.');
    }
    try {
      const skills: StoredSkill[] = [];
      for (const skill of data.skills) {
        signal?.throwIfAborted();
        skills.push({ ...copyMetadata(skill), origin: await exportOrigin(root, skill, contentDirectory(staging, skills.length), signal) });
      }
      const index = JSON.stringify(parseBackup({ version: 1, categories: data.categories, skills }), null, 2);
      if (Buffer.byteLength(index) > manifestLimit) throw new Error('The library index is too large to export.');
      await fs.writeFile(path.join(staging, manifestName), index, { flag: 'wx', mode: 0o600 });
      signal?.throwIfAborted();
      await checkedDirectory(parent, staging);
      if (identityOf(await entry(staging)) !== identity) throw new Error('The temporary backup folder has changed.');
      await publishDirectory(staging, destination);
    } finally {
      await cleanStaging(staging, identity);
    }
  }, signal);
  return destination;
}

function restoreOrigin(origin: StoredOrigin, directory?: string): SkillOrigin {
  if (origin.kind === 'linked') return { kind: 'linked', directory: null, previousDirectory: origin.reference };
  if (!directory) throw new Error('Managed skill folder is missing.');
  return origin.kind === 'created' ? { kind: 'created', directory }
    : { kind: 'github', directory, repository: origin.repository, folder: origin.folder, revision: origin.revision };
}

export async function restoreLibrary(catalog: Catalog, directory: string, signal?: AbortSignal): Promise<number> {
  signal?.throwIfAborted();
  await checkedDirectory(directory, directory);
  const backup = await readBackup(directory, signal);
  const allocated: Awaited<ReturnType<typeof allocateManagedDirectory>>[] = [];
  return catalog.update(async (data, save) => {
    if (data.categories.length || data.skills.length || data.installations?.length) {
      throw new Error('Restore requires a fresh PluginSkills library with no folders, skills, or installation records.');
    }
    if (overlaps(await fs.realpath(catalog.directory), directory)) throw new Error('Select a backup outside the library storage.');
    try {
      for (const [index, skill] of backup.skills.entries()) {
        signal?.throwIfAborted();
        if (skill.origin.kind === 'linked') {
          data.skills.push({ ...copyMetadata(skill), id: randomUUID(), origin: restoreOrigin(skill.origin) });
          continue;
        }
        const source = contentDirectory(directory, index);
        await checkedDirectory(directory, source);
        const owned = await allocateManagedDirectory(catalog);
        allocated.push(owned);
        if (await copyContent(source, owned.directory, signal) !== skill.origin.fingerprint) {
          invalid('A managed skill does not match the backup index.');
        }
        data.skills.push({ ...copyMetadata(skill), id: owned.id, origin: restoreOrigin(skill.origin, owned.directory) });
      }
      data.categories = backup.categories;
      await save();
    } catch (error) {
      await Promise.all(allocated.map(owned => owned.cleanup()));
      if (missing(error)) invalid('Managed skill files are missing.');
      throw error;
    }
    return data.skills.length;
  }, signal);
}
