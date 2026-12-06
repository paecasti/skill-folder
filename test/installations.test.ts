import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { readdirSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, TestContext } from 'node:test';
import { Catalog } from '../src/catalog';
import { entry, fingerprint, identityOf, publishDirectory } from '../src/filesystem';
import { destinationFor, inspect, install, reconcile, withdraw } from '../src/installations';
import { createDraft, deleteFavorite } from '../src/managed';
import { readSkill } from '../src/manifest';

const manifest = '---\nname: revisar\ndescription: Revisar formularios.\n---\nLee el formulario.\n';
const defaultPath = '.agents/skills';
const check = () => {};

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-install-'));
  const base = await fs.realpath(directory);
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, 'source');
  const root = path.join(base, 'A');
  const second = path.join(base, 'B');
  await Promise.all([fs.mkdir(source), fs.mkdir(root), fs.mkdir(second)]);
  await fs.writeFile(path.join(source, 'SKILL.md'), manifest);
  await fs.writeFile(path.join(source, 'resource.txt'), 'recurso');
  const catalog = new Catalog(path.join(base, 'private'));
  const skill = { id: 'skill', origin: { kind: 'linked' as const, directory: source }, categories: ['web', 'access'] };
  await catalog.update(data => { data.skills.push(skill); });
  const destination = destinationFor(root, defaultPath, 'revisar');
  return { base, source, root, second, catalog, skill, destination };
}

