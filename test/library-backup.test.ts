import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, TestContext } from 'node:test';
import { Catalog, saveCategory } from '../src/catalog';
import { entry, fingerprint } from '../src/filesystem';
import { install, previewInstallation } from '../src/installations';
import { exportLibrary, restoreLibrary } from '../src/library-backup';
import { addManaged, createDraft, deleteFavorite } from '../src/managed';
import { readLibrarySkill } from '../src/manifest';

const markdown = '---\nname: imported\ndescription: Synthetic fixture\n---\nReview a sample form.\n';
const revision = 'a'.repeat(40);

async function temp(t: TestContext) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-library-backup-')));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function makeLibrary(t: TestContext) {
  const root = await temp(t);
  const catalog = new Catalog(path.join(root, 'original-profile'));
  const external = path.join(root, 'linked');
  const project = path.join(root, 'project');
  await fs.mkdir(external);
  await fs.mkdir(project);
  await fs.writeFile(path.join(external, 'SKILL.md'), markdown);
  await fs.writeFile(path.join(external, 'external-only.txt'), 'Never part of the backup.');
  await catalog.update(data => {
    saveCategory(data, { id: 'work', name: 'Work', parent: null });
    saveCategory(data, { id: 'intake', name: 'Intake', parent: 'work' });
    saveCategory(data, { id: 'empty', name: 'Empty Folder', parent: null });
    data.skills.push({
      id: 'linked', categories: ['work', 'intake'], title: 'Local Favorite',
      privateNote: 'Synthetic private note', manifestTitle: 'imported', description: 'Synthetic fixture',
      installationName: 'imported', origin: { kind: 'linked', directory: external },
    });
  });
  const draft = await createDraft(catalog, 'intake', 'Incomplete Draft');
  await fs.mkdir(path.join(draft.origin.directory, 'empty-resource-directory'));
  await fs.writeFile(path.join(draft.origin.directory, 'draft.txt'), 'Unfinished notes.');
  const imported = await addManaged(catalog, null, directory => ({
    origin: { kind: 'github', directory, repository: 'https://github.com/example/skills', folder: 'tools/imported', revision },
    title: 'Offline import', description: 'Synthetic fixture', installationName: 'imported',
  }), async directory => {
    await fs.mkdir(path.join(directory, 'resources'));
    await fs.writeFile(path.join(directory, 'resources', 'data.bin'), Buffer.from([0, 0xff, 0x80, 10]));
    await fs.writeFile(path.join(directory, 'SKILL.md'), markdown);
    await fs.writeFile(path.join(directory, 'synthetic-script.js'), 'throw new Error("Backup content must stay inert.");');
  });
  return { root, catalog, external, project, draft, imported };
}

