import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, TestContext } from 'node:test';
import { Catalog } from '../src/catalog';
import { entry, fingerprint, identityOf } from '../src/filesystem';

type TreeProvider = {
  getChildren(parent?: unknown): Promise<any[]>;
  getTreeItem(node: unknown): { command: { command: string; arguments: unknown[] }; tooltip: string };
  onDidChangeTreeData(listener: () => void): void;
};

async function activateForTest(t: TestContext, vscode: object, catalog: Catalog) {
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
    await require('../src/extension').activate({
      subscriptions: [], workspaceState: new Map(), globalStorageUri: { fsPath: catalog.directory },
    });
  } finally {
    for (const [index, id] of modules.entries()) {
      const previous = cached[index];
      if (previous) require.cache[id] = previous;
      else delete require.cache[id];
    }
    mockLoad.mock.restore();
    watcher.mock.restore();
  }
}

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
  await activateForTest(t, vscode, catalog);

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

type Choice = { label: string; id?: string | null; detail?: string; picked?: boolean; kind?: number };
type Choose = (items: Choice[], options: { title?: string; placeHolder?: string; canPickMany?: boolean }) => Choice | Choice[] | undefined;

async function activateLibraryForTest(t: TestContext, catalog: Catalog, project: string) {
  type Run = (...args: unknown[]) => Promise<void>;
  const commands = new Map<string, Run>();
  const executeCommand = async (id: string, ...args: unknown[]) => {
    if (id !== 'setContext') await commands.get(id)!(...args);
  };
  const inputs: { value: string; answer?: string }[] = [];
  const picks: Choose[] = [];
  const disposable = { dispose() {} };
  const views: { library?: TreeProvider; project?: TreeProvider } = {};
  await activateForTest(t, {
    version: '1.95.0',
    EventEmitter: class { event() {} fire() {} },
    TreeItem: class { constructor(readonly label: string) {} },
    ThemeIcon: class {},
    TreeItemCollapsibleState: { Collapsed: 1, Expanded: 2 },
    QuickPickItemKind: { Separator: -1 },
    ProgressLocation: { Notification: 1 },
    commands: {
      executeCommand, getCommands: async () => [],
      registerCommand(id: string, run: Run) { commands.set(id, run); return disposable; },
    },
    extensions: { onDidChange: () => disposable },
    workspace: {
      workspaceFolders: [{ name: 'project', uri: { fsPath: project, scheme: 'file', toString: () => project } }],
      getConfiguration: () => ({ get: (_key: string, fallback: string) => fallback }),
      onDidChangeConfiguration: () => disposable,
      onDidChangeWorkspaceFolders: () => disposable,
      onDidSaveTextDocument: () => disposable,
      registerFileSystemProvider: () => disposable,
    },
    window: {
      createTreeView(id: string, { treeDataProvider }: { treeDataProvider: TreeProvider }) {
        if (id === 'pluginSkills.library') views.library = treeDataProvider;
        if (id === 'pluginSkills.project') views.project = treeDataProvider;
        return { dispose() {} };
      },
      onDidChangeWindowState: () => disposable,
      async showInputBox({ value }: { value: string }) {
        const input = inputs.shift();
        assert.ok(input, 'unexpected input box');
        assert.equal(value, input.value);
        return input.answer;
      },
      async showQuickPick(items: Choice[], options: Parameters<Choose>[1]) {
        const pick = picks.shift();
        assert.ok(pick, 'unexpected quick pick');
        return pick(items, options);
      },
      showInformationMessage: async () => 'Install',
      withProgress: async (_options: unknown, run: (progress: unknown, token: object) => Promise<void>) =>
        run(undefined, { isCancellationRequested: false, onCancellationRequested: () => disposable }),
      showErrorMessage: assert.fail,
    },
  }, catalog);

  const { library, project: installedView } = views;
  assert.ok(library);
  assert.ok(installedView);
  async function openDetails(row: unknown) {
    const { command, arguments: args } = library!.getTreeItem(row).command;
    await executeCommand(command, ...args);
  }
  return { library, installedView, executeCommand, inputs, picks, openDetails };
}

