import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { readdirSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, TestContext } from 'node:test';
import { Catalog, Installation } from '../src/catalog';
import { openSkillChat } from '../src/chat';
import { compareInstallation, readComparisonDiff } from '../src/comparison';
import { entry, fingerprint, identityOf, publishDirectory } from '../src/filesystem';
import { destinationFor, inspect, install, previewInstallation, reconcile, saveInstallationAsFavorite, withdraw } from '../src/installations';
import { createDraft, deleteFavorite } from '../src/managed';
import { readSkill } from '../src/manifest';

const manifest = '---\nname: review\ndescription: Review forms.\n---\nRead the form.\n';
const defaultPath = '.agents/skills';
const check = () => {};

function editorChat(version = '1.149.0') {
  const calls: unknown[][] = [];
  const editor = {
    version,
    workspace: { getConfiguration: () => ({ get: () => false }) },
    commands: {
      getCommands: async () => ['workbench.action.chat.open', 'workbench.action.chat.newChat'],
      executeCommand: async (...args: unknown[]) => { calls.push(args); },
    },
  };
  return { editor, calls };
}

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-install-'));
  const base = await fs.realpath(directory);
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, 'source');
  const root = path.join(base, 'A');
  const second = path.join(base, 'B');
  await Promise.all([fs.mkdir(source), fs.mkdir(root), fs.mkdir(second)]);
  await fs.writeFile(path.join(source, 'SKILL.md'), manifest);
  await fs.writeFile(path.join(source, 'resource.txt'), 'resource');
  const catalog = new Catalog(path.join(base, 'private'));
  const skill = { id: 'skill', origin: { kind: 'linked' as const, directory: source }, categories: ['web', 'access'] };
  await catalog.update(data => { data.skills.push(skill); });
  const destination = destinationFor(root, defaultPath, 'review');
  return { base, source, root, second, catalog, skill, destination };
}

