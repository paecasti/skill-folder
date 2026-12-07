import * as path from 'node:path';
import { Catalog, Installation } from './catalog';
import { getVerifiedInstallation } from './installations';
import { readSkill } from './manifest';

const openChat = 'workbench.action.chat.open';
const newChat = 'workbench.action.chat.newChat';
export const chatDisabledSetting = 'chat.disableAIFeatures';

interface EditorChat {
  version: string;
  workspace: { getConfiguration(): { get(key: string, fallback: boolean): boolean } };
  commands: {
    getCommands(): PromiseLike<string[]>;
    executeCommand(id: string, ...args: unknown[]): PromiseLike<unknown>;
  };
}

export async function isChatAvailable(editor: EditorChat): Promise<boolean> {
  const [major, minor] = editor.version.split('.').map(Number);
  if (!(major > 1 || (major === 1 && minor >= 109))) return false;
  if (editor.workspace.getConfiguration().get(chatDisabledSetting, false)) return false;
  const commands = await editor.commands.getCommands();
  return commands.includes(openChat) && commands.includes(newChat);
}

export async function openSkillChat(catalog: Catalog, selected: Installation, editor: EditorChat): Promise<boolean> {
  if (!await isChatAvailable(editor)) return false;
  const { destination } = await getVerifiedInstallation(await catalog.read(), selected);
  const manifest = await readSkill(destination);
  if (manifest.problem) throw new Error(manifest.problem);
  if (path.basename(destination) !== manifest.name) {
    throw new Error('The installed skill folder must match the name in SKILL.md before it can be opened in Chat.');
  }

  try {
    await editor.commands.executeCommand(openChat);
    await editor.commands.executeCommand(newChat, {
      agentMode: true,
      inputValue: `/${manifest.name} `,
      isPartialQuery: true,
    });
    return true;
  } catch (error) {
    // A command can disappear between the availability check and execution.
    if (await isChatAvailable(editor)) throw error;
    return false;
  }
}