test('the project context menu saves the edited installation in the chosen library folder', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-new-favorite-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, 'source');
  const root = path.join(base, 'project');
  const destination = path.join(root, '.agents', 'skills', 'review');
  const original = '---\nname: review\ndescription: Original description\n---\nOriginal instructions.\n';
  const edited = '---\nname: project-review\ndescription: Edited description\n---\nProject-specific instructions.\n';
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'SKILL.md'), original);
  await fs.writeFile(path.join(source, 'obsolete.txt'), 'Original resource');
  await fs.cp(source, destination, { recursive: true });
  const record = {
    root, destination, skillId: 'original', title: 'Review',
    identity: identityOf(await entry(destination))!, fingerprint: await fingerprint(destination),
  };
  await fs.writeFile(path.join(destination, 'SKILL.md'), edited);
  await fs.unlink(path.join(destination, 'obsolete.txt'));
  await fs.mkdir(path.join(destination, 'references'));
  const resource = path.join('references', 'fixture.bin');
  await fs.writeFile(path.join(destination, resource), Buffer.from([0, 255, 128]));
  const sourceHash = await fingerprint(source);
  const editedHash = await fingerprint(destination);
  const catalog = new Catalog(path.join(base, 'catalog'));
  const favorite = { id: 'original', title: 'Review', origin: { kind: 'linked' as const, directory: source },
    categories: [], privateNote: 'Original private note' };
  await catalog.update(data => {
    data.categories = [{ id: 'parent', name: 'Work', parent: null }, { id: 'child', name: 'Reviews', parent: 'parent' }];
    data.installations = [record];
    data.skills = [favorite];
  });
  const { library, installedView, executeCommand, picks } = await activateLibraryForTest(t, catalog, root);
  const [row] = await installedView.getChildren();
  assert.equal(row.state, 'modified');
  const menu = require('../../package.json').contributes.menus['view/item/context'].find(
    (item: { command: string }) => item.command === 'pluginSkills.saveAsNewFavorite',
  );
  assert.ok(menu);
  const when = /^view == pluginSkills\.project && viewItem =~ \/(.+)\/$/.exec(menu.when);
  assert.ok(when);
  const context = new RegExp(when[1]);
  for (const state of ['installed', 'modified', 'updated']) assert.match(`pluginSkillsProject_${state}`, context);
  for (const state of ['conflict', 'pending', 'projectUnavailable']) assert.doesNotMatch(`pluginSkillsProject_${state}`, context);
  const save = () => executeCommand(menu.command, row);
  const before = await catalog.read();
  const content = path.join(catalog.directory, 'content');
  picks.push((items, options) => {
    assert.equal(options.placeHolder, 'Choose a folder for the new favorite');
    assert.deepEqual(items.map(item => item.label), ['Library Root', 'Work', 'Work → Reviews']);
    return undefined;
  });
  await save();
  assert.deepEqual(await catalog.read(), before);
  await assert.rejects(fs.access(content), { code: 'ENOENT' });

  const parent = (await library.getChildren()).find(node => node.id === 'parent');
  const [child] = await library.getChildren(parent);
  assert.deepEqual(await library.getChildren(child), []);
  picks.push(items => items.find(item => item.id === 'child'));
  await save();
  const after = await catalog.read();
  const [saved] = after.skills.filter(skill => skill.id !== favorite.id);
  assert.equal(after.skills.length, 2);
  assert.deepEqual(after.skills[0], favorite);
  assert.deepEqual(after.installations, before.installations);
  assert.equal(saved.origin.kind, 'created');
  assert.equal(saved.origin.directory, path.join(content, saved.id));
  assert.deepEqual(saved.categories, ['child']);
  assert.equal(saved.title, 'Review (Project Copy)');
  assert.equal(saved.privateNote, undefined);
  assert.equal(saved.installationName, 'project-review');
  assert.equal(saved.description, 'Edited description');
  assert.equal(await fingerprint(saved.origin.directory), editedHash);
  assert.equal(await fingerprint(destination), editedHash);
  assert.equal(await fingerprint(source), sourceHash);
  assert.equal((await library.getChildren(child))[0].skill.id, saved.id);
  assert.equal((await installedView.getChildren())[0].state, 'modified');
});

