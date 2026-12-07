import * as path from 'node:path';
import { Catalog, Installation } from './catalog';
import { samePath } from './filesystem';
import { inspect } from './installations';
import { readSkill } from './manifest';

interface EditorChat {
  version: string;
  commands: { executeCommand(id: string, ...args: unknown[]): PromiseLike<unknown> };
}

export async function openSkillChat(catalog: Catalog, selected: Installation, editor: EditorChat): Promise<void> {
  const [major, minor] = editor.version.split('.').map(Number);
  if (!(major > 1 || (major === 1 && minor >= 109))) {
    throw new Error('Opening a skill in Chat requires VS Code 1.109 or later.');
  }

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
  if (path.basename(record.destination) !== manifest.name) {
    throw new Error('The installed skill folder must match the name in SKILL.md before it can be opened in Chat.');
  }

  await editor.commands.executeCommand('workbench.action.chat.open');
  await editor.commands.executeCommand('workbench.action.chat.newChat', {
    agentMode: true,
    inputValue: `/${manifest.name} `,
    isPartialQuery: true,
  });
}
