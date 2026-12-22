import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createOpencodeConfig, mask, MASK } from '../opencode-config.js';
import { createServer } from '../server.js';

const SECRETS = ['hunter2-api', 'hunter2-header', 'hunter2-env', 'hunter2-urlpw', 'hunter2-query', 'hunter2-client', 'hunter2-flag', 'hunter2-comment', 'sk-proj-abcdefgh12345678abcdefgh'];
const clean = (value) => { const text = JSON.stringify(value); for (const s of SECRETS) assert.ok(!text.includes(s), `${s} got out in ${text}`); };
const CONFIG = `{
  // my gateway
  // "apiKey": "hunter2-comment",
  "model": "key-gateway/big",
  "providers": {
    "key-gateway": {
      "name": "Gateway",
      "settings": { "apiKey": "hunter2-api", "baseURL": "https://me:hunter2-urlpw@example.test/v1?api_key=hunter2-query" },
      "headers": { "X-Org": "hunter2-header", "Authorization": "Bearer {env:GATEWAY}" },
    },
  },
  "mcp": { "servers": {
    "files": { "type": "local", "command": ["files", "--api-key", "hunter2-flag", "sk-proj-abcdefgh12345678abcdefgh"], "environment": { "A": "hunter2-env", "B": "{file:~/b}" } },
    "web": { "type": "remote", "url": "https://example.test/mcp", "oauth": { "client_id": "homebot", "client_secret": "hunter2-client" } }
  } }
}
`;

function setup(text = CONFIG) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'occ-'));
  const file = path.join(home, '.config/opencode/opencode.jsonc');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (text !== null) fs.writeFileSync(file, text);
  const config = createOpencodeConfig({ home, env: {} });
  return { home, file, config, now: () => fs.readFileSync(file, 'utf8') };
}
const refused = (fn, status, what) => assert.throws(fn, (e) => { clean(e.message); return e.status === status && what.test(e.message); });

test('secrets are read as a mask; references, names and comments stay', () => {
  const { config } = setup();
  const got = config.read('');
  clean(got);
  assert.equal(got.problem, '');
  for (const kept of ['// my gateway', '{env:GATEWAY}', '{file:~/b}', 'key-gateway/big', '"Gateway"', '"homebot"', '"--api-key"', `${MASK}@example.test/v1?api_key=${MASK}`]) assert.ok(got.text.includes(kept), kept);
});

test('a name written twice hides both values', () => {
  clean(mask('{ "apiKey": "hunter2-api", "apiKey": "hunter2-env" }'));
});