test('My Library edits and searches one private note across categories without changing skill files', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-private-note-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, 'review');
  const project = path.join(base, 'project');
  const destination = path.join(project, '.agents', 'skills', 'review');
  await fs.mkdir(source);
  await fs.mkdir(project);
  const manifest = '---\nname: review\ndescription: Read the checklist\n---\nReview the form.\n';
  await fs.writeFile(path.join(source, 'SKILL.md'), manifest);
  await fs.writeFile(path.join(source, 'example.txt'), 'Example supporting file.');
  const original = await fingerprint(source);
  const catalog = new Catalog(path.join(base, 'catalog'));
  await catalog.update(data => {
    data.categories = ['first', 'second', 'unrelated'].map(id => ({ id, name: id, parent: null }));
    data.skills.push({ id: 'review', origin: { kind: 'linked', directory: source }, categories: ['first', 'second'] });
    data.skills.push({ id: 'other', origin: { kind: 'linked', directory: path.join(base, 'unavailable') }, categories: ['unrelated'] });
  });

  const { library, executeCommand, inputs, picks, openDetails } = await activateLibraryForTest(t, catalog, project);
  async function row(id: string) {
    const folder = (await library.getChildren()).find((node: { id: string }) => node.id === id);
    assert.ok(folder, `missing folder: ${id}`);
    const [skill] = await library.getChildren(folder);
    return skill;
  }
  async function chooseDetail(id: string, label: string, note?: string) {
    picks.push(items => {
      const selected = items.find(item => item.label === label);
      assert.ok(selected, `missing action: ${label}`);
      if (note) assert.ok(selected.detail?.includes(`Private note: ${note}`));
      return selected;
    });
    await openDetails(await row(id));
  }
  const note = 'Réserve for fieldwork';
  const query = 'reserve for fieldwork';
  const edit = 'pluginSkills.editPrivateNote';
  inputs.push({ value: '', answer: `  ${note}  ` });
  await chooseDetail('first', 'Edit Private Note');
  assert.equal((await new Catalog(catalog.directory).read()).skills[0].privateNote, note);
  assert.equal(await fingerprint(source), original);
  assert.deepEqual(await fs.readdir(project), []);

  inputs.push({ value: '', answer: query });
  await executeCommand('pluginSkills.search');
  assert.deepEqual((await library.getChildren()).map((node: { id: string }) => node.id), ['first', 'second']);
  for (const category of ['first', 'second']) {
    const match = await row(category);
    assert.equal(match.skill.id, 'review');
    assert.ok(library.getTreeItem(match).tooltip.includes(`Private note: ${note}`));
  }

  const saved = await fs.readFile(catalog.file);
  inputs.push({ value: note });
  await chooseDetail('second', 'Edit Private Note', note);
  assert.deepEqual(await fs.readFile(catalog.file), saved);

  await chooseDetail('second', 'Install', note);
  assert.equal(await fingerprint(destination), original);
  const editedCopy = manifest + '\nA local installation edit.\n';
  await fs.writeFile(path.join(destination, 'SKILL.md'), editedCopy);
  const installed = await fingerprint(destination);

  inputs.push({ value: note, answer: 'Use for a later audit' });
  await executeCommand(edit, await row('second'));
  assert.deepEqual(await library.getChildren(), [{ kind: 'message' }]);
  inputs.push({ value: query, answer: 'later audit' });
  await executeCommand('pluginSkills.search');
  assert.equal((await row('first')).skill.privateNote, 'Use for a later audit');
  inputs.push({ value: 'Use for a later audit', answer: '   ' });
  await chooseDetail('first', 'Edit Private Note', 'Use for a later audit');
  assert.equal(Object.hasOwn((await catalog.read()).skills[0], 'privateNote'), false);
  assert.deepEqual(await library.getChildren(), [{ kind: 'message' }]);

  inputs.push({ value: 'later audit', answer: 'checklist' });
  await executeCommand('pluginSkills.search');
  assert.equal((await row('first')).skill.id, 'review');
  await executeCommand('pluginSkills.clearSearch');
  assert.equal((await row('unrelated')).skill.id, 'other');
  assert.equal(await fingerprint(source), original);
  assert.equal(await fingerprint(destination), installed);
  assert.deepEqual(inputs, []);
  assert.deepEqual(picks, []);
});

