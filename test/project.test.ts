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

test('installed rows use Chat only when available and otherwise open the selected copy', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-chat-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'project');
  const destination = destinationFor(root, defaultSkillsPath, 'review');
  const otherDestination = destinationFor(root, '.github/skills', 'review');
  const manifest = '---\nname: review\ndescription: Review a form\n---\nRead the form.\n';
  const localEdit = 'Incomplete local edit to inspect.\n';
  const skillFile = path.join(otherDestination, 'SKILL.md');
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
  const catalog = new Catalog(path.join(base, 'catalog'));
  await catalog.update(data => { data.installations = [installed, edited]; });

  const openChat = 'workbench.action.chat.open';
  const newChat = 'workbench.action.chat.newChat';
  const chatAction = 'pluginSkills.openInChat';
  const fileAction = 'pluginSkills.openInstalledSkill';
  const chatCalls: unknown[][] = [];
  const shown: string[] = [];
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
  const rows = await project.getChildren();
  const first = rows.find((row: { record: Installation }) => row.record.destination === destination);
  const second = rows.find((row: { record: Installation }) => row.record.destination === otherDestination);
  const action = (row: typeof first) => project.getTreeItem(row).command;
  const runRow = (row: typeof first) => {
    const { command, arguments: [selection] } = action(row);
    return commands.get(command)!(selection);
  };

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
  assert.equal(await fs.readFile(skillFile, 'utf8'), localEdit);
  assert.equal(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8'), manifest);

  const parent = path.dirname(otherDestination);
  const outside = path.join(base, 'outside');
  await fs.rename(parent, outside);
  await fs.symlink(outside, parent, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(runRow(second), /path contains a link/);
  await assert.rejects(commands.get(fileAction)!({ record: { ...edited, root: outside } }), /current project/);
  assert.deepEqual(shown, [skillFile, skillFile]);
  assert.equal(await fs.readFile(path.join(outside, 'review', 'SKILL.md'), 'utf8'), localEdit);
});
