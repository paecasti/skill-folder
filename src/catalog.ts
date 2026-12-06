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

export type SkillOrigin = { kind: 'linked' | 'created'; directory: string } |
  { kind: 'github'; directory: string; repository: string; folder: string; revision: string };

export interface Skill {
  id: string;
  origin: SkillOrigin;
  title?: string;
  manifestTitle?: string;
  description?: string;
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

  async update<T>(change: (data: CatalogData, save: () => Promise<void>) => T | Promise<T>): Promise<T> {
    await fs.mkdir(this.directory, { recursive: true });
    const release = await lock(this.directory, {
      lockfilePath: path.join(this.directory, 'catalog.lock'),
      stale: 30_000,
      retries: { retries: 240, factor: 1, minTimeout: 100, randomize: true },
    });
    const temporary = path.join(this.directory, `${randomUUID()}.tmp`);
    try {
      const data = await this.read();
      let saved = JSON.stringify(data, null, 2);
      const save = async (): Promise<void> => {
        const next = JSON.stringify(data, null, 2);
        if (next === saved) return;
        await fs.writeFile(temporary, next, { flag: 'wx' });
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
  if (!category) throw new Error('La carpeta ya no está en la biblioteca.');
  return category;
}

export function getSkill(data: CatalogData, id: string): Skill {
  const skill = data.skills.find(entry => entry.id === id);
  if (!skill) throw new Error('La skill ya no está en la biblioteca.');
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
    throw new Error('Selecciona una carpeta fuera de esta rama.');
  }
  if (!category.name.trim()) throw new Error('Escribe un nombre para la carpeta.');
  if (data.categories.some(entry => entry.id !== category.id && entry.parent === category.parent &&
    entry.name.localeCompare(category.name, 'es', { sensitivity: 'base' }) === 0)) {
    throw new Error('Ya existe una carpeta con ese nombre en este nivel.');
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

export function categoryPath(data: CatalogData, id: string | null): string {
  const names: string[] = [];
  for (let current = id; current !== null;) {
    const category = getCategory(data, current);
    names.unshift(category.name);
    current = category.parent;
  }
  return names.join(' → ');
}
