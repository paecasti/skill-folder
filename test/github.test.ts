import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { Catalog, saveCategory } from '../src/catalog';
import { ExistingGitHubImport, findGitHubImport, GitHub, parseGitHubUrl } from '../src/github';
import { defaultSkillsPath, destinationFor, install } from '../src/installations';

const revision = '1'.repeat(40);
const tree = '2'.repeat(40);
const nested = '3'.repeat(40);
const manifest = '---\nname: review\ndescription: Review forms\n---\nRead the form.\n';

function blob(file: string, text: string) {
  const bytes = Buffer.from(text);
  const sha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  return { path: file, mode: '100644', type: 'blob' as const, sha, size: bytes.length };
}

test('GitHub import selects a skill, verifies revision files and installs without network', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-github-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'project');
  await fs.mkdir(root);
  const catalog = new Catalog(path.join(base, 'private'));
  const entries = [blob('web/SKILL.md', manifest), blob('web/assets/resource.txt', 'resource'), blob('other/SKILL.md', manifest)];
  const files = new Map([['web/SKILL.md', manifest], ['web/assets/resource.txt', 'resource'], ['other/SKILL.md', manifest]]);
  let online = true;
  let corrupt = false;
  const github = new GitHub(async input => {
    if (!online) throw new Error('offline');
    const url = new URL(String(input));
    if (url.host === 'raw.githubusercontent.com') {
      const name = url.pathname.split('/').slice(4).join('/');
      assert.equal(url.pathname.split('/')[3], revision);
      const file = files.get(name);
      return new Response(corrupt && name.endsWith('.txt') ? 'corrupt' : file, { status: file ? 200 : 404 });
    }
    if (url.pathname.endsWith('/repo')) return Response.json({ default_branch: 'main', private: false });
    if (url.pathname.endsWith('/commits/main') || url.pathname.endsWith('/commits/feature%2Ftest')) {
      return Response.json({ sha: revision, commit: { tree: { sha: tree } } });
    }
    if (url.pathname.endsWith(`/git/trees/${tree}`)) {
      return Response.json({ tree: url.search ? entries : [{ path: 'web', type: 'tree', sha: nested }], truncated: false });
    }
    if (url.pathname.endsWith(`/git/trees/${nested}`)) {
      return Response.json({ tree: entries.slice(0, 2).map(item => ({ ...item, path: item.path.slice(4) })), truncated: false });
    }
    return new Response(null, { status: 404 });
  });
  const url = 'https://github.com/example/repo';
  const source = await github.scan(url);
  assert.deepEqual(source.folders, ['other', 'web']);
  assert.deepEqual((await github.scan(`${url}/tree/feature/test/web`)).folders, ['web']);
  const metadata = await github.preview(source, 'web');
  corrupt = true;
  await assert.rejects(github.save(catalog, null, source, 'web', metadata), /does not match/);
  assert.deepEqual((await catalog.read()).skills, []);
  assert.deepEqual(await fs.readdir(path.join(catalog.directory, 'content')), []);
  corrupt = false;
  const favorite = await github.save(catalog, null, source, 'web', metadata);
  assert.deepEqual(favorite.origin, { kind: 'github', directory: favorite.origin.directory, repository: url, folder: 'web', revision });
  assert.equal(findGitHubImport(await catalog.read(), source, 'other'), undefined);
  online = false;
  const destination = destinationFor(root, defaultSkillsPath, 'review');
  await install(new Catalog(catalog.directory), root, defaultSkillsPath, favorite.id, destination, () => {});
  assert.equal(await fs.readFile(path.join(destination, 'assets', 'resource.txt'), 'utf8'), 'resource');
});

test('canceling a GitHub import waiting for the catalog lock leaves no entry or files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-cancel-import-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const catalog = new Catalog(root);
  const importingCatalog = new Catalog(root);
  const github = new GitHub(async () => new Response(manifest));
  const source = { owner: 'example', repo: 'repo', revision, folders: [''], entries: [blob('SKILL.md', manifest)] };
  const controller = new AbortController();

  let locked!: () => void;
  let unlock!: () => void;
  const lockAcquired = new Promise<void>(resolve => { locked = resolve; });
  const releaseLock = new Promise<void>(resolve => { unlock = resolve; });
  const blockingUpdate = catalog.update(async () => {
    locked();
    await releaseLock;
  });
  await Promise.race([lockAcquired, blockingUpdate]);

  let queued!: () => void;
  const updateStarted = new Promise<void>(resolve => { queued = resolve; });
  const update = importingCatalog.update.bind(importingCatalog);
  t.mock.method(importingCatalog, 'update', (...args: Parameters<Catalog['update']>) => {
    const pending = update(...args);
    queued();
    return pending;
  });

  const importing = github.save(importingCatalog, null, source, '', { name: 'review', description: 'Review forms' }, controller.signal);
  try {
    await Promise.race([updateStarted, importing]);
    controller.abort();
  } finally {
    unlock();
    await blockingUpdate;
  }
  await assert.rejects(importing, { name: 'AbortError' });
  assert.deepEqual((await catalog.read()).skills, []);
  assert.deepEqual(await fs.readdir(path.join(root, 'content')), []);
});

