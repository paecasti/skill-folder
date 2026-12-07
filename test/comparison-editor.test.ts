import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { Catalog, Installation } from '../src/catalog';
import { entry, identityOf } from '../src/filesystem';

class EditorUri {
  constructor(readonly scheme: string, readonly authority: string, readonly path: string) {}

  with({ authority }: { authority: string }) {
    return new EditorUri(this.scheme, authority, this.path);
  }

  toString() {
    return `${this.scheme}://${this.authority}${this.path}`;
  }
}

test('the diff provider can serve both snapshots again from editor history', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-compare-editor-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'project');
  const destination = path.join(root, '.agents', 'skills', 'example');
  const source = path.join(base, 'library');
  await Promise.all([fs.mkdir(destination, { recursive: true }), fs.mkdir(source)]);
  await fs.writeFile(path.join(source, 'note.txt'), 'Library text\n');
  await fs.writeFile(path.join(destination, 'note.txt'), 'Installed text\n');
  const record = { root, destination, skillId: 'example', title: 'Example', identity: identityOf(await entry(destination))!, fingerprint: '' };
  const catalog = new Catalog(path.join(base, 'catalog'));
  await catalog.update(data => {
    data.skills = [{ id: 'example', origin: { kind: 'linked', directory: source }, categories: [] }];
    data.installations = [record];
  });

  let provider!: {
    readFile(uri: EditorUri): Uint8Array;
    writeFile(uri: EditorUri): void;
    stat(uri: EditorUri): { type: number; size: number };
  };
  const opened: EditorUri[][] = [];
  const expected = ['Library text\n', 'Installed text\n'];
  const read = (uri: EditorUri) => new TextDecoder().decode(provider.readFile(uri));
  const vscode = {
    EventEmitter: class { event() {} dispose() {} },
    FileType: { File: 1 },
    FileSystemError: { NoPermissions: () => new Error('Read only') },
    workspace: {
      onDidChangeConfiguration: () => ({ dispose() {} }),
      registerFileSystemProvider: (scheme: string, filesystem: typeof provider, options: { isReadonly: boolean }) => {
        assert.equal(scheme, 'pluginskills-comparison');
        assert.equal(options.isReadonly, true);
        provider = filesystem;
        return { dispose() {} };
      },
    },
    Uri: { from: ({ scheme, authority, path }: EditorUri) => new EditorUri(scheme, authority, path) },
    QuickPickItemKind: { Separator: -1 },
    window: {
      createQuickPick: () => ({
        items: [] as { diffPath?: string }[],
        get selectedItems() { return this.items.filter(item => item.diffPath === 'note.txt'); },
        onDidAccept(accept: () => void) { this.show = accept; },
        onDidHide(hide: () => void) { this.hide = hide; },
        show() {}, hide() {}, dispose() {},
      }),
    },
    commands: {
      async executeCommand(id: string, library: EditorUri, installed: EditorUri) {
        assert.equal(id, 'vscode.diff');
        const documents = [library, installed];
        assert.deepEqual(documents.map(read), expected);
        opened.push(documents);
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
  const { registerProject } = require(modulePath);
  if (originalModule) require.cache[modulePath] = originalModule;
  else delete require.cache[modulePath];
  mockLoad.mock.restore();

  const commands = new Map<string, (node: { record: Installation }) => Promise<void>>();
  const project = { active: () => ({ uri: { fsPath: root } }) };
  registerProject({ subscriptions: [] }, catalog, project, {}, commands.set.bind(commands), () => {}, () => {});
  await commands.get('compareInstallation')!({ record });
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0].map(read), expected);
  for (const uri of opened[0]) {
    assert.equal(provider.stat(uri).size, provider.readFile(uri).length);
    assert.throws(() => provider.writeFile(uri), /Read only/);
  }
  await commands.get('compareInstallation')!({ record });
  assert.deepEqual(opened[1].map(String), opened[0].map(String));
});
