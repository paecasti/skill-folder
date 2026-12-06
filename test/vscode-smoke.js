const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');

async function run() {
  const extension = vscode.extensions.getExtension('pluginskills.pluginskills');
  assert.ok(extension, 'PluginSkills debe estar disponible como extensión de desarrollo.');
  await extension.activate();

  for (const id of ['library', 'project']) {
    await vscode.commands.executeCommand(`pluginSkills.${id}.focus`);
  }
  await vscode.commands.executeCommand('pluginSkills.refresh');
  const commands = await vscode.commands.getCommands();
  for (const { command } of extension.packageJSON.contributes.commands) assert.ok(commands.includes(command), command);
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    await assert.rejects(fs.access(path.join(folder.uri.fsPath, '.agents', 'skills')), { code: 'ENOENT' });
  }
  const roots = vscode.workspace.workspaceFolders?.length ?? 0;
  await fs.writeFile(path.join(extension.extensionPath, '.vscode-test', `smoke-${roots}.json`), JSON.stringify({
    version: vscode.version, roots, result: 'passed',
  }, null, 2));
}

module.exports = { run };
