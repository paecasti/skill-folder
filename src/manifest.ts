import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parseDocument } from 'yaml';
import { missing, Skill } from './catalog';

export interface Manifest {
  name: string;
  description: string;
  problem?: string;
}

export function validInstallationName(name: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name) && name.length <= 64 &&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/iu.test(name);
}

export function parseManifest(text: string): Manifest {
  const frontMatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/mu.exec(text);
  if (!frontMatter || frontMatter.index !== 0) {
    return { name: '', description: '', problem: 'SKILL.md is missing its YAML front matter.' };
  }
  const yaml = parseDocument(frontMatter[1]);
  const name = yaml.get('name');
  const description = yaml.get('description');
  const manifest: Manifest = {
    name: typeof name === 'string' ? name.trim() : '',
    description: typeof description === 'string' ? description.trim() : '',
  };
  if (yaml.errors.length) manifest.problem = 'The YAML front matter in SKILL.md contains errors.';
  else if (!validInstallationName(manifest.name)) manifest.problem = 'Enter a valid name in SKILL.md using lowercase letters, numbers, and hyphens.';
  else if (!manifest.description) manifest.problem = 'Enter a description in SKILL.md.';
  else if (!text.slice(frontMatter[0].length).replace(/<!--[\s\S]*?-->/gu, '').trim()) {
    manifest.problem = 'Add instructions to SKILL.md.';
  }
  return manifest;
}

export async function readSkill(directory: string): Promise<Manifest & { unavailable?: boolean }> {
  let exists = false;
  try {
    const origin = await fs.lstat(directory);
    if (!origin.isDirectory() || origin.isSymbolicLink() || path.relative(directory, await fs.realpath(directory)) !== '') {
      return { name: '', description: '', problem: 'The source folder has changed.', unavailable: true };
    }
    exists = true;
    const file = path.join(directory, 'SKILL.md');
    const entry = await fs.lstat(file);
    if (!entry.isFile() || entry.isSymbolicLink()) {
      return { name: '', description: '', problem: 'SKILL.md must be a regular file in the folder.' };
    }
    return parseManifest(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (!missing(error)) throw error;
    const problem = exists ? 'SKILL.md is missing.' : 'Source unavailable';
    return { name: '', description: '', problem, unavailable: !exists };
  }
}

export function readLibrarySkill(skill: Skill): ReturnType<typeof readSkill> {
  return skill.origin.directory === null
    ? Promise.resolve({ name: '', description: '', problem: 'Use Relink Folder to select the local source.', unavailable: true })
    : readSkill(skill.origin.directory);
}

export function skillTitle(skill: Skill, manifest: Manifest): string {
  const origin = skill.origin;
  const basename = origin.directory === null
    ? path.win32.basename(origin.previousDirectory) : path.basename(origin.directory);
  return skill.title || manifest.name || skill.manifestTitle || basename;
}
