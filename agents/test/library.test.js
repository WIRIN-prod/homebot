// The file library as the agent service reads it: on this server, and through the runner in a workspace.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { library, reply } from '../library.js';
import { remote } from '../places.js';
import { createRunner } from '../runner.js';

function tree(t, prefix) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'home');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'note.md'), '# zqnote');
  fs.writeFileSync(path.join(root, 'docs', 'page.html'), '<img src="p.png">');
  fs.writeFileSync(path.join(root, 'docs', 'p.png'), 'PNG');
  fs.writeFileSync(path.join(root, 'big.bin'), Buffer.alloc(30_000_000, 7));
  fs.writeFileSync(path.join(base, 'secret.md'), 'zqsecret');
  fs.symlinkSync(path.join(base, 'secret.md'), path.join(root, 'docs', 'leak.md'));
  fs.symlinkSync(base, path.join(root, 'out'));
  return { base, root };
}

// both ways of reading, each answering over HTTP as the service does
async function ways(t) {
  const { base, root } = tree(t, 'lib-');
  const keyFile = path.join(base, 'key'), socket = path.join(base, 's');
  fs.writeFileSync(keyFile, 'k');
  const runner = createRunner({ root, keyFile, jobs: path.join(base, 'jobs') });
  await new Promise((ok) => runner.listen(socket, ok));
  t.after(() => runner.close());
  const space = remote({ connect: async () => net.connect(socket), key: 'k', root });
  const readers = { host: (ask) => library(root, ask), workspace: space.library };
  const out = {};
  for (const [name, read] of Object.entries(readers)) {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://x'), ask = { ...Object.fromEntries(url.searchParams), kind: url.pathname.slice(1), range: req.headers.range };
      reply(res, ask, await read(ask));
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    t.after(() => server.close());
    out[name] = (at, headers) => fetch(`http://127.0.0.1:${server.address().port}${at}`, { headers });
  }
  return { ...out, space, root };
}

test('files are listed, read, searched and streamed the same on this server and in a workspace', async (t) => {
  const all = await ways(t);
  for (const name of ['host', 'workspace']) {
    const get = all[name];
    assert.deepEqual((await (await get('/files?path=docs')).json()).entries.map((e) => e.name), ['note.md', 'p.png', 'page.html'], name);
    assert.equal((await (await get('/read?path=docs/note.md')).json()).content, '# zqnote');
    assert.deepEqual((await (await get('/search?q=note')).json()).results.map((r) => r.path), ['docs/note.md']);
    const whole = await get('/raw?path=big.bin');
    assert.equal(whole.headers.get('content-length'), '30000000');
    assert.equal((await whole.arrayBuffer()).byteLength, 30_000_000);
    const part = await get('/raw?path=docs/note.md', { range: 'bytes=2-4' });
    assert.deepEqual([part.status, await part.text(), part.headers.get('content-range')], [206, 'zqn', 'bytes 2-4/8']);
    assert.equal((await get('/raw?path=docs/note.md', { range: 'bytes=99-' })).status, 416);
    const html = await get('/raw?path=docs/page.html');
    assert.match(html.headers.get('content-security-policy'), /^sandbox;/);
    const page = await get('/page?path=docs/page.html');
    assert.match(page.headers.get('content-security-policy'), /^sandbox allow-scripts/);
    assert.match(await page.text(), /data:image\/png;base64,/);
    assert.equal((await get('/asset?path=docs/p.png')).headers.get('content-type'), 'image/png');
    assert.equal((await get('/asset?path=docs/note.md')).status, 415);
    assert.equal((await get('/raw?path=docs/none')).status, 404);
  }
});

test('links, .., encoded paths and another folder’s path lead nowhere outside', async (t) => {
  const all = await ways(t);
  const tries = ['docs/leak.md', 'out/secret.md', '../secret.md', 'docs/../../secret.md', '%2e%2e%2fsecret.md', '..%5Csecret.md', '%252e%252e/secret.md'];
  for (const name of ['host', 'workspace']) {
    for (const at of tries) {
      for (const kind of ['read', 'raw', 'asset', 'page', 'files']) {
        const r = await all[name](`/${kind}?path=${at}`);
        assert.ok(r.status >= 400, `${name} ${kind} ${at}: ${r.status}`);
        assert.ok(!(await r.text()).includes('zqsecret'));
      }
    }
    const found = await (await all[name]('/search?q=secret')).json();
    assert.deepEqual(found.results, []);
  }
  // an absolute path is taken as one under the folder
  assert.equal((await all.workspace(`/read?path=${encodeURIComponent(path.join(all.root, '..', 'secret.md'))}`)).status, 404);
});

test('an upload lands in the workspace’s upload folder', async (t) => {
  const { space, root } = await ways(t);
  const data = Buffer.alloc(3_000_000, 'x');
  const file = await space.upload('../../a shot.png', data);
  assert.equal(path.dirname(file), path.join(root, 'homebot-uploads'));
  assert.match(path.basename(file), /^[0-9a-f]{8}-a_shot\.png$/);
  assert.ok(fs.readFileSync(file).equals(data));
  assert.equal(fs.statSync(await space.upload('empty', Buffer.alloc(0))).size, 0);
});

test('memory, rules, skills and OpenCode’s settings are the workspace’s own', async (t) => {
  const { space, root } = await ways(t);
  const cwd = path.join(root, 'docs');
  const after = await space.setup('memory', 'write', cwd, { file: null, rule: 'global', body: 'zqrule', remove: false });
  assert.equal(fs.readFileSync(path.join(root, '.claude/CLAUDE.md'), 'utf8'), 'zqrule');
  assert.equal(after.instructions.find((r) => r.id === 'global').body, 'zqrule');
  assert.equal((await space.setup('memory', 'read', cwd)).instructions[0].body, 'zqrule');
  fs.mkdirSync(path.join(root, '.claude/skills/mine'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude/skills/mine/SKILL.md'), '---\nname: mine\ndescription: Mine\n---\n');
  assert.deepEqual((await space.setup('config', 'skills', [])).map((s) => s.name), ['mine']);
  const shown = await space.setup('opencodeConfig', 'read', '', []);
  assert.ok(shown.file.startsWith(root), shown.file);
  await space.setup('opencodeConfig', 'save', '', '{"model":"a/b"}', shown.revision, []);
  assert.deepEqual(await space.setup('opencodeConfig', 'values', ''), { model: 'a/b' });
  assert.equal((await space.setup('opencodeSettings', 'view', '', [])).file, shown.file);
  await assert.rejects(space.setup('opencodeConfig', 'read', '/etc', []), { status: 404 });
  for (const [what, method] of [['config', 'constructor'], ['memory', 'memoryFolder'], ['fs', 'readFileSync'], ['__proto__', 'x']]) {
    await assert.rejects(space.setup(what, method), { status: 400 }, `${what}.${method}`);
  }
});
