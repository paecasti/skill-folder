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

export async function fingerprint(
  directory: string, check: CheckCancelled = () => {}, copyTo?: string,
): Promise<string> {
  const hash = createHash('sha256');
  const root = await entry(directory);
  if (!root?.isDirectory() || root.isSymbolicLink() || !samePath(directory, await fs.realpath(directory))) {
    throw new Error(`The folder is no longer available. ${directory}`);
  }
  async function walk(relative: string): Promise<void> {
    const base = path.join(directory, relative);
    for (const name of (await fs.readdir(base)).sort()) {
      check();
      if (!portableSegment(name)) throw new Error(`Unsupported file name. ${name}`);
      const key = relative ? `${relative}/${name}` : name;
      const source = path.join(directory, key);
      const destination = copyTo && path.join(copyTo, key);
      const stat = await entry(source);
      if (stat?.isDirectory() && !stat.isSymbolicLink()) {
        hash.update(JSON.stringify(['d', key]));
        if (destination) await fs.mkdir(destination);
        await walk(key);
      } else if (stat?.isFile() && !stat.isSymbolicLink()) {
        if (destination) await fs.copyFile(source, destination, constants.COPYFILE_EXCL);
        const fileHash = createHash('sha256');
        const file = await fs.open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          for await (const chunk of file.createReadStream({ autoClose: false })) {
            check();
            fileHash.update(chunk);
          }
        } finally {
          await file.close();
        }
        hash.update(JSON.stringify(['f', key, fileHash.digest('hex')]));
      } else {
        throw new Error(`The skill contains a link or an unsupported file. ${key}`);
      }
    }
  }
  await walk('');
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
