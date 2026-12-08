import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const { lock } = require('proper-lockfile') as {
  lock(directory: string, options: object): Promise<() => Promise<void>>;
};

export interface Category {
  id: string;
  name: string;
  parent: string | null;
}

export type SkillOrigin = { kind: 'linked'; directory: string } |
  { kind: 'linked'; directory: null; previousDirectory: string } |
  { kind: 'created'; directory: string } |
  { kind: 'github'; directory: string; repository: string; folder: string; revision: string };

export interface Skill<Origin extends SkillOrigin = SkillOrigin> {
  id: string;
  origin: Origin;
  title?: string;
  manifestTitle?: string;
  description?: string;
  privateNote?: string;
  installationName?: string;
  categories: string[];
}

export interface CatalogData {
  categories: Category[];
  skills: Skill[];
  installations?: Installation[];
}

export interface Installation {
  root: string;
  destination: string;
  skillId: string;
  title: string;
  identity: string;
  fingerprint: string;
  staging?: { directory: string; identity: string };
  retiring?: { directory: string; identity: string };
}

export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

export class Catalog {
  readonly file: string;

  constructor(readonly directory: string) {
    this.file = path.join(directory, 'catalog.json');
  }

  async read(): Promise<CatalogData> {
    try {
      return JSON.parse(await fs.readFile(this.file, 'utf8')) as CatalogData;
    } catch (error) {
      if (missing(error)) return { categories: [], skills: [] };
      throw error;
    }
  }

  async update<T>(change: (data: CatalogData, save: () => Promise<void>) => T | Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    await fs.mkdir(this.directory, { recursive: true });
    const release = await lock(this.directory, {
      lockfilePath: path.join(this.directory, 'catalog.lock'),
      stale: 30_000,
      retries: { retries: 240, factor: 1, minTimeout: 100, randomize: true },
    });
    const temporary = path.join(this.directory, `${randomUUID()}.tmp`);
    try {
      signal?.throwIfAborted();
      const data = await this.read();
      let saved = JSON.stringify(data, null, 2);
      const save = async (): Promise<void> => {
        const next = JSON.stringify(data, null, 2);
        if (next === saved) return;
        await fs.writeFile(temporary, next, { flag: 'wx' });
        // Cancellation is safe until the atomic replacement starts.
        signal?.throwIfAborted();
        await fs.rename(temporary, this.file);
        saved = next;
      };
      const result = await change(data, save);
      await save();
      return result;
    } finally {
      try {
        await fs.rm(temporary, { force: true });
      } finally {
        await release();
      }
    }
  }
}

export function getCategory(data: CatalogData, id: string): Category {
  const category = data.categories.find(entry => entry.id === id);
  if (!category) throw new Error('This folder is no longer in the library.');
  return category;
}

export function getSkill(data: CatalogData, id: string): Skill {
  const skill = data.skills.find(entry => entry.id === id);
  if (!skill) throw new Error('This skill is no longer in the library.');
  return skill;
}

export function categoryBranch(data: CatalogData, id: string): Set<string> {
  const result = new Set([id]);
  for (const parent of result) {
    for (const child of data.categories) {
      if (child.parent === parent) result.add(child.id);
    }
  }
  return result;
}

export function saveCategory(data: CatalogData, category: Category): void {
  if (category.parent !== null) getCategory(data, category.parent);
  if (category.parent !== null && categoryBranch(data, category.id).has(category.parent)) {
    throw new Error('Choose a folder outside this branch.');
  }
  if (!category.name.trim()) throw new Error('Enter a folder name.');
  if (data.categories.some(entry => entry.id !== category.id && entry.parent === category.parent &&
    entry.name.localeCompare(category.name, 'es', { sensitivity: 'base' }) === 0)) {
    throw new Error('A folder with that name already exists at this level.');
  }
  data.categories = data.categories.filter(entry => entry.id !== category.id);
  data.categories.push(category);
}

export function removeCategory(data: CatalogData, id: string): void {
  getCategory(data, id);
  const branch = categoryBranch(data, id);
  data.categories = data.categories.filter(category => !branch.has(category.id));
  for (const skill of data.skills) skill.categories = skill.categories.filter(category => !branch.has(category));
}

export function classify(
  data: CatalogData, id: string, target: string | null, previous?: string | null,
): void {
  const skill = getSkill(data, id);
  if (target !== null) getCategory(data, target);
  const categories = skill.categories.filter(category => category !== previous);
  if (target !== null && !categories.includes(target)) categories.push(target);
  skill.categories = categories;
}

export function replaceMemberships(data: CatalogData, id: string, categories: string[], expected: string[]): void {
  const skill = getSkill(data, id);
  const selected = new Set(categories);
  if (skill.categories.length === selected.size && skill.categories.every(category => selected.has(category))) return;
  const previous = new Set(expected);
  if (skill.categories.length !== previous.size || skill.categories.some(category => !previous.has(category))) {
    throw new Error('Folder memberships changed. Reopen Edit Folder Memberships and try again.');
  }
  for (const category of selected) getCategory(data, category);
  skill.categories = [...selected];
}

export function categoryPath(data: CatalogData, id: string | null): string {
  const names: string[] = [];
  for (let current = id; current !== null;) {
    const category = getCategory(data, current);
    names.unshift(category.name);
    current = category.parent;
  }
  return names.join(' → ');
}