test('saving an installation cleans up on cancellation and rejects links and replaced copies', async t => {
  const { base, source, root, catalog, skill, destination } = await fixture(t);
  await install(catalog, root, defaultPath, skill.id, destination, check);
  const before = await catalog.read();
  const [record] = before.installations!;
  const content = path.join(catalog.directory, 'content');
  const cancel = new AbortController();
  const update = catalog.update;
  const intercepted = t.mock.method(catalog, 'update', (...args: Parameters<Catalog['update']>) => {
    cancel.abort(new Error('Cancelled before commit'));
    return update.apply(catalog, args);
  });
  await assert.rejects(saveInstallationAsFavorite(catalog, record, null, cancel.signal), /Cancelled before commit/);
  intercepted.mock.restore();
  assert.deepEqual(await fs.readdir(content), []);

  const link = path.join(destination, 'z-linked-resource');
  await fs.symlink(source, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(saveInstallationAsFavorite(catalog, record, null), /link or an unsupported file/);
  assert.deepEqual(await fs.readdir(content), []);
  await fs.unlink(link);
  await fs.rename(destination, path.join(base, 'original-installation'));
  await fs.cp(source, destination, { recursive: true });
  await assert.rejects(saveInstallationAsFavorite(catalog, record, null), /Could not verify the selected installation/);
  assert.deepEqual(await fs.readdir(content), []);
  assert.deepEqual(await catalog.read(), before);
  assert.equal(await fingerprint(destination), record.fingerprint);
});

test('an installation whose original favorite is gone can be saved as a draft at Library Root', async t => {
  const { root, catalog, skill, destination } = await fixture(t);
  await install(catalog, root, defaultPath, skill.id, destination, check);
  const [record] = (await catalog.read()).installations!;
  await deleteFavorite(catalog, skill);
  await fs.writeFile(path.join(destination, 'SKILL.md'), 'An unfinished local edit.');
  const saved = await saveInstallationAsFavorite(catalog, record, null);
  assert.deepEqual(saved.categories, []);
  assert.equal(saved.installationName, undefined);
  assert.equal(await fingerprint(saved.origin.directory), await fingerprint(destination));
  assert.match((await readSkill(saved.origin.directory)).problem!, /missing its YAML front matter/);
  assert.deepEqual((await catalog.read()).installations, [record]);
});

async function interruptWithdrawal(catalog: Catalog, record: Installation) {
  const directory = await fs.mkdtemp(path.join(record.root, '.pluginskills-'));
  const identity = identityOf(await entry(directory))!;
  await catalog.update(data => {
    data.installations!.find(item => item.destination === record.destination)!.retiring = { directory, identity };
  });
  const held = path.join(directory, 'skill');
  await publishDirectory(record.destination, held);
  return { directory, held };
}

test('projects get separate, verified copies and directory substitutions are conflicts', async t => {
  const { base, root, source, second, catalog, skill, destination } = await fixture(t);
  await install(catalog, root, defaultPath, skill.id, destination, check);
  const other = destinationFor(second, '.claude/skills', 'review');
  await install(catalog, second, '.claude/skills', skill.id, other, check);
  const [first, secondRecord] = (await catalog.read()).installations!;
  assert.equal(await inspect(first, skill), 'installed');
  assert.equal(await fs.readFile(path.join(destination, 'resource.txt'), 'utf8'), 'resource');
  await fs.writeFile(path.join(source, 'resource.txt'), 'updated original');
  assert.equal(await inspect(first, skill), 'updated');
  await fs.writeFile(path.join(destination, 'resource.txt'), 'project change');
  assert.equal(await inspect(first, skill), 'modified');
  const moved = path.join(base, 'moved');
  await fs.rename(destination, moved);
  await fs.cp(moved, destination, { recursive: true });
  assert.equal(await fingerprint(moved), await fingerprint(destination));
  assert.equal(await inspect(first, skill), 'conflict');
  const { editor, calls } = editorChat();
  await assert.rejects(openSkillChat(catalog, first, editor), /Could not verify the selected installation/);
  assert.deepEqual(calls, []);
  assert.equal(await inspect(secondRecord, skill), 'updated');
  await fs.rm(destination, { recursive: true });
  assert.equal(await inspect(first, skill), 'available');
});

test('comparison lists relative changes from the library and reads text and binary safely', async t => {
  const { root, source, catalog, skill, destination } = await fixture(t);
  await fs.mkdir(path.join(source, 'notes'));
  await fs.writeFile(path.join(source, 'notes', 'café.txt'), 'library café\n');
  await fs.writeFile(path.join(source, 'image.bin'), Buffer.from([0x00, 0x41]));
  await fs.writeFile(path.join(source, 'unchanged.bin'), Buffer.from([0x00, 0x4f]));
  await fs.writeFile(path.join(source, 'utf16.txt'), Buffer.from('\ufefflibrary\n', 'utf16le'));
  await install(catalog, root, defaultPath, skill.id, destination, check);
  const [record] = (await catalog.read()).installations!;

  assert.deepEqual(await compareInstallation(catalog, record), { record, source, added: [], removed: [], modified: [] });
  await fs.writeFile(path.join(destination, 'notes', 'added.txt'), 'installation only');
  await fs.writeFile(path.join(source, 'notes', 'library-only.txt'), 'library only');
  await fs.rm(path.join(destination, 'resource.txt'));
  await fs.writeFile(path.join(destination, 'notes', 'café.txt'), 'edited café\n');
  await fs.writeFile(path.join(destination, 'image.bin'), Buffer.from([0x00, 0x42]));
  await fs.writeFile(path.join(destination, 'utf16.txt'), Buffer.from('\ufeffinstalled\n', 'utf16le'));

  const before = await Promise.all([fingerprint(source), fingerprint(destination), fs.readFile(catalog.file, 'utf8')]);
  assert.deepEqual(await compareInstallation(catalog, record), {
    record, source,
    added: ['notes/added.txt'],
    removed: ['notes/library-only.txt', 'resource.txt'],
    modified: ['image.bin', 'notes/café.txt', 'utf16.txt'],
  });
  assert.deepEqual(await readComparisonDiff(catalog, { record, source }, 'notes/café.txt'), {
    library: 'library café\n', installed: 'edited café\n',
  });
  assert.deepEqual(await readComparisonDiff(catalog, { record, source }, 'utf16.txt'), {
    library: 'library\n', installed: 'installed\n',
  });
  assert.deepEqual(await readComparisonDiff(catalog, { record, source }, 'image.bin'), {
    library: undefined, installed: undefined,
  });
  assert.deepEqual(await Promise.all([fingerprint(source), fingerprint(destination), fs.readFile(catalog.file, 'utf8')]), before);
});

test('comparison preserves an edited installation when the library source is unavailable', async t => {
  const { base, root, source, catalog, skill, destination } = await fixture(t);
  await install(catalog, root, defaultPath, skill.id, destination, check);
  const [record] = (await catalog.read()).installations!;
  await fs.writeFile(path.join(destination, 'resource.txt'), 'local edits');
  const before = await fingerprint(destination);

  await fs.rename(source, path.join(base, 'offline'));
  const catalogBefore = await fs.readFile(catalog.file, 'utf8');
  assert.deepEqual(await compareInstallation(catalog, record), { unavailable: true, source });
  assert.deepEqual(await readComparisonDiff(catalog, { record, source }, 'resource.txt'), { unavailable: true, source });
  assert.equal(await fs.readFile(catalog.file, 'utf8'), catalogBefore);

  await catalog.update(data => { data.skills = []; });
  assert.deepEqual(await compareInstallation(catalog, record), { unavailable: true });
  assert.equal(await fingerprint(destination), before);
});

test('a comparison rejects a replaced installation and links inserted after listing', async t => {
  const { base, root, source, catalog, skill, destination } = await fixture(t);
  await fs.mkdir(path.join(source, 'notes'));
  await fs.writeFile(path.join(source, 'notes', 'file.txt'), 'library');
  await install(catalog, root, defaultPath, skill.id, destination, check);
  const [record] = (await catalog.read()).installations!;
  await fs.writeFile(path.join(destination, 'notes', 'file.txt'), 'installed');
  const compared = await compareInstallation(catalog, record);
  assert.ok(!('unavailable' in compared));
  assert.deepEqual(compared.modified, ['notes/file.txt']);

  const moved = path.join(base, 'moved');
  await fs.rename(path.join(destination, 'notes'), moved);
  await fs.symlink(moved, path.join(destination, 'notes'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(readComparisonDiff(catalog, compared, 'notes/file.txt'), /contains a link/);
  await fs.unlink(path.join(destination, 'notes'));

  await fs.rename(destination, path.join(base, 'original'));
  await fs.mkdir(destination);
  await assert.rejects(compareInstallation(catalog, record), /Could not verify the selected installation/);
});

test('a renamed source installs under its current manifest name and keeps the older copy', async t => {
  const { root, second, source, destination, catalog, skill } = await fixture(t);
  await install(catalog, root, defaultPath, skill.id, destination, check);
  await fs.writeFile(path.join(destination, 'resource.txt'), 'existing project edit');
  const oldRecord = (await catalog.read()).installations![0];
  const renamed = 'renamed-review';
  const updatedManifest = manifest.replace('name: review', `name: ${renamed}`);
  await fs.writeFile(path.join(source, 'SKILL.md'), updatedManifest);

  const oldDestination = destinationFor(second, defaultPath, 'review');
  await assert.rejects(install(catalog, second, defaultPath, skill.id, oldDestination, check), /destination changed/);
  const newDestination = destinationFor(second, defaultPath, renamed);
  await fs.mkdir(newDestination, { recursive: true });
  await fs.writeFile(path.join(newDestination, 'keep.txt'), 'unrelated');
  await assert.rejects(install(catalog, second, defaultPath, skill.id, newDestination, check), /occupied/);
  assert.equal(await fs.readFile(path.join(newDestination, 'keep.txt'), 'utf8'), 'unrelated');
  await fs.rename(newDestination, path.join(second, 'moved-occupant'));
  await install(catalog, second, defaultPath, skill.id, newDestination, check);

  const [preserved, installed] = (await catalog.read()).installations!;
  assert.deepEqual(preserved, oldRecord);
  assert.equal(await fs.readFile(path.join(destination, 'resource.txt'), 'utf8'), 'existing project edit');
  assert.equal(await entry(oldDestination), undefined);
  assert.equal(path.basename(installed.destination), (await readSkill(installed.destination)).name);
  assert.equal(await fs.readFile(path.join(installed.destination, 'SKILL.md'), 'utf8'), updatedManifest);
});

test('opening a skill starts a new VS Code chat with an unsent invocation of the installed copy', async t => {
  const { root, source, destination, catalog, skill } = await fixture(t);
  await install(catalog, root, defaultPath, skill.id, destination, check);
  const [record] = (await catalog.read()).installations!;
  await fs.writeFile(path.join(source, 'SKILL.md'), manifest.replace('name: review', 'name: updated-source'));
  await fs.writeFile(path.join(destination, 'resource.txt'), 'edited in project');
  const { editor, calls } = editorChat();
  assert.equal(await openSkillChat(catalog, record, editor), true);
  assert.deepEqual(calls, [
    ['workbench.action.chat.open'],
    ['workbench.action.chat.newChat', { agentMode: true, inputValue: '/review ', isPartialQuery: true }],
  ]);
  const older = editorChat('1.108.0');
  assert.equal(await openSkillChat(catalog, record, older.editor), false);
  assert.deepEqual(older.calls, []);
  await fs.writeFile(path.join(destination, 'SKILL.md'), manifest.replace('name: review', 'name: edited-copy'));
  await assert.rejects(openSkillChat(catalog, record, editor), /folder must match the name/);
  await fs.writeFile(path.join(destination, 'SKILL.md'), 'Incomplete skill');
  await assert.rejects(openSkillChat(catalog, record, editor), /missing its YAML front matter/);
  assert.equal(calls.length, 2);
});

test('cancellation, write errors and competing installs leave only one complete copy', async t => {
  const { root, catalog, skill, destination } = await fixture(t);
  let checkpoints = 0;
  await assert.rejects(install(catalog, root, defaultPath, skill.id, destination, () => {
    if (++checkpoints === 4) throw new Error('cancelled');
  }), /cancelled/);
  assert.equal(await entry(destination), undefined);
  assert.deepEqual(await fs.readdir(root), []);
  checkpoints = 0;
  await assert.rejects(install(catalog, root, defaultPath, skill.id, destination, () => {
    if (++checkpoints === 2) {
      const [staging] = readdirSync(root);
      writeFileSync(path.join(root, staging, 'resource.txt'), 'file that blocks copying');
    }
  }), { code: 'EEXIST' });
  assert.equal(await entry(destination), undefined);
  assert.deepEqual(await fs.readdir(root), []);
  const results = await Promise.allSettled([
    install(catalog, root, defaultPath, skill.id, destination, check),
    install(new Catalog(catalog.directory), root, defaultPath, skill.id, destination, check),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const records = (await catalog.read()).installations!;
  assert.equal(records.length, 1);
  assert.equal(await fingerprint(destination), records[0].fingerprint);
});

test('installation refuses changes to the approved paths or sizes and allows a fresh preview', async t => {
  const { root, source, catalog, destination, skill } = await fixture(t);
  const preview = await previewInstallation(catalog, root, defaultPath, skill.id);
  const original = path.join(source, 'resource.txt');
  const renamed = path.join(source, 'renamed.txt');
  const installPreview = (approved: typeof preview) => install(catalog, root, defaultPath, skill.id, destination, check, approved);

  await fs.rename(original, renamed);
  await assert.rejects(installPreview(preview), /files changed after preview/);
  await fs.rename(renamed, original);
  await fs.writeFile(original, 'a larger resource');
  await assert.rejects(installPreview(preview), /files changed after preview/);
  assert.deepEqual(await fs.readdir(root), []);
  assert.deepEqual((await catalog.read()).installations ?? [], []);

  await installPreview(await previewInstallation(catalog, root, defaultPath, skill.id));
  assert.equal(await fs.readFile(path.join(destination, 'resource.txt'), 'utf8'), 'a larger resource');
});

test('destination publishing preserves occupied directories and blocks unsafe paths', async t => {
  const { root, source, catalog, destination, skill } = await fixture(t);
  await assert.rejects(install(catalog, root, '../skills', skill.id, destination, check), /relative path/);
  const preview = await previewInstallation(catalog, root, defaultPath, skill.id);
  await fs.mkdir(destination, { recursive: true });
  const identity = identityOf(await entry(destination));
  await assert.rejects(publishDirectory(source, destination), /occupied/);
  assert.equal(identityOf(await entry(destination)), identity);
  await assert.rejects(install(catalog, root, defaultPath, skill.id, destination, check, preview), /occupied/);
});

test('installing a linked folder that contains the private library catalog is blocked', async t => {
  const { root, source, skill, destination } = await fixture(t);
  const catalog = new Catalog(path.join(source, 'private'));
  await catalog.update(data => { data.skills.push({ ...skill, privateNote: 'Private example' }); });
  const saved = await fs.readFile(catalog.file);

  await assert.rejects(previewInstallation(catalog, root, defaultPath, skill.id), /contains the private library catalog/);
  await assert.rejects(install(catalog, root, defaultPath, skill.id, destination, check), /contains the private library catalog/);
  assert.deepEqual(await fs.readdir(root), []);
  assert.deepEqual(await fs.readFile(catalog.file), saved);
});

test('a linked destination ancestor and linked origin resources cannot escape the allowed trees', async t => {
  const { root, source, base, catalog, skill, destination } = await fixture(t);
  const outside = path.join(base, 'outside');
  await fs.mkdir(outside);
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  const agent = path.join(root, '.agents');
  const preview = await previewInstallation(catalog, root, defaultPath, skill.id);
  await fs.symlink(outside, agent, type);
  await assert.rejects(install(catalog, root, defaultPath, skill.id, destination, check, preview), /link/);
  assert.deepEqual(await fs.readdir(outside), []);
  await fs.unlink(agent);
  await fs.symlink(outside, path.join(source, 'linked'), type);
  await assert.rejects(previewInstallation(catalog, root, defaultPath, skill.id), /link/);
  await assert.rejects(install(catalog, root, defaultPath, skill.id, destination, check, preview), /link/);
  assert.equal(await entry(destination), undefined);
});

test('reconciliation adopts a published directory after a journaled interruption', async t => {
  const { root, catalog, skill, destination } = await fixture(t);
  const staging = await fs.mkdtemp(path.join(root, '.pluginskills-'));
  await fs.writeFile(path.join(staging, 'SKILL.md'), manifest);
  const identity = identityOf(await entry(staging))!;
  const hash = await fingerprint(staging);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await catalog.update(data => {
    data.installations = [{ root, destination, skillId: skill.id, title: 'Revisar', identity,
      fingerprint: hash, staging: { directory: staging, identity } }];
  });
  await publishDirectory(staging, destination);
  await reconcile(catalog, root);
  const [record] = (await catalog.read()).installations!;
  assert.equal(await inspect(record), 'installed');
});

test('withdrawal requires verified backup of edits and affects only the selected project', async t => {
  const { base, root, second, source, catalog, skill, destination } = await fixture(t);
  const other = destinationFor(second, defaultPath, 'review');
  await install(catalog, root, defaultPath, skill.id, destination, check);
  await install(catalog, second, defaultPath, skill.id, other, check);
  const [record, recordB] = (await catalog.read()).installations!;
  await fs.writeFile(path.join(destination, 'added.txt'), 'edit');
  await assert.rejects(withdraw(catalog, record), /Back it up/);
  await fs.mkdir(path.join(base, 'occupied'));
  await assert.rejects(withdraw(catalog, record, { parent: base, name: 'occupied', excluded: [] }), /already exists/);
  const skills = path.dirname(destination);
  await assert.rejects(withdraw(catalog, record, { parent: skills, name: 'backup', excluded: [] }), /separate/);
  const projectHash = await fingerprint(destination);
  await withdraw(catalog, record, { parent: base, name: 'backup', excluded: [] });
  assert.equal(await entry(destination), undefined);
  assert.equal(await fingerprint(path.join(base, 'backup')), projectHash);
  assert.equal(await inspect(recordB, skill), 'installed');
  assert.equal(await fs.readFile(path.join(source, 'resource.txt'), 'utf8'), 'resource');
  assert.equal((await catalog.read()).installations!.length, 1);
});

test('withdrawal preserves substitutions and works after the favorite is deleted', async t => {
  const { base, root, catalog, skill, destination } = await fixture(t);
  await install(catalog, root, defaultPath, skill.id, destination, check);
  const [record] = (await catalog.read()).installations!;
  const moved = path.join(base, 'moved');
  await fs.rename(destination, moved);
  await fs.cp(moved, destination, { recursive: true });
  await assert.rejects(withdraw(catalog, record), /conflict/);
  assert.equal(await fingerprint(destination), await fingerprint(moved));
  await fs.rm(destination, { recursive: true });
  await fs.rename(moved, destination);
  await catalog.update(data => { data.skills = []; });
  await withdraw(catalog, record);
  assert.equal(await entry(destination), undefined);
  await assert.rejects(openSkillChat(catalog, record, editorChat().editor), /no longer in the project/);
});

test('recovery restores a withdrawal interrupted after moving the directory', async t => {
  const { root, catalog, skill, destination } = await fixture(t);
  await install(catalog, root, defaultPath, skill.id, destination, check);
  const [record] = (await catalog.read()).installations!;
  const { directory } = await interruptWithdrawal(catalog, record);
  await reconcile(catalog, root);
  assert.equal(await inspect((await catalog.read()).installations![0], skill), 'installed');
  assert.equal(await entry(directory), undefined);
});

test('a withdrawal recovery conflict preserves both copies and leaves other destinations usable', async t => {
  const { base, root, catalog, skill, destination } = await fixture(t);
  const other = await createDraft(catalog, null, 'Other skill');
  await fs.writeFile(path.join(other.origin.directory, 'SKILL.md'), manifest.replace('name: review', 'name: other-skill'));
  const otherDestination = destinationFor(root, defaultPath, 'other-skill');
  await install(catalog, root, defaultPath, skill.id, destination, check);
  await install(catalog, root, defaultPath, other.id, otherDestination, check);
  const [record, otherRecord] = (await catalog.read()).installations!;
  const { directory, held } = await interruptWithdrawal(catalog, record);
  const { directory: otherHolding } = await interruptWithdrawal(catalog, otherRecord);
  await fs.mkdir(destination);
  await fs.writeFile(path.join(destination, 'resource.txt'), 'unrelated copy');

  await reconcile(catalog, root);
  const [conflict, restored] = (await catalog.read()).installations!;
  assert.equal(await inspect(conflict), 'conflict');
  assert.ok(conflict.retiring);
  assert.equal(await inspect(restored), 'installed');
  assert.equal(await entry(otherHolding), undefined);
  await assert.rejects(withdraw(catalog, conflict), /interrupted removal/);
  const blockedPath = path.relative(root, held);
  const blockedDestination = destinationFor(root, blockedPath, 'other-skill');
  await assert.rejects(install(catalog, root, blockedPath, other.id, blockedDestination, check), /interrupted removal/);

  await fs.writeFile(path.join(otherDestination, 'edit.txt'), 'project edit');
  await assert.rejects(withdraw(catalog, restored, { parent: directory, name: 'backup', excluded: [] }), /separate/);
  await withdraw(catalog, restored, { parent: base, name: 'backup', excluded: [] });
  assert.equal(await fs.readFile(path.join(base, 'backup', 'edit.txt'), 'utf8'), 'project edit');
  assert.equal(await entry(otherDestination), undefined);
  await install(catalog, root, defaultPath, other.id, otherDestination, check);
  assert.equal(await fingerprint(otherDestination), await fingerprint(other.origin.directory));
  assert.equal(await fs.readFile(path.join(held, 'resource.txt'), 'utf8'), 'resource');
  assert.equal(await fs.readFile(path.join(destination, 'resource.txt'), 'utf8'), 'unrelated copy');

  const moved = path.join(base, 'moved-conflict');
  await fs.rename(destination, moved);
  await reconcile(catalog, root);
  assert.equal(await inspect((await catalog.read()).installations![0]), 'installed');
  assert.equal(await entry(directory), undefined);
  assert.equal(await fs.readFile(path.join(destination, 'resource.txt'), 'utf8'), 'resource');
  assert.equal(await fs.readFile(path.join(moved, 'resource.txt'), 'utf8'), 'unrelated copy');
});

test('private drafts survive a restart, install with resources and can be deleted separately', async t => {
  const { root, catalog } = await fixture(t);
  const draft = await createDraft(catalog, null, 'Café Form Review');
  assert.equal(draft.origin.kind, 'created');
  assert.match((await readSkill(draft.origin.directory)).problem!, /description/);
  const restarted = new Catalog(catalog.directory);
  assert.deepEqual((await restarted.read()).skills.find(skill => skill.id === draft.id), draft);
  const name = 'cafe-form-review';
  await fs.writeFile(path.join(draft.origin.directory, 'SKILL.md'), manifest.replace('name: review', `name: ${name}`));
  await fs.writeFile(path.join(draft.origin.directory, 'attachment.txt'), 'private resource');
  const destination = destinationFor(root, defaultPath, name);
  await install(restarted, root, defaultPath, draft.id, destination, check);
  await deleteFavorite(restarted, draft);
  assert.equal(await entry(draft.origin.directory), undefined);
  assert.equal(await fs.readFile(path.join(destination, 'attachment.txt'), 'utf8'), 'private resource');
  const [record] = (await restarted.read()).installations!;
  await withdraw(restarted, record);
  assert.equal(await entry(destination), undefined);
});

test('managed deletion preserves sources referenced by other library entries', async t => {
  const { catalog, skill } = await fixture(t);
  const managed = await createDraft(catalog, null, 'Managed skill');
  const directory = managed.origin.directory;
  const nested = path.join(directory, 'nested');
  await fs.mkdir(nested);
  await fs.writeFile(path.join(nested, 'SKILL.md'), manifest);
  const shared = { id: 'shared', origin: { kind: 'linked' as const, directory }, categories: [] };
  const child = { id: 'child', origin: { kind: 'linked' as const, directory: nested }, categories: [] };
  const otherWindow = new Catalog(catalog.directory);
  await otherWindow.update(data => { data.skills.push(shared, child); });

  const before = await catalog.read();
  await assert.rejects(deleteFavorite(catalog, managed), /Another library entry/);
  assert.deepEqual(await catalog.read(), before);
  assert.ok((await readSkill(directory)).name);

  await deleteFavorite(otherWindow, shared);
  await assert.rejects(deleteFavorite(catalog, managed), /Another library entry/);
  assert.equal(await fs.readFile(path.join(nested, 'SKILL.md'), 'utf8'), manifest);
  assert.deepEqual((await catalog.read()).skills, [skill, managed, child]);

  await deleteFavorite(otherWindow, child);
  await deleteFavorite(catalog, managed);
  assert.equal(await entry(directory), undefined);
  assert.deepEqual((await catalog.read()).skills, [skill]);
  assert.equal(await fs.readFile(path.join(skill.origin.directory, 'SKILL.md'), 'utf8'), manifest);
});

test('one project tracks and withdraws each agent target independently', async t => {
  const { root, source, catalog, skill } = await fixture(t);
  const targets = ['.claude/skills', '.agents/skills', '.github/skills'];
  const destinations = targets.map(target => destinationFor(root, target, 'review'));
  for (const [index, target] of targets.entries()) {
    await install(catalog, root, target, skill.id, destinations[index], check);
  }

  const restarted = new Catalog(catalog.directory);
  await reconcile(restarted, root);
  const records = (await restarted.read()).installations!;
  assert.deepEqual(records.map(record => record.destination), destinations);
  for (const record of records) assert.equal(await inspect(record, skill), 'installed');

  for (const [index, record] of records.entries()) {
    await withdraw(restarted, record);
    assert.equal(await entry(record.destination), undefined);
    assert.deepEqual((await restarted.read()).installations!.map(item => item.destination), destinations.slice(index + 1));
    for (const remaining of records.slice(index + 1)) assert.equal(await inspect(remaining, skill), 'installed');
  }
  assert.equal(await fs.readFile(path.join(source, 'SKILL.md'), 'utf8'), manifest);
});
