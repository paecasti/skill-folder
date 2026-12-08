import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { Catalog, CatalogData, classify, removeCategory, replaceMemberships, saveCategory } from '../src/catalog';
import { parseManifest } from '../src/manifest';

test('catalog changes from two windows survive and share one skill across categories', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const first = new Catalog(root);
  const second = new Catalog(root);
  await Promise.all([
    first.update(data => saveCategory(data, { id: 'testing', name: 'Testing', parent: null })),
    second.update(data => saveCategory(data, { id: 'access', name: 'Accessibility', parent: null })),
  ]);
  await first.update(data => {
    saveCategory(data, { id: 'web', name: 'Web', parent: 'testing' });
    data.skills.push({ id: 'skill', origin: { kind: 'linked', directory: root }, categories: ['web'] });
    classify(data, 'skill', 'access');
    classify(data, 'skill', 'access');
  });
  const { skills } = await second.read();
  assert.deepEqual(skills[0].categories, ['web', 'access']);
  await second.update(data => removeCategory(data, 'testing'));
  await first.update(data => classify(data, 'skill', null, 'access'));
  assert.deepEqual((await second.read()).skills[0].categories, []);
});

test('canceling a catalog update after writing the temporary file preserves the previous catalog', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-cancel-catalog-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const catalog = new Catalog(root);
  await catalog.update(data => saveCategory(data, { id: 'existing', name: 'Existing', parent: null }));
  const before = await catalog.read();
  const controller = new AbortController();
  const disk = require('node:fs/promises') as typeof fs;
  const writeFile = disk.writeFile;
  t.mock.method(disk, 'writeFile', async (...args: Parameters<typeof fs.writeFile>) => {
    await writeFile(...args);
    const [file] = args;
    if (typeof file === 'string' && path.dirname(file) === root && path.extname(file) === '.tmp') controller.abort();
  });

  await assert.rejects(catalog.update(data => {
    saveCategory(data, { id: 'canceled', name: 'Canceled', parent: null });
  }, controller.signal), { name: 'AbortError' });
  assert.deepEqual(await catalog.read(), before);
  assert.deepEqual(await fs.readdir(root), ['catalog.json']);
});

test('a folder membership edit keeps concurrent changes and rejects removed destinations', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-membership-conflict-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const first = new Catalog(root);
  const second = new Catalog(root);
  await first.update(data => {
    for (const id of ['original', 'added', 'removed']) saveCategory(data, { id, name: id, parent: null });
    data.skills.push({ id: 'skill', origin: { kind: 'linked', directory: root }, categories: ['original'] });
  });

  const { categories: initial } = (await first.read()).skills[0];
  await second.update(data => {
    classify(data, 'skill', 'added');
    removeCategory(data, 'removed');
    data.skills[0].privateNote = 'Edited in the other window';
  });
  const concurrent = await second.read();
  await assert.rejects(first.update(data => replaceMemberships(data, 'skill', [], initial)), /memberships changed/);
  const { categories: current } = concurrent.skills[0];
  await assert.rejects(first.update(data => replaceMemberships(data, 'skill', ['removed'], current)), /no longer in the library/);
  assert.deepEqual(await first.read(), concurrent);

  await first.update(data => replaceMemberships(data, 'skill', ['added'], current));
  await first.update(data => replaceMemberships(data, 'skill', ['added'], current));
  assert.deepEqual((await second.read()).skills, [{ ...concurrent.skills[0], categories: ['added'] }]);
});

test('category moves reject descendants', () => {
  const data: CatalogData = { categories: [], skills: [] };
  saveCategory(data, { id: 'a', name: 'A', parent: null });
  saveCategory(data, { id: 'b', name: 'B', parent: 'a' });
  assert.throws(() => saveCategory(data, { id: 'a', name: 'A', parent: 'b' }), /outside/);
});

test('skill manifests accept multiline descriptions and explain incomplete drafts', () => {
  const source = '---\r\nname: review\r\ndescription: >-\r\n  Review fields\r\n  and buttons.\r\n---\r\nReview each field.';
  assert.deepEqual(parseManifest(source), { name: 'review', description: 'Review fields and buttons.' });
  assert.match(parseManifest(source.replace('Review each field.', '<!-- Write here -->')).problem!, /instructions/);
  assert.match(parseManifest(source.replace('name: review', 'name: ../review')).problem!, /name/);
});
