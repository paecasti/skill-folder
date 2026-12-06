import { Catalog, Installation } from './catalog';
import { samePath } from './filesystem';
import { inspect } from './installations';
import { readSkill } from './manifest';

export async function codexChatLink(catalog: Catalog, selected: Installation): Promise<string> {
  const data = await catalog.read();
  const record = data.installations?.find(installation =>
    samePath(installation.root, selected.root) && samePath(installation.destination, selected.destination) &&
    installation.identity === selected.identity);
  if (!record) throw new Error('The selected installation is no longer in the project. Refresh and try again.');

  const state = await inspect(record);
  if (state !== 'installed' && state !== 'modified') {
    throw new Error(`Could not verify the installation at ${record.destination}. Refresh and try again.`);
  }

  const manifest = await readSkill(record.destination);
  if (manifest.problem) throw new Error(manifest.problem);

  const link = new URL('codex://threads/new');
  link.searchParams.set('path', record.root);
  link.searchParams.set('prompt', `$${manifest.name}`);
  return link.href;
}