test('My Library edits all folders from favorite details and preserves the installed skill', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-memberships-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, 'review');
  const project = path.join(base, 'project');
  const destination = path.join(project, '.agents', 'skills', 'review');
  await fs.mkdir(source);
  await fs.mkdir(project);
  await fs.writeFile(path.join(source, 'SKILL.md'), '---\nname: review\ndescription: Review a form\n---\nRead the form.\n');
  const catalog = new Catalog(path.join(base, 'catalog'));
  await catalog.update(data => {
    data.categories = [
      { id: 'field', name: 'Field', parent: null }, { id: 'field-tools', name: 'Tools', parent: 'field' },
      { id: 'office', name: 'Office', parent: null }, { id: 'office-tools', name: 'Tools', parent: 'office' },
      { id: 'archive', name: 'Archive', parent: null },
    ];
    data.skills.push({ id: 'review', origin: { kind: 'linked', directory: source }, categories: ['field-tools', 'office-tools'] });
  });
  const { library, executeCommand, picks, openDetails } = await activateLibraryForTest(t, catalog, project);
  async function children(...ids: string[]) {
    let rows = await library.getChildren();
    for (const id of ids) {
      const folder = rows.find(node => node.id === id);
      assert.ok(folder, `missing folder: ${id}`);
      rows = await library.getChildren(folder);
    }
    return rows;
  }
  function details(folders: string[], action = 'Edit Folder Memberships…'): Choose {
    return items => {
      const heading = items.findIndex(item => item.kind === -1 && item.label === 'Folder Memberships');
      assert.ok(heading >= 0);
      assert.deepEqual(items.slice(heading + 1).map(item => item.label), folders);
      const selected = items.find(item => item.label === action);
      assert.ok(selected, `missing action: ${action}`);
      return selected;
    };
  }
  const existing = ['Field → Tools', 'Office → Tools'];
  picks.push(details(existing, 'Install'));
  await openDetails((await children('field', 'field-tools'))[0]);
  const before = await catalog.read();
  assert.equal(before.installations?.[0].skillId, 'review');
  const installed = await fingerprint(destination);
  const saved = await fs.readFile(catalog.file);

  const picker = (checked: string[], selected?: string[]): Choose => (items, options) => {
    assert.equal(options.title, 'Edit Folder Memberships');
    assert.equal(options.canPickMany, true);
    assert.deepEqual(items.map(item => item.label), ['Archive', 'Field', 'Field → Tools', 'Office', 'Office → Tools']);
    assert.deepEqual(items.filter(item => item.picked).map(item => item.label), checked);
    return selected && items.filter(item => selected.includes(item.label));
  };
  const fromOffice = (await children('office', 'office-tools'))[0];
  picks.push(details(existing), picker(existing));
  await openDetails(fromOffice);
  assert.deepEqual(await fs.readFile(catalog.file), saved);

  picks.push(picker(existing, ['Archive', 'Office → Tools']));
  await executeCommand('pluginSkills.editMemberships', fromOffice);
  assert.deepEqual(await children('field', 'field-tools'), []);
  for (const rows of [await children('archive'), await children('office', 'office-tools')]) {
    assert.equal(rows[0].skill.id, 'review');
    assert.equal(rows[0].installation.state, 'installed');
  }

  const updated = ['Archive', 'Office → Tools'];
  picks.push(details(updated, 'Archive'), picker(updated, []));
  await openDetails((await children('archive'))[0]);
  assert.deepEqual(await children('archive'), []);
  assert.deepEqual(await children('office', 'office-tools'), []);
  const root = (await children()).filter(node => node.kind === 'skill');
  assert.deepEqual(root.map(node => [node.skill.id, node.installation.state]), [['review', 'installed']]);
  picks.push(details(['Library Root']), picker([]));
  await openDetails(root[0]);
  assert.deepEqual(await catalog.read(), { ...before, skills: [{ ...before.skills[0], categories: [] }] });
  assert.equal(await fingerprint(source), installed);
  assert.equal(await fingerprint(destination), installed);
  assert.deepEqual(picks, []);
});