test('Add Skill reuses the same GitHub revision and keeps local edits across categories', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-repeat-import-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const catalog = new Catalog(root);
  await catalog.update(data => {
    saveCategory(data, { id: 'first', name: 'First', parent: null });
    saveCategory(data, { id: 'second', name: 'Second', parent: null });
  });
  const nextRevision = '4'.repeat(40);
  let currentRevision = revision;
  let fileRequests = 0;
  const resource = 'Original resource';
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    if (url.host === 'raw.githubusercontent.com') {
      fileRequests++;
      return new Response(url.pathname.endsWith('/SKILL.md') ? manifest : resource);
    }
    if (url.pathname.endsWith('/commits/main') || url.pathname.endsWith('/commits/v1')) {
      return Response.json({ sha: url.pathname.endsWith('/v1') ? revision : currentRevision, commit: { tree: { sha: tree } } });
    }
    if (url.pathname.endsWith(`/git/trees/${tree}`)) {
      return Response.json({ tree: [blob('SKILL.md', manifest), blob('resource.txt', resource)], truncated: false });
    }
    return Response.json({ default_branch: 'main', private: false });
  });

  type Run = (node?: unknown) => Promise<void>;
  type Choice = { label: string };
  const commands = new Map<string, Run>();
  const opened: string[] = [];
  const errors: string[] = [];
  let action: string | undefined;
  let input = 'https://github.com/Example/Repo';
  let offered: string[] = [];
  let categoryChoice: string | undefined;
  const vscode = {
    EventEmitter: class { event() {} fire() {} },
    ProgressLocation: { Notification: 15 },
    Uri: { file: (file: string) => file },
    commands: {
      registerCommand(id: string, run: Run) { commands.set(id, run); },
      executeCommand: (id: string, node?: unknown) => commands.get(id)!(node),
    },
    window: {
      showInputBox: async () => input,
      showQuickPick: async (choices: Choice[], options: { placeHolder: string }) =>
        choices.find(item => item.label === (options.placeHolder === 'Add Skill' ? 'Import from GitHub' : categoryChoice)),
      showInformationMessage: async (_message: string, _options: unknown, ...actions: string[]) => {
        offered = actions;
        return actions.find(item => item === action);
      },
      withProgress: async (_options: unknown, run: (progress: unknown, token: unknown) => Promise<unknown>) =>
        run({}, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) }),
      showTextDocument: async (file: string) => { opened.push(file); },
      showErrorMessage: async (message: string) => { errors.push(message); },
    },
  };
  const loader = require('node:module');
  const originalLoad = loader._load;
  const mockLoad = t.mock.method(loader, '_load', function (this: unknown, id: string, ...args: unknown[]) {
    return id === 'vscode' ? vscode : originalLoad.call(this, id, ...args);
  });
  const modules = [require.resolve('../src/library'), require.resolve('../src/project')];
  const originals = modules.map(id => require.cache[id]);
  for (const id of modules) delete require.cache[id];
  const { LibraryView, registerLibrary } = require('../src/library');
  modules.forEach((id, index) => {
    if (originals[index]) require.cache[id] = originals[index];
    else delete require.cache[id];
  });
  mockLoad.mock.restore();
  const library = new LibraryView(catalog, {
    active: () => undefined, snapshot: () => undefined, status: () => ({ state: 'available' }),
  });
  registerLibrary({ subscriptions: [] }, catalog, library, {}, () => library.refresh());
  const [first, second] = await library.getChildren();
  const addSkill = commands.get('pluginSkills.addSkill')!;
  action = 'Import';
  categoryChoice = 'First';
  await addSkill();
  categoryChoice = undefined;
  const [favorite] = (await catalog.read()).skills;
  assert.ok(favorite);
  assert.equal(favorite.origin.kind, 'github');
  assert.deepEqual(favorite.categories, ['first']);
  assert.equal(fileRequests, 3);
  const editedManifest = path.join(favorite.origin.directory, 'SKILL.md');
  const editedResource = path.join(favorite.origin.directory, 'resource.txt');
  await fs.writeFile(editedManifest, `${manifest}Local edit.\n`);
  await fs.writeFile(editedResource, 'Local resource');
  // Catalogs written by earlier versions preserved the URL's original casing.
  await catalog.update(data => {
    const origin = data.skills[0].origin;
    if (origin.kind === 'github') origin.repository = 'https://github.com/Example/Repo';
  });
  const before = await fs.readFile(catalog.file, 'utf8');

  input = 'https://github.com/example/repo.git/tree/v1';
  action = undefined;
  await addSkill(second);
  assert.deepEqual(offered, ['Open Existing', 'Add to This Folder']);
  assert.equal(await fs.readFile(catalog.file, 'utf8'), before);
  assert.deepEqual(opened, []);

  action = 'Open Existing';
  await addSkill(second);
  assert.deepEqual(opened, [editedManifest]);
  assert.equal(await fs.readFile(catalog.file, 'utf8'), before);

  action = 'Also Add to…';
  await addSkill();
  assert.deepEqual(offered, ['Open Existing', 'Also Add to…']);
  assert.equal(await fs.readFile(catalog.file, 'utf8'), before);

  action = 'Add to This Folder';
  await addSkill(second);
  await addSkill(second);
  assert.deepEqual(offered, ['Open Existing']);
  assert.deepEqual((await catalog.read()).skills.map(skill => [skill.id, skill.categories]),
    [[favorite.id, ['first', 'second']]]);
  assert.equal((await library.getChildren(first))[0].skill.id, favorite.id);
  assert.equal((await library.getChildren(second))[0].skill.id, favorite.id);
  assert.deepEqual(await fs.readdir(path.join(root, 'content')), [favorite.id]);
  assert.equal(await fs.readFile(editedManifest, 'utf8'), `${manifest}Local edit.\n`);
  assert.equal(await fs.readFile(editedResource, 'utf8'), 'Local resource');
  assert.equal(fileRequests, 3);

  input = 'https://github.com/example/repo';
  currentRevision = nextRevision;
  action = 'Import';
  await addSkill(second);
  const [original, newer] = (await catalog.read()).skills;
  assert.equal(original.id, favorite.id);
  assert.notEqual(newer.id, favorite.id);
  assert.deepEqual(newer.categories, ['second']);
  assert.equal(newer.origin.kind, 'github');
  assert.equal(newer.origin.revision, nextRevision);
  assert.equal(await fs.readFile(path.join(newer.origin.directory, 'resource.txt'), 'utf8'), resource);
  assert.equal(await fs.readFile(editedResource, 'utf8'), 'Local resource');
  assert.deepEqual(errors, []);
});

