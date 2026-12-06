import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { Catalog } from '../src/catalog';
import { GitHub, parseGitHubUrl } from '../src/github';
import { defaultSkillsPath, destinationFor, install } from '../src/installations';

const revision = '1'.repeat(40);
const tree = '2'.repeat(40);
const nested = '3'.repeat(40);
const manifest = '---\nname: revisar\ndescription: Revisar formularios\n---\nLee el formulario.\n';

function blob(file: string, text: string) {
  const bytes = Buffer.from(text);
  const sha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  return { path: file, mode: '100644', type: 'blob', sha, size: bytes.length };
}

test('GitHub import selects a skill, verifies revision files and installs without network', async t => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pluginskills-github-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'project');
  await fs.mkdir(root);
  const catalog = new Catalog(path.join(base, 'private'));
  const entries = [blob('web/SKILL.md', manifest), blob('web/assets/recurso.txt', 'recurso'), blob('other/SKILL.md', manifest)];
  const files = new Map([['web/SKILL.md', manifest], ['web/assets/recurso.txt', 'recurso'], ['other/SKILL.md', manifest]]);
  let online = true;
  let corrupt = false;
  const github = new GitHub(async input => {
    if (!online) throw new Error('offline');
    const url = new URL(String(input));
    if (url.host === 'raw.githubusercontent.com') {
      const name = url.pathname.split('/').slice(4).join('/');
      assert.equal(url.pathname.split('/')[3], revision);
      const file = files.get(name);
      return new Response(corrupt && name.endsWith('.txt') ? 'incorrecto' : file, { status: file ? 200 : 404 });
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
  await assert.rejects(github.save(catalog, null, source, 'web', metadata), /no coincide/);
  assert.deepEqual((await catalog.read()).skills, []);
  assert.deepEqual(await fs.readdir(path.join(catalog.directory, 'content')), []);
  corrupt = false;
  const favorite = await github.save(catalog, null, source, 'web', metadata);
  assert.deepEqual(favorite.origin, { kind: 'github', directory: favorite.origin.directory, repository: url, folder: 'web', revision });
  online = false;
  const destination = destinationFor(root, defaultSkillsPath, 'revisar');
  await install(new Catalog(catalog.directory), root, defaultSkillsPath, favorite.id, destination, () => {});
  assert.equal(await fs.readFile(path.join(destination, 'assets', 'recurso.txt'), 'utf8'), 'recurso');
});

test('GitHub locators accept only GitHub repository and folder URLs', () => {
  assert.deepEqual(parseGitHubUrl('https://github.com/example/repo.git'), { owner: 'example', repo: 'repo', tree: [] });
  assert.throws(() => parseGitHubUrl('https://github.com.evil.test/example/repo'), /público/);
  assert.throws(() => parseGitHubUrl('https://github.com/example/repo/blob/main/SKILL.md'), /público/);
});
