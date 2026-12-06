import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { Catalog, CatalogData, classify, removeCategory, saveCategory } from '../src/catalog';
import { parseManifest } from '../src/manifest';

test('catalog changes from two windows survive and share one skill across categories', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const first = new Catalog(root);
  const second = new Catalog(root);
  await Promise.all([
    first.update(data => saveCategory(data, { id: 'testing', name: 'Testing', parent: null })),
    second.update(data => saveCategory(data, { id: 'access', name: 'Accesibilidad', parent: null })),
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

test('category moves reject descendants', () => {
  const data: CatalogData = { categories: [], skills: [] };
  saveCategory(data, { id: 'a', name: 'A', parent: null });
  saveCategory(data, { id: 'b', name: 'B', parent: 'a' });
  assert.throws(() => saveCategory(data, { id: 'a', name: 'A', parent: 'b' }), /fuera/);
});

test('skill manifests accept multiline descriptions and explain incomplete drafts', () => {
  const source = '---\r\nname: revisar\r\ndescription: >-\r\n  Revisa campos\r\n  y botones.\r\n---\r\nRevisar cada campo.';
  assert.deepEqual(parseManifest(source), { name: 'revisar', description: 'Revisa campos y botones.' });
  assert.match(parseManifest(source.replace('Revisar cada campo.', '<!-- Escribe aquí -->')).problem!, /instrucciones/);
  assert.match(parseManifest(source.replace('name: revisar', 'name: ../revisar')).problem!, /nombre/);
});