test('library backup round trips all sources and metadata without adopting project copies', async t => {
  const { root, catalog, external, project, draft, imported } = await makeLibrary(t);
  const plan = await previewInstallation(catalog, project, '.agents/skills', imported.id);
  await install(catalog, project, '.agents/skills', imported.id, plan.destination, () => {});
  await fs.writeFile(path.join(plan.destination, 'project-only.txt'), 'Project edits');
  const projectHash = await fingerprint(plan.destination);
  const original = await catalog.read();
  const backup = await exportLibrary(catalog, root, 'backup');
  assert.deepEqual(await catalog.read(), original);
  assert.deepEqual(await fs.readdir(path.join(backup, 'content')), ['1', '2']);
  const manifest = await fs.readFile(path.join(backup, 'library.json'), 'utf8');
  assert.ok(!manifest.includes('installations'));
  assert.ok(!manifest.includes('original-profile'));
  assert.ok(!manifest.includes('project'));
  assert.equal(JSON.parse(manifest).skills[0].origin.reference, external);

  await fs.rename(external, path.join(root, 'moved-link'));
  const fresh = new Catalog(path.join(root, 'fresh-profile'));
  assert.equal(await restoreLibrary(fresh, backup), 3);
  const restored = await new Catalog(fresh.directory).read();
  assert.deepEqual(restored.categories, original.categories);
  assert.equal(restored.installations, undefined);
  const [linked, newDraft, newImport] = restored.skills;
  assert.deepEqual({ ...linked, id: original.skills[0].id, origin: original.skills[0].origin }, original.skills[0]);
  assert.deepEqual(linked.origin, { kind: 'linked', directory: null, previousDirectory: external });
  assert.equal((await readLibrarySkill(linked)).unavailable, true);
  await assert.rejects(previewInstallation(fresh, project, '.agents/skills', linked.id), /Relink Folder/);
  assert.equal(newDraft.origin.kind, 'created');
  assert.equal(newImport.origin.kind, 'github');
  for (const [restoredSkill, originalSkill] of [[newDraft, draft], [newImport, imported]] as const) {
    assert.notEqual(restoredSkill.id, originalSkill.id);
    assert.equal(restoredSkill.origin.directory, path.join(fresh.directory, 'content', restoredSkill.id));
    assert.deepEqual({ ...restoredSkill, id: originalSkill.id, origin: { ...restoredSkill.origin, directory: originalSkill.origin.directory } },
      originalSkill);
    assert.equal(await fingerprint(restoredSkill.origin.directory!), await fingerprint(originalSkill.origin.directory));
  }
  assert.match((await readLibrarySkill(newDraft)).problem!, /description/);
  assert.equal((await readLibrarySkill(newImport)).name, 'imported');
  assert.equal(await fingerprint(plan.destination), projectHash);
  await assert.rejects(restoreLibrary(fresh, backup), /fresh/);
  assert.deepEqual(await fresh.read(), restored);

  const exportedAgain = await exportLibrary(fresh, root, 'second-backup');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(exportedAgain, 'library.json'), 'utf8')), JSON.parse(manifest));
  await deleteFavorite(fresh, newDraft);
  assert.equal(await entry(newDraft.origin.directory), undefined);
  assert.equal(await fs.readFile(path.join(draft.origin.directory, 'draft.txt'), 'utf8'), 'Unfinished notes.');
});

test('restore validates folder relationships and ignores archived paths and installation records', async t => {
  const { root, catalog, project } = await makeLibrary(t);
  const backup = await exportLibrary(catalog, root, 'backup');
  const file = path.join(backup, 'library.json');
  const data = JSON.parse(await fs.readFile(file, 'utf8'));
  const fresh = new Catalog(path.join(root, 'fresh-profile'));
  for (const [mutate, message] of [
    [(value: typeof data) => { value.version = 2; }, /unsupported/],
    [(value: typeof data) => { value.categories[0].parent = value.categories[1].id; }, /cycle/],
    [(value: typeof data) => { value.categories[0].parent = 'absent'; }, /parent/],
    [(value: typeof data) => { value.categories[0].id = '../escape'; }, /identifier/],
    [(value: typeof data) => { value.categories[2].name = 'Wörk'; }, /unique/],
    [(value: typeof data) => { value.skills[0].categories.push('absent'); }, /memberships/],
    [(value: typeof data) => { value.skills[0].origin.kind = 'other'; }, /source/],
  ] as const) {
    const invalid = structuredClone(data);
    mutate(invalid);
    await fs.writeFile(file, JSON.stringify(invalid));
    await assert.rejects(restoreLibrary(fresh, backup), message);
    assert.equal(await entry(fresh.directory), undefined);
  }
  const destination = path.join(project, '.agents', 'skills', 'imported');
  data.installations = [{ root: project, destination, skillId: 'linked', identity: 'forged' }];
  data.skills[1].id = '../escape';
  data.skills[1].origin.directory = destination;
  data.skills[0].origin.reference = '\\\\untrusted.invalid\\share\\folder';
  await fs.writeFile(file, JSON.stringify(data));
  assert.equal(await restoreLibrary(fresh, backup), 3);
  const restored = await fresh.read();
  assert.equal(restored.installations, undefined);
  assert.equal(restored.skills[0].origin.directory, null);
  assert.equal((await readLibrarySkill(restored.skills[0])).unavailable, true);
  assert.ok(!(await fs.readdir(project)).length);
  assert.equal(await entry(path.join(root, 'escape')), undefined);
});

