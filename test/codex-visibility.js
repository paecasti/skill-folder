const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Catalog } = require('../out/src/catalog');
const { createDraft } = require('../out/src/managed');
const { defaultSkillsPath, destinationFor, install, withdraw } = require('../out/src/installations');

const testDirectory = path.resolve(__dirname, '../.vscode-test');

function codex(command, root) {
  const options = { cwd: root, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, timeout: 45_000, windowsHide: true };
  const args = command.split(' ');
  return process.platform === 'win32'
    ? execFileSync('cmd.exe', ['/d', '/c', 'codex.cmd', ...args], options)
    : execFileSync('codex', args, options);
}

async function run() {
  await fs.mkdir(testDirectory, { recursive: true });
  const base = await fs.realpath(await fs.mkdtemp(path.join(testDirectory, 'discovery-')));
  try {
    const root = path.join(base, 'project');
    await fs.mkdir(root);
    const catalog = new Catalog(path.join(base, 'private'));
    const name = `pluginskills-check-${randomUUID()}`;
    const version = codex('--version', root).trim();
    const observe = () => {
      const input = JSON.parse(codex('debug prompt-input', root));
      assert.ok(Array.isArray(input) && input.length > 0, 'Codex debe devolver la lista de entradas del modelo.');
      return JSON.stringify(input).includes(name);
    };
    const before = observe();
    const skill = await createDraft(catalog, null, name);
    const manifest = `---\nname: ${name}\ndescription: Comprobación local de presencia.\n---\nLee este documento.\n`;
    await fs.writeFile(path.join(skill.origin.directory, 'SKILL.md'), manifest);
    assert.equal((await catalog.read()).skills.find(item => item.title === name)?.id, skill.id);
    const saved = observe();
    const destination = destinationFor(root, defaultSkillsPath, name);
    await install(catalog, root, defaultSkillsPath, skill.id, destination, () => {});
    const installed = observe();
    await withdraw(catalog, (await catalog.read()).installations[0]);
    const removed = observe();
    const result = { version, command: 'codex debug prompt-input', path: defaultSkillsPath, before, saved, installed, removed };
    await fs.writeFile(path.join(testDirectory, 'discovery-result.json'), JSON.stringify(result, null, 2));
    assert.deepEqual([before, saved, installed, removed], [false, false, true, false]);
    console.log(result);
  } finally {
    await fs.rm(base, { force: true, recursive: true });
  }
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