test('a mask saved back keeps the stored value, with the old file as a private backup', () => {
  const { home, file, config, now } = setup();
  const got = config.read('');
  const after = config.save('', got.text.replace('"Gateway"', '"Office"'), got.revision);
  clean(after);
  assert.equal(now(), CONFIG.replace('"Gateway"', '"Office"'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const dir = path.join(home, '.local/share/homebot/opencode-config-backups');
  const [backup] = fs.readdirSync(dir);
  assert.equal(fs.readFileSync(path.join(dir, backup), 'utf8'), CONFIG);
  assert.equal(fs.statSync(path.join(dir, backup)).mode & 0o777, 0o600);
});

test('a mask moved to a new place, or out of hiding, is refused', () => {
  const { config, now } = setup();
  const { text, revision } = config.read('');
  for (const changed of [
    text.replace('"key-gateway": {', '"other": {'),
    text.replace('"name": "Gateway"', `"name": "${MASK}"`),
    text.replace('"--api-key"', '"--name"'), // the value after it would be shown from then on
    text.replace(/hidden:\w+/, 'hidden:000000000000'),
  ]) refused(() => config.save('', changed, revision), 400, /Line \d+/);
  assert.equal(now(), CONFIG);
});

test('one setting changes; comments and unknown settings stay', () => {
  const { config, now } = setup(CONFIG.replace('"model"', '"snapshots": true, // keep\n  "model"'));
  clean(config.edit('', ['providers', 'key-gateway', 'name'], 'Office'));
  config.edit('', ['model'], 'a/b');
  config.edit('', ['snapshots'], undefined);
  for (const kept of ['// my gateway', 'hunter2-api', '"Office"', '"model": "a/b"', 'hunter2-flag']) assert.ok(now().includes(kept), kept);
  assert.ok(!now().includes('"snapshots"'));
});

test('a new file is made, for all projects or one; OpenCode’s old fields are allowed with a warning', () => {
  const { home, config, now } = setup(null);
  assert.equal(config.read('').exists, false);
  config.edit('', ['small_model'], 'a/b');
  assert.match(config.read('').warnings.join(), /small_model is an old setting/);
  assert.match(now(), /"small_model": "a\/b"/);
  const project = path.join(home, 'project');
  fs.mkdirSync(project);
  const made = config.save(project, '{ "model": "a/b" }', 'new', [project]);
  assert.equal(made.file, path.join(project, 'opencode.jsonc'));
  fs.mkdirSync(path.join(project, '.opencode'));
  fs.writeFileSync(path.join(project, '.opencode/opencode.json'), '{}');
  const both = config.read(project, [project]);
  assert.equal(both.file, path.join(project, '.opencode/opencode.json'));
  assert.deepEqual(both.others, [made.file, path.join(home, '.config/opencode/opencode.jsonc')]);
});

test('bad text, wrong types and a changed file are refused and the file is left alone', () => {
  const { file, config, now } = setup();
  const { revision } = config.read('');
  refused(() => config.save('', '{\n "model": "a/b"\n "shell": "sh"\n}', revision), 400, /^Line 3: the text is not valid JSONC/);
  refused(() => config.save('', '{\n "model": 5\n}', revision), 400, /^Line 2: model:/);
  refused(() => config.save('', '{\n\n "modle": "a/b"\n}', revision), 400, /^Line 3: modle: OpenCode has no setting/);
  refused(() => config.edit('', ['permissions'], [{ action: 'shell', resource: '*', effect: 'maybe' }]), 400, /permissions\.0\.effect/);
  assert.equal(now(), CONFIG);
  fs.appendFileSync(file, ' ');
  refused(() => config.save('', '{}', revision), 409, /changed since/);
  assert.equal(now(), `${CONFIG} `);
});

test('a broken file shows no value at all, and forms do not touch it', () => {
  const broken = CONFIG.replace('"model": "key-gateway/big",', '"model": "key-gateway/big" "apiKey" "hunter2-api",').replace('"Gateway",', '"Gateway" hunter2-api,');
  const { config, now } = setup(broken);
  const got = config.read('');
  assert.match(got.problem, /Line \d+/);
  clean(got);
  refused(() => config.edit('', ['model'], 'a/b'), 409, /broken/);
  assert.equal(now(), broken);
  assert.ok(!mask('{"apiKey": "hunter2-api').includes('hunter2'));
});

test('a linked file stays a link', () => {
  const { home, file, config } = setup(null);
  const elsewhere = path.join(home, 'dotfiles.jsonc');
  fs.writeFileSync(elsewhere, '{}');
  fs.symlinkSync(elsewhere, file);
  config.edit('', ['model'], 'a/b');
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  assert.match(fs.readFileSync(elsewhere, 'utf8'), /a\/b/);
});

test('the routes: no secret in any answer, and only your own projects', async (t) => {
  const { home, config, now } = setup();
  const project = path.join(home, 'project');
  fs.mkdirSync(project);
  const workspace = { view: () => ({ projects: [{ cwd: project }], sessions: [] }) };
  const server = createServer({ hub: {}, workspace, key: 'test-key-0123456789', opencodeConfig: config });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const call = async (url, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/config/opencode${url}`, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer test-key-0123456789' }, body: body && JSON.stringify(body) });
    const answer = { status: r.status, body: await r.json() };
    clean(answer);
    return answer;
  };
  const got = (await call('')).body;
  assert.deepEqual(got.folders, [project]);
  assert.equal((await call('', { text: got.text, revision: got.revision })).status, 200);
  assert.equal((await call('', { text: got.text, revision: 'old' })).status, 409);
  assert.equal((await call('', { text: got.text.replace('"Gateway"', '7'), revision: got.revision })).status, 400);
  assert.equal((await call('/edit', { path: ['model'], value: 'a/b' })).status, 200);
  assert.equal((await call(`?project=${encodeURIComponent(project)}`)).status, 200);
  assert.equal((await call(`?project=${encodeURIComponent(home)}`)).status, 404);
  assert.equal((await call('', { project: home, text: '{}', revision: 'new' })).status, 404);
  assert.equal((await call('/edit', { project: '/etc', path: ['model'], value: 'a/b' })).status, 404);
  assert.match(now(), /hunter2-api/);
});