test('tampered or linked backup contents roll back every managed copy and can be retried', async t => {
  const { root, catalog, imported } = await makeLibrary(t);
  const backup = await exportLibrary(catalog, root, 'backup');
  const fresh = new Catalog(path.join(root, 'fresh-profile'));
  const content = path.join(backup, 'content', '2');
  const original = path.join(backup, 'saved-copy');
  await fs.rename(content, original);
  const junction = process.platform === 'win32' ? 'junction' : 'dir';
  await fs.symlink(imported.origin.directory, content, junction);
  await assert.rejects(restoreLibrary(fresh, backup), /link/);
  assert.deepEqual(await fresh.read(), { categories: [], skills: [] });
  assert.deepEqual(await fs.readdir(path.join(fresh.directory, 'content')), []);

  await fs.unlink(content);
  await fs.rename(original, content);
  await fs.appendFile(path.join(content, 'SKILL.md'), 'Changed after export.');
  await assert.rejects(restoreLibrary(fresh, backup), /does not match/);
  assert.equal(await entry(fresh.file), undefined);
  assert.deepEqual(await fs.readdir(path.join(fresh.directory, 'content')), []);
  await fs.writeFile(path.join(content, 'SKILL.md'), markdown);
  const results = await Promise.allSettled([restoreLibrary(fresh, backup), restoreLibrary(fresh, backup)]);
  assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  assert.equal((await fresh.read()).skills.length, 3);
  assert.equal((await fs.readdir(path.join(fresh.directory, 'content'))).length, 2);
});

test('export refuses overlapping destinations, existing files, and links escaping managed storage', async t => {
  const { root, catalog, external, draft, project } = await makeLibrary(t);
  const discovery = path.join(project, '.claude', 'skills');
  const custom = path.join(project, 'custom-target');
  await fs.mkdir(discovery, { recursive: true });
  await fs.mkdir(custom);
  for (const [parent, excluded] of [[catalog.directory, []], [external, []], [discovery, []], [custom, [custom]]] as const) {
    await assert.rejects(exportLibrary(catalog, parent, 'backup', [...excluded]), /separate/);
    assert.equal(await entry(path.join(parent, 'backup')), undefined);
  }
  const occupied = path.join(root, 'occupied');
  await fs.writeFile(occupied, 'Keep this');
  await assert.rejects(exportLibrary(catalog, root, 'occupied'), /already exists/);
  assert.equal(await fs.readFile(occupied, 'utf8'), 'Keep this');
  await fs.symlink(external, path.join(draft.origin.directory, 'linked-resource'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(exportLibrary(catalog, root, 'backup'), /link/);
  assert.equal(await entry(path.join(root, 'backup')), undefined);
  assert.ok(!(await fs.readdir(root)).some(name => name.startsWith('.pluginskills-')));
});

test('restore cancellation at the catalog commit keeps the profile empty', async t => {
  const { root, catalog } = await makeLibrary(t);
  const backup = await exportLibrary(catalog, root, 'backup');
  const fresh = new Catalog(path.join(root, 'fresh-profile'));
  const controller = new AbortController();
  const write = fs.writeFile;
  t.mock.method(require('node:fs/promises'), 'writeFile', async (...args: Parameters<typeof write>) => {
    await write(...args);
    if (typeof args[0] === 'string' && path.dirname(args[0]) === fresh.directory) controller.abort();
  });
  await assert.rejects(restoreLibrary(fresh, backup, controller.signal), { name: 'AbortError' });
  assert.deepEqual(await fresh.read(), { categories: [], skills: [] });
  assert.deepEqual(await fs.readdir(path.join(fresh.directory, 'content')), []);
});