test('simultaneous saves of one GitHub revision commit only one managed copy', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-concurrent-import-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const first = new Catalog(root);
  const second = new Catalog(root);
  const source = { owner: 'example', repo: 'repo', revision, folders: [''], entries: [blob('SKILL.md', manifest)] };
  const metadata = { name: 'review', description: 'Review forms' };
  let requests = 0;
  let resolve!: () => void;
  const bothDownloading = new Promise<void>(ready => { resolve = ready; });
  const github = new GitHub(async () => {
    if (++requests === 2) resolve();
    await bothDownloading;
    return new Response(manifest);
  });
  const results = await Promise.allSettled([
    github.save(first, null, source, '', metadata), github.save(second, null, source, '', metadata),
  ]);
  const [favorite] = (await first.read()).skills;
  assert.deepEqual(results.filter(result => result.status === 'fulfilled').map(result => result.value), [favorite]);
  const [conflict] = results.filter(result => result.status === 'rejected');
  assert.ok(conflict.reason instanceof ExistingGitHubImport);
  assert.deepEqual(await fs.readdir(path.join(root, 'content')), [favorite.id]);
});

test('GitHub locators accept only GitHub repository and folder URLs', () => {
  assert.deepEqual(parseGitHubUrl('https://github.com/example/repo.git'), { owner: 'example', repo: 'repo', tree: [] });
  assert.throws(() => parseGitHubUrl('https://github.com.evil.test/example/repo'), /public/);
  assert.throws(() => parseGitHubUrl('https://github.com/example/repo/blob/main/SKILL.md'), /public/);
});