test('projects get separate, verified copies and directory substitutions are conflicts', async t => {
  const { base, root, source, second, catalog, skill, destination } = await fixture(t);
  await install(catalog, root, defaultPath, skill.id, destination, check);
  const other = destinationFor(second, '.claude/skills', 'revisar');
  await install(catalog, second, '.claude/skills', skill.id, other, check);
  const [first, secondRecord] = (await catalog.read()).installations!;
  assert.equal(await inspect(first, skill), 'installed');
  assert.equal(await fs.readFile(path.join(destination, 'resource.txt'), 'utf8'), 'recurso');
  await fs.writeFile(path.join(source, 'resource.txt'), 'original actualizado');
  assert.equal(await inspect(first, skill), 'updated');
  await fs.writeFile(path.join(destination, 'resource.txt'), 'cambio del proyecto');
  assert.equal(await inspect(first, skill), 'modified');
  const moved = path.join(base, 'moved');
  await fs.rename(destination, moved);
  await fs.cp(moved, destination, { recursive: true });
  assert.equal(await fingerprint(moved), await fingerprint(destination));
  assert.equal(await inspect(first, skill), 'conflict');
  assert.equal(await inspect(secondRecord, skill), 'updated');
  await fs.rm(destination, { recursive: true });
  assert.equal(await inspect(first, skill), 'available');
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
      writeFileSync(path.join(root, staging, 'resource.txt'), 'archivo que bloquea la escritura');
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

test('destination publishing preserves occupied directories and blocks unsafe paths', async t => {
  const { root, source, catalog, destination, skill } = await fixture(t);
  await assert.rejects(install(catalog, root, '../skills', skill.id, destination, check), /relativa/);
  await fs.mkdir(destination, { recursive: true });
  const identity = identityOf(await entry(destination));
  await assert.rejects(publishDirectory(source, destination), /ocupado/);
  assert.equal(identityOf(await entry(destination)), identity);
  await assert.rejects(install(catalog, root, defaultPath, skill.id, destination, check), /ocupado/);
});

test('a linked destination ancestor and linked origin resources cannot escape the allowed trees', async t => {
  const { root, source, base, catalog, skill, destination } = await fixture(t);
  const outside = path.join(base, 'outside');
  await fs.mkdir(outside);
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  const agent = path.join(root, '.agents');
  await fs.symlink(outside, agent, type);
  await assert.rejects(install(catalog, root, defaultPath, skill.id, destination, check), /enlace/);
  assert.deepEqual(await fs.readdir(outside), []);
  await fs.unlink(agent);
  await fs.symlink(outside, path.join(source, 'linked'), type);
  await assert.rejects(install(catalog, root, defaultPath, skill.id, destination, check), /enlace/);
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
  const other = destinationFor(second, defaultPath, 'revisar');
  await install(catalog, root, defaultPath, skill.id, destination, check);
  await install(catalog, second, defaultPath, skill.id, other, check);
  const [record, recordB] = (await catalog.read()).installations!;
  await fs.writeFile(path.join(destination, 'added.txt'), 'edición');
  await assert.rejects(withdraw(catalog, record), /respaldo/);
  await fs.mkdir(path.join(base, 'occupied'));
  await assert.rejects(withdraw(catalog, record, { parent: base, name: 'occupied', excluded: [] }), /ya existe/);
  const skills = path.dirname(destination);
  await assert.rejects(withdraw(catalog, record, { parent: skills, name: 'backup', excluded: [] }), /separado/);
  const projectHash = await fingerprint(destination);
  await withdraw(catalog, record, { parent: base, name: 'backup', excluded: [] });
  assert.equal(await entry(destination), undefined);
  assert.equal(await fingerprint(path.join(base, 'backup')), projectHash);
  assert.equal(await inspect(recordB, skill), 'installed');
  assert.equal(await fs.readFile(path.join(source, 'resource.txt'), 'utf8'), 'recurso');
  assert.equal((await catalog.read()).installations!.length, 1);
});

test('withdrawal preserves substitutions and works after the favorite is deleted', async t => {
  const { base, root, catalog, skill, destination } = await fixture(t);
  await install(catalog, root, defaultPath, skill.id, destination, check);
  const [record] = (await catalog.read()).installations!;
  const moved = path.join(base, 'moved');
  await fs.rename(destination, moved);
  await fs.cp(moved, destination, { recursive: true });
  await assert.rejects(withdraw(catalog, record), /conflicto/);
  assert.equal(await fingerprint(destination), await fingerprint(moved));
  await fs.rm(destination, { recursive: true });
  await fs.rename(moved, destination);
  await catalog.update(data => { data.skills = []; });
  await withdraw(catalog, record);
  assert.equal(await entry(destination), undefined);
});

test('recovery restores a withdrawal interrupted after moving the directory', async t => {
  const { root, catalog, skill, destination } = await fixture(t);
  await install(catalog, root, defaultPath, skill.id, destination, check);
  const holding = await fs.mkdtemp(path.join(root, '.pluginskills-'));
  const identity = identityOf(await entry(holding))!;
  await catalog.update(data => { data.installations![0].retiring = { directory: holding, identity }; });
  await publishDirectory(destination, path.join(holding, 'skill'));
  await reconcile(catalog, root);
  assert.equal(await inspect((await catalog.read()).installations![0], skill), 'installed');
  assert.equal(await entry(holding), undefined);
});

test('private drafts survive a restart, install with resources and can be deleted separately', async t => {
  const { root, catalog } = await fixture(t);
  const draft = await createDraft(catalog, null, 'Revisión de formularios');
  assert.equal(draft.origin.kind, 'created');
  assert.match((await readSkill(draft.origin.directory)).problem!, /descripción/);
  const restarted = new Catalog(catalog.directory);
  assert.deepEqual((await restarted.read()).skills.find(skill => skill.id === draft.id), draft);
  const name = 'revision-de-formularios';
  await fs.writeFile(path.join(draft.origin.directory, 'SKILL.md'), manifest.replace('name: revisar', `name: ${name}`));
  await fs.writeFile(path.join(draft.origin.directory, 'adjunto.txt'), 'recurso privado');
  const destination = destinationFor(root, defaultPath, name);
  await install(restarted, root, defaultPath, draft.id, destination, check);
  await deleteFavorite(restarted, draft);
  assert.equal(await entry(draft.origin.directory), undefined);
  assert.equal(await fs.readFile(path.join(destination, 'adjunto.txt'), 'utf8'), 'recurso privado');
  const [record] = (await restarted.read()).installations!;
  await withdraw(restarted, record);
  assert.equal(await entry(destination), undefined);
});
