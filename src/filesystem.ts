import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { missing } from './catalog';

export async function entry(file: string) {
  try {
    return await fs.lstat(file, { bigint: true });
  } catch (error) {
    if (missing(error)) return;
    throw error;
  }
}

export function identityOf(stat: Awaited<ReturnType<typeof entry>>): string | undefined {
  if (!stat?.isDirectory() || stat.isSymbolicLink() || stat.ino === 0n || stat.birthtimeNs <= 0n) return;
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

export function samePath(a: string, b: string): boolean {
  return path.relative(a, b) === '';
}

export function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function overlaps(a: string, b: string): boolean {
  return contains(a, b) || contains(b, a);
}

export function isSkillDiscoveryPath(directory: string): boolean {
  const components = directory.toLowerCase().split(path.sep);
  return components.some((name, index) => components[index + 1] === 'skills' &&
    ['.agents', '.claude', '.codex', '.github', '.cursor', '.copilot'].includes(name));
}

export function portableSegment(value: string): boolean {
  return !!value && value !== '.' && value !== '..' && !/[<>:"/\\|?*\u0000-\u001f]/u.test(value) &&
    !/[. ]$/u.test(value) && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(value);
}

export async function checkedDirectory(root: string, directory: string, create = false): Promise<void> {
  if (!contains(root, directory) || !samePath(root, await fs.realpath(root))) {
    throw new Error('The resolved path is outside the allowed root.');
  }
  const relative = path.relative(root, directory);
  if (!relative) return;
  let current = root;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    let stat = await entry(current);
    if (!stat && create) {
      await fs.mkdir(current).catch(error => {
        if (error.code !== 'EEXIST') throw error;
      });
      stat = await entry(current);
    }
    if (!stat) return;
    if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(current, await fs.realpath(current))) {
      throw new Error(`The path contains a link or is not a folder. ${current}`);
    }
  }
}

export type CheckCancelled = () => void;

export async function* skillEntries(directory: string, check: CheckCancelled = () => {}) {
  const root = await entry(directory);
  if (!root?.isDirectory() || root.isSymbolicLink() || !samePath(directory, await fs.realpath(directory))) {
    throw new Error(`The folder is no longer available. ${directory}`);
  }
  async function* walk(relative: string): AsyncGenerator<
    { relative: string; kind: 'd' } | { relative: string; kind: 'f'; bytes: bigint }
  > {
    const base = path.join(directory, relative);
    if (relative && !samePath(base, await fs.realpath(base))) {
      throw new Error(`The skill contains a link or an unsupported file. ${relative}`);
    }
    for (const name of (await fs.readdir(base)).sort()) {
      check();
      if (!portableSegment(name)) throw new Error(`Unsupported file name. ${name}`);
      const key = relative ? `${relative}/${name}` : name;
      const stat = await entry(path.join(directory, key));
      if (stat?.isDirectory() && !stat.isSymbolicLink()) {
        yield { relative: key, kind: 'd' };
        yield* walk(key);
      } else if (stat?.isFile() && !stat.isSymbolicLink()) {
        yield { relative: key, kind: 'f', bytes: stat.size };
      } else {
        throw new Error(`The skill contains a link or an unsupported file. ${key}`);
      }
    }
  }
  yield* walk('');
}

export async function openRegularFile(file: string): Promise<fs.FileHandle> {
  const expected = await entry(file);
  if (!expected?.isFile()) throw new Error(`The file is unavailable or is a link. ${file}`);
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino) {
      throw new Error(`The file changed while opening it. ${file}`);
    }
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function fileFingerprint(file: string, check: CheckCancelled = () => {}): Promise<string> {
  const hash = createHash('sha256');
  const handle = await openRegularFile(file);
  try {
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      check();
      hash.update(chunk);
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

export async function fingerprint(
  directory: string, check: CheckCancelled = () => {}, copyTo?: string,
): Promise<string> {
  const hash = createHash('sha256');
  for await (const { relative, kind } of skillEntries(directory, check)) {
    const source = path.join(directory, relative);
    const destination = copyTo && path.join(copyTo, relative);
    if (kind === 'd') {
      hash.update(JSON.stringify([kind, relative]));
      if (destination) await fs.mkdir(destination);
    } else {
      if (destination) await fs.copyFile(source, destination, constants.COPYFILE_EXCL);
      hash.update(JSON.stringify([kind, relative, await fileFingerprint(source, check)]));
    }
  }
  check();
  return hash.digest('hex');
}

export async function publishDirectory(source: string, destination: string): Promise<void> {
  if (await entry(destination)) throw new Error(`Destination occupied. ${destination}`);
  if (process.platform === 'win32') {
    // MoveFileEx refuses to replace an existing directory, including an empty one.
    await fs.rename(source, destination);
  } else if (process.platform === 'linux') {
    await promisify(execFile)('mv', ['--no-clobber', '--no-target-directory', '--', source, destination]);
    if (await entry(source)) throw new Error(`Destination occupied. ${destination}`);
  } else {
    throw new Error('This version supports installing and moving skill folders on Windows and Linux.');
  }
}

export async function cleanStaging(directory: string, identity: string): Promise<void> {
  if (identityOf(await entry(directory)) === identity && samePath(directory, await fs.realpath(directory))) {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
