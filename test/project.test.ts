import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { Catalog, Installation } from '../src/catalog';
import { entry, fingerprint, identityOf } from '../src/filesystem';
import { defaultSkillsPath, destinationFor } from '../src/installations';

test('My Library stays usable when the selected workspace root is unavailable', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-project-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const workspaceFolder = (name: string) => {
    const fsPath = path.join(base, name);
    return { name, uri: { scheme: 'file', fsPath, toString: () => fsPath } };
  };
  const missing = workspaceFolder('missing');
  const healthy = workspaceFolder('healthy');
  const source = path.join(base, 'review');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'SKILL.md'), '---\nname: review\ndescription: Review a form\n---\nRead the form.\n');
  const destination = destinationFor(healthy.uri.fsPath, defaultSkillsPath, 'review');
  await fs.mkdir(destination, { recursive: true });

  const catalog = new Catalog(path.join(base, 'catalog'));
  await catalog.update(data => {
    data.skills.push({ id: 'review', origin: { kind: 'linked', directory: source }, categories: [] });
  });

  const vscode = {
    version: '1.95.0',
    EventEmitter: class { event() {} fire() {} },
    TreeItem: class { constructor(readonly label: string) {} },
    ThemeIcon: class {},
    workspace: {
      workspaceFolders: [missing, healthy],
      getConfiguration: () => ({ get: (_key: string, fallback: string) => fallback }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
      registerFileSystemProvider: () => ({ dispose() {} }),
    },
  };
  const moduleLoader = require('node:module');
  const originalLoad = moduleLoader._load;
  const mockLoad = t.mock.method(moduleLoader, '_load', function (this: unknown, id: string, ...args: unknown[]) {
    return id === 'vscode' ? vscode : originalLoad.call(this, id, ...args);
  });
  const { ProjectView, registerProject } = require('../src/project');
  const { LibraryView } = require('../src/library');
  mockLoad.mock.restore();

  const project = new ProjectView(catalog, new Map());
  project.selected = missing.uri.toString();
  const library = new LibraryView(catalog, project);
  const commands = new Map<string, () => Promise<void>>();
  registerProject({ subscriptions: [] }, catalog, project, {}, (id: string, run: () => Promise<void>) => {
    commands.set(id, run);
  }, () => library.refresh(), () => undefined);

  const [unavailable] = await library.getChildren();
  assert.equal(unavailable.title, 'review');
  assert.equal(library.getTreeItem(unavailable).description, 'Project unavailable');
  const [status] = await project.getChildren();
  assert.equal(project.getTreeItem(status).label, 'Project unavailable');

  await commands.get('refresh')!();
  project.selected = healthy.uri.toString();
  const [occupied] = await library.getChildren();
  assert.deepEqual(occupied.installation, { state: 'occupied', destination });

  project.selected = missing.uri.toString();
  await fs.writeFile(missing.uri.fsPath, 'A file replaced the project folder.');
  await commands.get('refresh')!();
  const [replaced] = await library.getChildren();
  assert.equal(replaced.installation.state, 'projectUnavailable');
});

