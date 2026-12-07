import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { Catalog } from '../src/catalog';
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
    EventEmitter: class { event() {} fire() {} },
    TreeItem: class { constructor(readonly label: string) {} },
    ThemeIcon: class {},
    workspace: {
      workspaceFolders: [missing, healthy],
      getConfiguration: () => ({ get: (_key: string, fallback: string) => fallback }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
      registerTextDocumentContentProvider: () => ({ dispose() {} }),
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
