import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Catalog, CatalogData, getCategory, getSkill, Skill, SkillOrigin } from './catalog';
import { checkedDirectory, cleanStaging, entry, identityOf, overlaps, samePath } from './filesystem';
import { validInstallationName } from './manifest';

export function draftName(title: string): string {
  const slug = title.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 64).replace(/-$/u, '');
  return validInstallationName(slug) ? slug : 'my-skill';
}

export async function allocateManagedDirectory(catalog: Catalog) {
  await fs.mkdir(catalog.directory, { recursive: true });
  const root = await fs.realpath(catalog.directory);
  const parent = path.join(root, 'content');
  await checkedDirectory(root, parent, true);
  const id = randomUUID();
  const directory = path.join(parent, id);
  await fs.mkdir(directory);
  const identity = identityOf(await entry(directory));
  if (!identity) {
    await fs.rmdir(directory);
    throw new Error('Could not verify the folder allocated to this skill.');
  }
  return { id, directory, cleanup: () => cleanStaging(directory, identity) };
}

export async function addManaged<Origin extends Extract<SkillOrigin, { kind: 'created' | 'github' }>>(
  catalog: Catalog,
  category: string | null,
  metadata: (directory: string) => Omit<Skill<Origin>, 'id' | 'categories'> | Promise<Omit<Skill<Origin>, 'id' | 'categories'>>,
  prepare: (directory: string) => Promise<void>,
  signal?: AbortSignal,
  validate?: (data: CatalogData) => void | Promise<void>,
): Promise<Skill<Origin>> {
  const { id, directory, cleanup } = await allocateManagedDirectory(catalog);
  try {
    await prepare(directory);
    const skill: Skill<Origin> = { id, ...await metadata(directory), categories: category ? [category] : [] };
    await catalog.update(async data => {
      await validate?.(data);
      if (category) getCategory(data, category);
      data.skills.push(skill);
    }, signal);
    return skill;
  } catch (error) {
    // The catalog may have been saved before a later filesystem error was returned.
    const committed = await catalog.read().then(data => data.skills.some(item => item.id === id), () => true);
    if (!committed) await cleanup();
    throw error;
  }
}

export function createDraft(catalog: Catalog, category: string | null, proposedTitle: string) {
  const title = proposedTitle.trim();
  if (!title) throw new Error('Enter a title for the skill.');
  const markdown = `---\nname: ${draftName(title)}\ndescription: ""\n---\n\n<!-- Write instructions for the agent here. -->\n`;
  return addManaged(catalog, category, directory => ({ title, origin: { kind: 'created', directory } }),
    async directory => { await fs.writeFile(path.join(directory, 'SKILL.md'), markdown, { flag: 'wx' }); });
}

export async function deleteFavorite(catalog: Catalog, selected: Skill): Promise<void> {
  await catalog.update(async (data, save) => {
    const skill = getSkill(data, selected.id);
    const sameDirectory = skill.origin.directory === null || selected.origin.directory === null
      ? skill.origin.directory === selected.origin.directory : samePath(skill.origin.directory, selected.origin.directory);
    if (skill.origin.kind !== selected.origin.kind || !sameDirectory) {
      throw new Error('The source of the library entry changed. Select it again.');
    }
    if (skill.origin.kind === 'linked') {
      data.skills = data.skills.filter(item => item.id !== skill.id);
      return;
    }
    const directory = skill.origin.directory;
    const root = await fs.realpath(catalog.directory);
    const parent = path.join(root, 'content');
    if (!samePath(directory, path.join(parent, skill.id))) throw new Error('This folder is outside the managed library storage.');
    if (data.skills.some(item => item.id !== skill.id && item.origin.directory && overlaps(item.origin.directory, directory))) {
      throw new Error('Another library entry uses this folder. Remove or relink that entry first.');
    }
    await checkedDirectory(root, parent);
    const stat = await entry(directory);
    const identity = identityOf(stat);
    if (stat && !identity) throw new Error('Could not verify the skill folder.');
    data.skills = data.skills.filter(item => item.id !== skill.id);
    await save();
    if (identity) await cleanStaging(directory, identity);
  });
}