test('install previews files and confirms the selected project and target before publishing', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-install-root-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const folder = (name: string) => {
    const fsPath = path.join(base, name);
    return { name, uri: { scheme: 'file', fsPath, toString: () => fsPath } };
  };
  const a = folder('A');
  const b = folder('B');
  await Promise.all([fs.mkdir(a.uri.fsPath), fs.mkdir(b.uri.fsPath)]);
  const catalog = new Catalog(path.join(base, 'catalog'));
  const skills = ['review', 'audit', 'check'];
  const contents = (name: string) => `---\nname: ${name}\ndescription: Check a form\n---\nRead the form.\n`;
  await catalog.update(async data => {
    for (const name of skills) {
      const directory = path.join(base, name);
      await fs.mkdir(directory);
      await fs.writeFile(path.join(directory, 'SKILL.md'), contents(name));
      data.skills.push({ id: name, origin: { kind: 'linked', directory }, categories: [] });
    }
  });
  const review = path.join(base, 'review');
  await fs.mkdir(path.join(review, 'notes'));
  await fs.mkdir(path.join(review, 'empty'));
  await fs.writeFile(path.join(review, '.asset'), Buffer.from([0, 1, 2]));
  await fs.writeFile(path.join(review, 'notes', '$(warning).txt'), '');
  await fs.writeFile(path.join(review, 'notes', 'café.txt'), 'café');
  const savedCatalog = await fs.readFile(catalog.file);

  const rootPicks: { names: string[]; choice?: string }[] = [];
  const confirmations: { root: string; destination: string; action?: string; beforeReturn?: () => void }[] = [];
  let reviews = 0;
  const workspace = {
    workspaceFolders: [a, b],
    getConfiguration: () => ({ get: (_key: string, fallback: string) => fallback }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
    registerFileSystemProvider: () => ({ dispose() {} }),
  };
  const vscode = {
    EventEmitter: class { event() {} fire() {} },
    ProgressLocation: { Notification: 1 },
    CancellationError: class extends Error {},
    workspace,
    window: {
      async showQuickPick(items: { label: string }[], options: { title?: string }) {
        if (options.title === 'Files to Install') {
          reviews++;
          assert.deepEqual(items.map(item => item.label), ['.asset', 'SKILL.md', 'notes/\\$(warning).txt', 'notes/café.txt']);
          assert.deepEqual(await fs.readdir(a.uri.fsPath), []);
          assert.deepEqual(await fs.readdir(b.uri.fsPath), []);
          assert.deepEqual(await fs.readFile(catalog.file), savedCatalog);
          return;
        }
        const pick = rootPicks.shift();
        assert.ok(pick, 'unexpected root picker');
        assert.deepEqual(items.map(item => item.label), pick.names);
        return items.find(item => item.label === pick.choice);
      },
      async showInformationMessage(_message: string, options: { modal: boolean; detail: string }, ...actions: string[]) {
        const confirmation = confirmations.shift();
        assert.ok(confirmation, 'unexpected installation confirmation');
        assert.equal(options.modal, true);
        assert.equal(options.detail.split('\n')[0], `Project root: ${confirmation.root}`);
        assert.ok(options.detail.split('\n')[1].endsWith(`: ${confirmation.destination}`));
        const name = path.basename(confirmation.destination);
        const fileSummary = name === 'review' ? `4 files · ${Buffer.byteLength(contents(name)) + 8} bytes` :
          `1 file · ${Buffer.byteLength(contents(name))} bytes`;
        assert.equal(options.detail.split('\n')[2], fileSummary);
        assert.deepEqual(actions, ['Install', 'Review Files…', 'Change Project…']);
        confirmation.beforeReturn?.();
        return confirmation.action;
      },
      withProgress: async (_options: unknown, run: (progress: unknown, token: { isCancellationRequested: boolean }) => Promise<void>) =>
        run(undefined, { isCancellationRequested: false }),
    },
  };
  const loader = require('node:module');
  const originalLoad = loader._load;
  const mockLoad = t.mock.method(loader, '_load', function (this: unknown, id: string, ...args: unknown[]) {
    return id === 'vscode' ? vscode : originalLoad.call(this, id, ...args);
  });
  const modulePath = require.resolve('../src/project');
  const originalModule = require.cache[modulePath];
  delete require.cache[modulePath];
  const { ProjectView, registerProject } = require(modulePath);
  if (originalModule) require.cache[modulePath] = originalModule;
  else delete require.cache[modulePath];
  mockLoad.mock.restore();

  const project = new ProjectView(catalog, new Map([
    [`installationTarget:${a.uri}`, 'claude'],
    [`installationTarget:${b.uri}`, 'copilot'],
  ]));
  type Run = (node?: { skill: { id: string }; title: string }) => Promise<void>;
  const commands = new Map<string, Run>();
  registerProject({ subscriptions: [] }, catalog, project, {}, (id: string, run: Run) => {
    commands.set(id, run);
  }, () => {}, () => {});
  const install = (name: string) => commands.get('install')!({ skill: { id: name }, title: name });
  const claude = (name: string) => destinationFor(a.uri.fsPath, '.claude/skills', name);
  const copilot = (name: string) => destinationFor(b.uri.fsPath, '.github/skills', name);
  const confirm = (root: typeof a, destination: string, action?: string, beforeReturn?: () => void) => {
    confirmations.push({ root: root.uri.fsPath, destination, action, beforeReturn });
  };
  const assertCopy = async (destination: string, name: string) => {
    assert.equal(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8'), contents(name));
  };

  rootPicks.push({ names: ['A', 'B'] });
  await install('review');
  rootPicks.push({ names: ['A', 'B'], choice: 'B' });
  await commands.get('selectProject')!();
  confirm(b, copilot('review'), 'Review Files…');
  confirm(b, copilot('review'));
  await install('review');
  confirm(b, copilot('review'), 'Change Project…');
  rootPicks.push({ names: ['A', 'B'], choice: 'A' });
  confirm(a, claude('review'));
  await install('review');
  assert.equal(project.active(), b);
  assert.deepEqual(await fs.readdir(a.uri.fsPath), []);
  assert.deepEqual(await fs.readdir(b.uri.fsPath), []);
  assert.deepEqual((await catalog.read()).installations ?? [], []);
  assert.deepEqual(await fs.readFile(catalog.file), savedCatalog);

  confirm(b, copilot('review'), 'Review Files…');
  confirm(b, copilot('review'), 'Install');
  await install('review');
  await assertCopy(copilot('review'), 'review');
  assert.equal(reviews, 2);
  assert.deepEqual((await fs.readdir(copilot('review'))).sort(), ['.asset', 'SKILL.md', 'empty', 'notes']);
  assert.deepEqual(await fs.readFile(path.join(copilot('review'), '.asset')), Buffer.from([0, 1, 2]));
  assert.equal(await fs.readFile(path.join(copilot('review'), 'notes', '$(warning).txt'), 'utf8'), '');
  assert.equal(await fs.readFile(path.join(copilot('review'), 'notes', 'café.txt'), 'utf8'), 'café');
  confirm(b, copilot('audit'), 'Change Project…');
  rootPicks.push({ names: ['A', 'B'], choice: 'A' });
  confirm(a, claude('audit'), 'Install');
  await install('audit');
  assert.equal(project.active(), a);
  await assertCopy(claude('audit'), 'audit');
  assert.equal(await entry(copilot('audit')), undefined);
  assert.equal(await entry(claude('review')), undefined);

  const moved = path.join(base, 'moved-a');
  await fs.rename(a.uri.fsPath, moved);
  rootPicks.push({ names: ['B'], choice: 'B' });
  confirm(b, copilot('check'), 'Install', () => { workspace.workspaceFolders = [a]; });
  await assert.rejects(install('check'), /Cannot open project folder/);
  assert.equal(await entry(copilot('check')), undefined);
  assert.equal(await entry(a.uri.fsPath), undefined);

  workspace.workspaceFolders = [b];
  rootPicks.push({ names: ['B'], choice: 'B' });
  confirm(b, copilot('check'), 'Install');
  await install('check');
  await assertCopy(copilot('check'), 'check');
  assert.deepEqual((await catalog.read()).installations?.map(record => [record.root, record.destination]), [
    [b.uri.fsPath, copilot('review')], [a.uri.fsPath, claude('audit')], [b.uri.fsPath, copilot('check')],
  ]);
  assert.deepEqual(rootPicks, []);
  assert.deepEqual(confirmations, []);
});

test('installed rows keep the Chat fallback and expose verified file actions for the selected copy', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-chat-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'project');
  const destination = destinationFor(root, defaultSkillsPath, 'review');
  const otherDestination = destinationFor(root, '.github/skills', 'review');
  const manifest = '---\nname: review\ndescription: Review a form\n---\nRead the form.\n';
  const localEdit = 'Incomplete local edit to inspect.\n';
  const skillFile = path.join(otherDestination, 'SKILL.md');
  const originalFile = path.join(destination, 'SKILL.md');
  const source = path.join(base, 'source');
  async function recordAt(directory: string, contents: string): Promise<Installation> {
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'SKILL.md'), contents);
    return {
      root, destination: directory, skillId: 'review', title: 'Review',
      identity: identityOf(await entry(directory))!, fingerprint: await fingerprint(directory),
    };
  }
  const installed = await recordAt(destination, manifest);
  const edited = await recordAt(otherDestination, manifest);
  await fs.writeFile(skillFile, localEdit);
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'SKILL.md'), manifest);
  const catalog = new Catalog(path.join(base, 'catalog'));
  await catalog.update(data => {
    data.installations = [installed, edited];
    data.skills.push({ id: 'review', origin: { kind: 'linked', directory: source }, categories: [] });
  });

  const openChat = 'workbench.action.chat.open';
  const newChat = 'workbench.action.chat.newChat';
  const chatAction = 'pluginSkills.openInChat';
  const fileAction = 'pluginSkills.openInstalledSkill';
  const revealAction = 'pluginSkills.revealInstalledSkill';
  const chatCalls: unknown[][] = [];
  const shown: string[] = [];
  const revealed: unknown[] = [];
  let disabled = false;
  let chatAvailable = false;
  let availableCommands = [openChat, newChat];
  const vscode = {
    version: '1.108.0',
    EventEmitter: class { event() {} fire() {} },
    TreeItem: class { constructor(readonly label: string) {} },
    ThemeIcon: class {},
    Uri: { file: (file: string) => file },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: root, scheme: 'file' } }],
      getConfiguration: () => ({ get: () => disabled }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
      registerFileSystemProvider: () => ({ dispose() {} }),
      openTextDocument: async (file: string) => file,
    },
    window: { showTextDocument: async (file: string) => { shown.push(file); } },
    commands: {
      getCommands: async () => availableCommands,
      async executeCommand(id: string, ...args: unknown[]) {
        if (id === 'setContext') {
          assert.equal(args[0], 'pluginSkills.chatAvailable');
          chatAvailable = args[1] === true;
        } else if (id === 'revealFileInOS') {
          revealed.push(...args);
        } else {
          chatCalls.push([id, ...args]);
        }
      },
    },
  };
  const loader = require('node:module');
  const originalLoad = loader._load;
  const mockLoad = t.mock.method(loader, '_load', function (this: unknown, id: string, ...args: unknown[]) {
    return id === 'vscode' ? vscode : originalLoad.call(this, id, ...args);
  });
  const modulePath = require.resolve('../src/project');
  const originalModule = require.cache[modulePath];
  delete require.cache[modulePath];
  const { ProjectView, registerProject } = require(modulePath);
  if (originalModule) require.cache[modulePath] = originalModule;
  else delete require.cache[modulePath];
  mockLoad.mock.restore();

  const project = new ProjectView(catalog, new Map());
  type OpenRow = (node: { record: Installation }) => Promise<void>;
  const commands = new Map<string, OpenRow>();
  const controls = registerProject({ subscriptions: [] }, catalog, project, {}, (id: string, run: OpenRow) => {
    commands.set(`pluginSkills.${id}`, run);
  }, () => {}, () => {});
  async function findRow(directory: string) {
    const rows = await project.getChildren();
    const row = rows.find((candidate: { record: Installation }) => candidate.record.destination === directory);
    assert.ok(row);
    return row;
  }
  const first = await findRow(destination);
  const second = await findRow(otherDestination);
  const action = (row: typeof first) => project.getTreeItem(row).command;
  const runRow = (row: typeof first) => {
    const { command, arguments: [selection] } = action(row);
    return commands.get(command)!(selection);
  };
  const menus = require('../../package.json').contributes.menus['view/item/context'] as { command: string; when: string }[];
  async function runFileActions(row: typeof first) {
    const item = project.getTreeItem(row);
    for (const id of [fileAction, revealAction]) {
      const menu = menus.find(menu => menu.command === id);
      assert.ok(menu, `${id} must have a context menu entry`);
      const context = menu.when.match(/^view == pluginSkills\.project && viewItem =~ \/(.+)\/$/);
      assert.ok(context, `${id} must be available in the project context menu independently of Chat`);
      assert.match(item.contextValue, new RegExp(context[1]));
      await commands.get(menu.command)!(row);
    }
  }

  await controls.updateChatAvailability();
  assert.equal(chatAvailable, false);
  assert.equal(action(second).command, fileAction);
  await runRow(second);
  assert.deepEqual(shown, [skillFile]);

  vscode.version = '1.109.0';
  for (const missing of [openChat, newChat]) {
    availableCommands = [openChat, newChat].filter(id => id !== missing);
    await controls.updateChatAvailability();
    assert.equal(chatAvailable, false);
    assert.equal(action(first).command, fileAction);
  }
  assert.deepEqual(chatCalls, []);

  availableCommands = [openChat, newChat];
  await controls.updateChatAvailability();
  assert.equal(chatAvailable, true);
  assert.equal(action(first).command, chatAction);
  await runRow(first);
  assert.deepEqual(chatCalls, [
    [openChat],
    [newChat, { agentMode: true, inputValue: '/review ', isPartialQuery: true }],
  ]);
  await runFileActions(first);
  await runFileActions(second);
  assert.deepEqual(shown.splice(1), [originalFile, skillFile]);
  assert.deepEqual(revealed.splice(0), [originalFile, skillFile]);

  // A row that was already rendered can still be activated after a command disappears.
  const previousAction = action(second);
  availableCommands = [openChat];
  await commands.get(previousAction.command)!(second);
  assert.equal(chatAvailable, false);
  assert.equal(action(second).command, fileAction);
  assert.deepEqual(shown, [skillFile, skillFile]);
  assert.equal(chatCalls.length, 2);

  availableCommands = [openChat, newChat];
  await controls.updateChatAvailability();
  assert.equal(chatAvailable, true);
  disabled = true;
  await controls.updateChatAvailability();
  assert.equal(action(second).command, fileAction);
  assert.equal(chatAvailable, false);
  await catalog.update(data => { data.skills = []; });
  await runFileActions(await findRow(otherDestination));
  assert.deepEqual(shown.splice(2), [skillFile]);
  assert.deepEqual(revealed.splice(0), [skillFile]);
  assert.equal(await fs.readFile(skillFile, 'utf8'), localEdit);
  assert.equal(await fs.readFile(originalFile, 'utf8'), manifest);
  assert.equal(await fs.readFile(path.join(source, 'SKILL.md'), 'utf8'), manifest);

  await catalog.update(data => { data.installations = [edited]; });
  for (const id of [fileAction, revealAction]) {
    await assert.rejects(commands.get(id)!(first), /no longer in the project/);
  }
  const savedFile = path.join(otherDestination, 'backup.md');
  await fs.rename(skillFile, savedFile);
  await fs.mkdir(skillFile);
  for (const id of [fileAction, revealAction]) {
    await assert.rejects(commands.get(id)!(second), /SKILL.md must be a regular file/);
  }
  await fs.rmdir(skillFile);
  await fs.rename(savedFile, skillFile);

  const parent = path.dirname(otherDestination);
  const outside = path.join(base, 'outside');
  await fs.rename(parent, outside);
  await fs.symlink(outside, parent, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(runRow(second), /path contains a link/);
  for (const id of [fileAction, revealAction]) {
    await assert.rejects(commands.get(id)!(second), /path contains a link/);
    await assert.rejects(commands.get(id)!({ record: { ...edited, root: outside } }), /current project/);
  }
  assert.deepEqual(shown, [skillFile, skillFile]);
  assert.deepEqual(revealed, []);
  assert.equal(await fs.readFile(path.join(outside, 'review', 'SKILL.md'), 'utf8'), localEdit);
});
