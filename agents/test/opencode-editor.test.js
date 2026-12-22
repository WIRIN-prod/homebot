// What the full config editor needs from the config service: checking as you type, adding any setting, other files, undo.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createOpencodeConfig, MASK } from '../opencode-config.js';
import { createServer } from '../server.js';

const SCHEMA = JSON.parse(fs.readFileSync(new URL('../opencode-config.schema.json', import.meta.url)));
const CONFIG = '{\n  // mine\n  "model": "a/b",\n  "providers": { "g": { "settings": { "apiKey": "hunter2-api" } } }\n}\n';
function setup(text = CONFIG) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oce-'));
  const file = path.join(home, '.config/opencode/opencode.jsonc');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (text !== null) fs.writeFileSync(file, text);
  return { home, file, config: createOpencodeConfig({ home, env: {} }), now: () => fs.readFileSync(file, 'utf8') };
}

test('every top-level setting of the kept schema can be added and saved', () => {
  const { config } = setup(null);
  const listed = config.settings.map((s) => s.name);
  assert.deepEqual([...listed].sort(), Object.keys(SCHEMA.properties).sort());
  for (const name of listed) {
    const { config } = setup(null);
    const made = config.add('', '', name);
    assert.deepEqual(config.check('', made.text).problems, [], name);
    config.save('', made.text, 'new');
    assert.ok(made.text.slice(made.at).startsWith(`"${name}"`), name);
  }
});

test('adding one that is there only points at it, and a broken text is not added to', () => {
  const { config } = setup();
  const { text } = config.read('');
  const there = config.add('', text, 'model');
  assert.equal(there.text, text);
  assert.ok(text.slice(there.at).startsWith('"model"'));
  assert.ok(config.add('', text, 'shell').text.includes('// mine'));
  assert.throws(() => config.add('', '{ "model": ', 'shell'), /Fix/);
  assert.throws(() => config.add('', text, 'no-such-setting'), /no setting/);
});

test('checking lists every mistake with its line, masks included, and writes nothing', () => {
  const { config, now } = setup();
  const { text, revision } = config.read('');
  assert.deepEqual(config.check('', text), { problems: [], revision });
  const wrong = config.check('', '{\n "model": 5,\n "modle": 1,\n "shell": 2\n}').problems;
  assert.deepEqual(wrong.map((p) => p.split(':')[0]), ['Line 2', 'Line 3', 'Line 4']);
  assert.match(config.check('', '{\n "model": "a/b"\n "shell": "sh"\n}').problems[0], /^Line 3: the text is not valid JSONC/);
  assert.match(config.check('', `{\n "username": "${MASK}"\n}`).problems[0], /^Line 2: username is hidden/);
  assert.equal(now(), CONFIG);
});

test('undo puts back the file from before the last save, and only while nothing else changed it', () => {
  const { file, config, now } = setup();
  const got = config.read('');
  assert.equal(got.undo, false);
  const saved = config.save('', got.text.replace('a/b', 'c/d'), got.revision);
  assert.equal(saved.undo, true);
  assert.throws(() => config.undo('', got.revision), /changed since/);
  config.undo('', saved.revision);
  assert.equal(now(), CONFIG);
  fs.appendFileSync(file, ' ');
  const other = config.read('');
  assert.equal(other.undo, false);
  assert.throws(() => config.undo('', other.revision), /nothing to undo/i);
});

test('a save says when a restart may be needed', () => {
  const { config } = setup();
  const got = config.read('');
  const first = config.save('', got.text.replace('a/b', 'c/d'), got.revision);
  assert.deepEqual(first.restart, []);
  const next = config.add('', first.text, 'plugins').text.replace('"plugins": []', '"plugins": ["x"]');
  assert.deepEqual(config.save('', next, first.revision).restart, ['plugins']);
});

test('the other files that count for a project are listed', () => {
  const { home, file, config } = setup();
  const project = path.join(home, 'repo/web');
  fs.mkdirSync(path.join(project, '.opencode'), { recursive: true });
  for (const f of ['../opencode.json', 'opencode.json', '.opencode/opencode.jsonc']) fs.writeFileSync(path.join(project, f), '{}');
  const got = config.read(project, [project]);
  assert.equal(got.file, path.join(project, '.opencode/opencode.jsonc'));
  assert.deepEqual(got.others, [path.join(project, 'opencode.json'), path.join(home, 'repo/opencode.json'), file]);
});

test('the editor’s routes', async (t) => {
  const { config, now } = setup();
  const server = createServer({ hub: {}, workspace: { view: () => ({ projects: [], sessions: [] }) }, key: 'test-key-0123456789', opencodeConfig: config });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const call = async (url, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/config/opencode${url}`, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer test-key-0123456789' }, body: body && JSON.stringify(body) });
    const answer = await r.json();
    assert.ok(!JSON.stringify(answer).includes('hunter2'));
    return answer;
  };
  const got = await call('');
  assert.ok(got.settings.some((s) => s.name === 'model' && s.description));
  assert.deepEqual((await call('/check', { text: got.text })).problems, []);
  const added = await call('/add', { text: got.text, key: 'shell' });
  const saved = await call('', { text: added.text, revision: got.revision });
  assert.equal((await call('/undo', { revision: saved.revision })).undo, true);
  assert.equal(now(), CONFIG);
});
