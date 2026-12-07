import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { Catalog } from '../src/catalog';
import { entry, fingerprint, identityOf } from '../src/filesystem';

test('the save listener skips tree scans for unrelated files and updates both views for skill edits', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-save-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'project');
  const workspacePath = path.join(base, 'project-alias');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const source = path.join(base, 'review');
  const target = path.join(root, '.custom', 'skills');
  const destination = path.join(target, 'review');
  const manifest = '---\nname: review\ndescription: Review a form\n---\nRead the form.\n';
  for (const directory of [source, destination]) {
    await fs.mkdir(path.join(directory, 'notes'), { recursive: true });
    await fs.writeFile(path.join(directory, 'SKILL.md'), manifest);
    await fs.writeFile(path.join(directory, 'notes', 'index.txt'), 'Original notes');
  }
  await fs.symlink(root, workspacePath, linkType);
  const catalog = new Catalog(path.join(base, 'catalog'));
  await catalog.update(async data => {
    data.categories = ['first', 'second'].map(id => ({ id, name: id, parent: null }));
    data.skills.push({ id: 'review', origin: { kind: 'linked', directory: source }, categories: ['first', 'second'] });
    data.installations = [{
      root, destination, skillId: 'review', title: 'Review',
      identity: identityOf(await entry(destination))!, fingerprint: await fingerprint(destination),
    }];
  });

  type TreeProvider = { getChildren(parent?: unknown): Promise<any[]>; onDidChangeTreeData(listener: () => void): void };
  const commands = new Map<string, () => Promise<void>>();
  const views = new Map<string, TreeProvider>();
  const disposable = { dispose() {} };
  const uri = (file: string, scheme = 'file') => ({ fsPath: file, scheme, toString: () => file });
  type SaveListener = (document: { uri: ReturnType<typeof uri> }) => void | Promise<void>;
  let onSave: SaveListener | undefined;
  const vscode = {
    version: '1.95.0',
    EventEmitter: class {
      listeners: (() => void)[] = [];
      event = (listener: () => void) => { this.listeners.push(listener); };
      fire() { for (const listener of this.listeners) listener(); }
      dispose() {}
    },
    commands: {
      executeCommand: async () => {}, getCommands: async () => [],
      registerCommand(id: string, run: () => Promise<void>) { commands.set(id, run); return disposable; },
    },
    extensions: { onDidChange: () => disposable },
    window: {
      createTreeView(id: string, options: { treeDataProvider: TreeProvider }) {
        views.set(id, options.treeDataProvider);
        return disposable;
      },
      onDidChangeWindowState: () => disposable,
    },
    workspace: {
      workspaceFolders: [{ name: 'project', uri: uri(workspacePath) }],
      getConfiguration: () => ({ get: () => '.custom/skills' }),
      onDidChangeConfiguration: () => disposable,
      onDidChangeWorkspaceFolders: () => disposable,
      onDidSaveTextDocument(listener: SaveListener) { onSave = listener; return disposable; },
      registerFileSystemProvider: () => disposable,
    },
  };
  const manifests = require('../src/manifest');
  const manifestReads = t.mock.method(manifests, 'readSkill');
  const fingerprints = t.mock.method(require('../src/filesystem'), 'fingerprint');
  const watcher = t.mock.method(require('node:fs'), 'watch', () => ({ on() {}, close() {} }));
  const loader = require('node:module');
  const originalLoad = loader._load;
  const mockLoad = t.mock.method(loader, '_load', function (this: unknown, id: string, ...args: unknown[]) {
    return id === 'vscode' ? vscode : originalLoad.call(this, id, ...args);
  });
  // The VS Code modules capture the API object when loaded. Restore the cache for other tests.
  const modules = ['extension', 'library', 'project'].map(name => require.resolve(`../src/${name}`));
  const cached = modules.map(id => require.cache[id]);
  try {
    for (const id of modules) delete require.cache[id];
    await require('../src/extension').activate({ subscriptions: [], workspaceState: new Map(), globalStorageUri: uri(catalog.directory) });
  } finally {
    for (const [index, id] of modules.entries()) {
      const previous = cached[index];
      if (previous) require.cache[id] = previous;
      else delete require.cache[id];
    }
    mockLoad.mock.restore();
    watcher.mock.restore();
  }

  const library = views.get('pluginSkills.library')!;
  const project = views.get('pluginSkills.project')!;
  const libraryRows = async () => Promise.all((await library.getChildren())
    .filter(row => row.kind === 'category').map(async folder => (await library.getChildren(folder))[0]));
  let libraryRenders: ReturnType<typeof libraryRows>[] = [];
  let projectRenders: ReturnType<typeof project.getChildren>[] = [];
  library.onDidChangeTreeData(() => libraryRenders.push(libraryRows()));
  project.onDidChangeTreeData(() => projectRenders.push(project.getChildren()));

  assert.deepEqual((await libraryRows()).map(row => row.installation.state), ['installed', 'installed']);
  assert.equal((await project.getChildren())[0].state, 'installed');
  manifestReads.mock.resetCalls();
  fingerprints.mock.resetCalls();

  async function save(file: string, contents: string) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents);
    await onSave!({ uri: uri(file) });
  }

  await save(path.join(root, 'README.md'), 'Unrelated documentation');
  await save(path.join(workspacePath, 'notes.txt'), 'Unrelated file opened via the workspace alias');
  await save(path.join(base, 'review-other', 'SKILL.md'), manifest);
  await save(path.join(root, '.custom', 'skills-other', 'review', 'notes.txt'), 'Sibling target');
  await save(path.join(target, 'README.md'), 'Target documentation');
  await onSave!({ uri: uri(path.join(source, 'SKILL.md'), 'untitled') });
  await Promise.all([...libraryRenders, ...projectRenders]);
  assert.equal(manifestReads.mock.callCount(), 0);
  assert.equal(fingerprints.mock.callCount(), 0);
  assert.equal(libraryRenders.length, 0);
  assert.equal(projectRenders.length, 0);

  async function renderedState(state: string) {
    assert.equal(libraryRenders.length, 1);
    assert.equal(projectRenders.length, 1);
    const rows = await libraryRenders[0];
    assert.deepEqual(rows.map(row => row.skill.id), ['review', 'review']);
    assert.deepEqual(rows.map(row => row.installation.state), [state, state]);
    assert.equal((await projectRenders[0])[0].state, state);
    libraryRenders = [];
    projectRenders = [];
    return rows;
  }

  const workspaceLink = path.join(root, 'linked-review');
  await fs.symlink(source, workspaceLink, linkType);
  await save(path.join(workspaceLink, 'notes', 'index.txt'), 'Updated source notes');
  await renderedState('updated');

  await save(path.join(source, 'SKILL.md'), manifest.replace('Review a form', 'Review an application'));
  const rows = await renderedState('updated');
  assert.deepEqual(rows.map(row => row.manifest.description), ['Review an application', 'Review an application']);
  assert.equal((await catalog.read()).skills[0].description, 'Review an application');

  const installedNotes = path.join(destination, 'notes', 'index.txt');
  await save(installedNotes, 'Edited installed notes');
  await renderedState('modified');

  await fs.writeFile(installedNotes, 'Original notes');
  await commands.get('pluginSkills.refresh')!();
  await renderedState('updated');

  const otherSource = path.join(base, 'other');
  await fs.mkdir(otherSource);
  await fs.writeFile(path.join(otherSource, 'SKILL.md'), manifest.replace('name: review', 'name: other'));
  await catalog.update(data => {
    data.skills.push({ id: 'other', origin: { kind: 'linked', directory: otherSource }, categories: [] });
  });
  await commands.get('pluginSkills.refresh')!();
  const [available] = (await library.getChildren()).filter(row => row.skill?.id === 'other');
  assert.equal(available.installation.state, 'available');
  // Open the destination through its canonical path while VS Code uses the workspace alias.
  await save(path.join(target, process.platform === 'win32' ? 'OTHER' : 'other', 'notes.txt'), 'Unmanaged skill folder');
  const [occupied] = (await library.getChildren()).filter(row => row.skill?.id === 'other');
  assert.equal(occupied.installation.state, 'occupied');
  await Promise.all([...libraryRenders, ...projectRenders]);

  const alternate = path.join(root, '.alternate', 'skills', 'review');
  await fs.cp(destination, alternate, { recursive: true });
  await catalog.update(async data => {
    data.installations!.push({
      ...data.installations![0], destination: alternate, identity: identityOf(await entry(alternate))!,
    });
  });
  await commands.get('pluginSkills.refresh')!();
  await Promise.all([...libraryRenders, ...projectRenders]);
  const previousRenders = projectRenders.length;
  await save(path.join(alternate, 'notes', 'index.txt'), 'Edited other target');
  assert.equal(projectRenders.length, previousRenders + 1);
  const [changedCopy] = (await projectRenders.at(-1)!).filter(row => row.record.destination === alternate);
  assert.equal(changedCopy.state, 'modified');
  await libraryRenders.at(-1);
});
