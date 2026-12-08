const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const { Catalog } = require('../out/src/catalog');
const { fingerprint } = require('../out/src/filesystem');
const { install, previewInstallation } = require('../out/src/installations');
const { addManaged } = require('../out/src/managed');

const markdown = '---\nname: sample\ndescription: Synthetic fixture\n---\nRead the sample.\n';
const revision = 'f'.repeat(40);
const extensionId = 'pluginskills.pluginskills';

async function run() {
  const extension = vscode.extensions.getExtension(extensionId);
  assert.ok(extension);
  const root = await fs.realpath(process.env.PLUGINSKILLS_BACKUP_TEST_ROOT);
  assert.equal(path.dirname(root).toLowerCase(), path.join(extension.extensionPath, '.vscode-test').toLowerCase());
  const phase = process.env.PLUGINSKILLS_BACKUP_TEST_PHASE;
  assert.ok(['export', 'restore'].includes(phase));
  const catalog = new Catalog(path.join(root, phase + '-profile', 'User', 'globalStorage', extensionId));
  const project = path.join(root, 'project');
  assert.deepEqual(vscode.workspace.workspaceFolders?.map(folder => folder.uri.fsPath.toLowerCase()), [project.toLowerCase()]);
  const linked = path.join(root, 'linked');
  const moved = path.join(root, 'moved');
  const backup = path.join(root, 'backup');
  const installed = path.join(project, '.agents', 'skills', 'sample');

  // Drive the contributed commands in the real extension host with deterministic picker responses.
  const prompts = { input: [], directory: [], modal: [], errors: [] };
  const originals = {};
  for (const [name, handler] of Object.entries({
    showInputBox: async () => prompts.input.shift(),
    showOpenDialog: async () => [vscode.Uri.file(prompts.directory.shift())],
    showInformationMessage: async (_, options) => options?.modal ? prompts.modal.shift() : undefined,
    showErrorMessage: async message => { prompts.errors.push(message); },
  })) {
    originals[name] = vscode.window[name];
    vscode.window[name] = handler;
  }
  try {
    await extension.activate();
    await vscode.commands.executeCommand('pluginSkills.library.focus');
    const call = (id, ...args) => vscode.commands.executeCommand('pluginSkills.' + id, ...args);
    if (phase === 'export') {
      await fs.mkdir(linked);
      await fs.writeFile(path.join(linked, 'SKILL.md'), markdown);
      prompts.directory.push(linked, root);
      prompts.input.push('Forms', 'Samples', 'In Progress', 'Synthetic private note', 'backup');
      await call('newCategory');
      const [folder] = (await catalog.read()).categories;
      await call('newSubcategory', { kind: 'category', ...folder });
      const subfolder = (await catalog.read()).categories.find(category => category.parent === folder.id);
      await call('create', { kind: 'category', ...subfolder });
      await call('link', { kind: 'category', ...folder });
      const local = (await catalog.read()).skills.find(skill => skill.origin.kind === 'linked');
      await call('editPrivateNote', { skill: local });
      await catalog.update(data => { data.skills.find(skill => skill.id === local.id).categories.push(subfolder.id); });
      const imported = await addManaged(catalog, null, directory => ({
        origin: { kind: 'github', directory, repository: 'https://github.com/example/skills', folder: 'sample', revision },
      }), async directory => {
        await fs.writeFile(path.join(directory, 'SKILL.md'), markdown);
        await fs.writeFile(path.join(directory, 'resource.bin'), Buffer.from([0, 0x80, 0xff]));
      });
      const selection = await previewInstallation(catalog, project, '.agents/skills', imported.id);
      await install(catalog, project, '.agents/skills', imported.id, selection.destination, () => {});
      await call('exportLibrary');
      const index = JSON.parse(await fs.readFile(path.join(backup, 'library.json'), 'utf8'));
      assert.equal(index.skills.length, 3);
      assert.equal(index.installations, undefined);
      assert.equal(index.skills[1].origin.reference.toLowerCase(), linked.toLowerCase());
      assert.deepEqual(await fs.readdir(path.join(backup, 'content')), ['0', '2']);
      await fs.rename(linked, moved);
    } else {
      assert.deepEqual(await catalog.read(), { categories: [], skills: [] });
      const original = await fingerprint(installed);
      prompts.directory.push(backup, backup, moved);
      prompts.modal.push(undefined, 'Restore Library');
      await call('restoreLibrary');
      assert.deepEqual(await catalog.read(), { categories: [], skills: [] });
      await call('restoreLibrary');
      const data = await catalog.read();
      assert.equal(data.categories[1].parent, data.categories[0].id);
      assert.equal(data.installations, undefined);
      const [draft, local, imported] = data.skills;
      assert.equal(draft.origin.kind, 'created');
      assert.equal(draft.title, 'In Progress');
      assert.match(await fs.readFile(path.join(draft.origin.directory, 'SKILL.md'), 'utf8'), /Write instructions/);
      assert.equal(imported.origin.revision, revision);
      assert.deepEqual(await fs.readFile(path.join(imported.origin.directory, 'resource.bin')), Buffer.from([0, 0x80, 0xff]));
      assert.equal(local.origin.directory, null);
      assert.equal(local.origin.previousDirectory.toLowerCase(), linked.toLowerCase());
      await call('relink', { skill: local });
      const restored = (await catalog.read()).skills.find(skill => skill.id === local.id);
      assert.equal(restored.origin.directory.toLowerCase(), moved.toLowerCase());
      assert.equal(restored.privateNote, 'Synthetic private note');
      assert.deepEqual(restored.categories, data.categories.map(category => category.id));
      assert.equal(await fingerprint(installed), original);
    }
    assert.deepEqual(prompts.errors, []);
    assert.equal(prompts.input.length + prompts.directory.length + prompts.modal.length, 0);
    await fs.writeFile(path.join(root, phase + '-passed.txt'), vscode.version);
  } finally {
    Object.assign(vscode.window, originals);
  }
}

module.exports = { run };
