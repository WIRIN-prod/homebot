// An agent's process in a workspace: the runner's side and the service's, what it may ask back, and whose account it uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createAccounts, createBack } from '../agent-accounts.js';
import { openPipe } from '../pipe.js';
import { createRunner, prove } from '../runner.js';

// stands in for an agent: what it is asked on stdin says what it does
const AGENT = `#!/usr/bin/env node
const http = require('node:http');
const { spawn } = require('node:child_process');
if (process.argv[2] === 'serve') http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }).on('end', () => { r.writeHead(201, { 'x-got': q.method + q.url }); r.end('served ' + b); }); }).listen(+process.argv[3], '127.0.0.1');
process.stdin.setEncoding('utf8').on('data', async (line) => {
  const [what, arg] = line.trim().split(' ');
  if (what === 'echo') process.stdout.write(arg + ' ' + process.env.SAID + '\\n');
  if (what === 'ask') { const r = await fetch(process.env.BACK + arg, { method: 'POST', headers: { authorization: 'Bearer pass' }, body: 'question' }); process.stdout.write(r.status + ' ' + await r.text() + '\\n'); }
  if (what === 'child') { const c = spawn('sleep', ['60'], { stdio: 'ignore' }); process.stdout.write(c.pid + '\\n'); }
});
`;

async function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-'));
  const keyFile = path.join(root, 'key'), agent = path.join(root, 'agent'), socket = path.join(root, 's');
  fs.writeFileSync(keyFile, 'k'.repeat(64));
  fs.writeFileSync(agent, AGENT, { mode: 0o755 });
  const server = createRunner({ root, keyFile, programs: { claude: agent } }).listen(socket);
  await new Promise((ok) => server.once('listening', ok));
  t.after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const connect = async () => net.connect(socket);
  return { root, open: (back, key = 'k'.repeat(64)) => openPipe({ connect, key, back }) };
}
const line = (stream) => new Promise((ok) => stream.once('data', (d) => ok(String(d).trim())));
const alive = (pid) => { try { process.kill(pid, 0); return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };
const gone = async (pid) => { for (let i = 0; i < 100 && alive(pid); i++) await new Promise((ok) => setTimeout(ok, 50)); return !alive(pid); };

test('a process in a workspace: its input and output, what it asks back, and its end', async (t) => {
  const { open, root } = await workspace(t);
  const asked = [];
  const pipe = await open(async (r) => { asked.push(r); return { status: 200, headers: {}, body: Buffer.from(`answer to ${r.body}`) }; });
  t.after(() => pipe.close()); // a failure must not leave it open: the run would never end
  const child = pipe.spawn({ cmd: 'claude', env: { SAID: 'there', BACK: '{back}' }, cwd: root });
  await child.started;
  child.stdin.write('echo hi\n');
  assert.equal(await line(child.stdout), 'hi there');
  child.stdin.write('ask /model/x\n');
  assert.equal(await line(child.stdout), '200 answer to question');
  const mine = asked.find((r) => r.method === 'POST'); // something on this machine may GET any new port
  assert.equal(mine.url, '/model/x');
  assert.equal(mine.headers.authorization, 'Bearer pass');
  // closing ends what it started too
  child.stdin.write('child\n');
  const pid = Number(await line(child.stdout));
  assert.ok(alive(pid));
  pipe.close();
  assert.ok(await gone(pid), 'a process the agent started outlived its chat');
});

test('a server in a workspace is asked like any other', async (t) => {
  const { open, root } = await workspace(t);
  const pipe = await open();
  t.after(() => pipe.close());
  await pipe.spawn({ cmd: 'claude', args: ['serve', '{port}'], cwd: root }).started;
  const r = await pipe.fetch('http://there/a?b=1', { method: 'POST', body: 'x' });
  assert.equal(r.status, 201);
  assert.equal(r.headers.get('x-got'), 'POST/a?b=1');
  assert.equal(await r.text(), 'served x');
});

test('a pipe needs the workspace’s key, and runs only the agents, only in the workspace', async (t) => {
  const { open, root } = await workspace(t);
  await assert.rejects(open(undefined, 'z'.repeat(64)), /key/);
  for (const what of [{ cmd: 'bash', cwd: root }, { cmd: 'node', cwd: root }, { cmd: 'claude', cwd: '/etc' }, { cmd: 'claude', cwd: root, write: [{ file: '../x', text: '' }] }]) {
    const pipe = await open();
    await assert.rejects(pipe.spawn(what).started, /did not start/);
    pipe.close();
  }
});

test('a workspace reaches the tools with its own chats’ keys, and a model only to ask it, with the shared key added here', async (t) => {
  const seen = [];
  const provider = http.createServer((req, res) => { if (req.method === 'POST') seen.push({ url: req.url, headers: req.headers }); res.end('ok'); }).listen(0, '127.0.0.1');
  await new Promise((ok) => provider.once('listening', ok));
  t.after(() => provider.close());
  const at = `http://127.0.0.1:${provider.address().port}`;
  const back = createBack({ token: 'tok', keys: { anthropic: 'real-key' }, mine: async (pass) => pass === 'mine', self: () => at, upstream: { anthropic: at, openai: at } });
  const ask = (url, headers = {}, method = 'POST') => back({ method, url, headers, body: Buffer.from('{}'), signal: new AbortController().signal });

  assert.equal((await ask('/model/anthropic/v1/messages?beta=true', { 'x-api-key': 'tok', 'anthropic-version': '1', cookie: 'c' })).status, 200);
  assert.equal(seen[0].url, '/v1/messages?beta=true');
  assert.equal(seen[0].headers['x-api-key'], 'real-key');
  assert.equal(seen[0].headers.cookie, undefined);
  assert.equal((await ask('/model/anthropic/v1/messages', { 'x-api-key': 'guess' })).status, 401);
  for (const url of ['/model/anthropic/v1/files', '/model/anthropic/v1/organizations/api_keys', '/model/anthropic/v1/models/../files', '/model/openai/v1/responses', '/api/secrets', '/api/terminal/run/../../secrets']) {
    assert.equal((await ask(url, { 'x-api-key': 'tok', authorization: 'Bearer mine' })).status, 404, url);
  }
  assert.equal((await ask('/api/terminal/run', { authorization: 'Bearer another’s' })).status, 401);
  assert.equal((await ask('/api/terminal/run', { authorization: 'Bearer mine' })).status, 200);
  assert.equal(seen.length, 2);
});

test('which account a chat uses: nobody’s own for a team or for another', async () => {
  const held = new Set();
  const secrets = { has: async (who, s) => held.has(`${s.kind}:${s.name}`), stamp: async (who, s) => (held.has(`${s.kind}:${s.name}`) ? 'then' : ''), read: async (who, s) => `${s.kind}-key` };
  let allow = true;
  const db = { as: async (who, work) => work({ query: async () => ({ rows: [{ on: allow }] }) }) };
  const { pick } = createAccounts({ db, secrets });
  const who = { org: 'o', user: 'u' }, claude = (more) => pick({ who, agent: 'claude', ...more });

  assert.equal((await claude({ signedIn: true })).kind, 'signin');
  await assert.rejects(claude({}), /Connect your Claude account/);
  await assert.rejects(claude({ signedIn: true, shared: true }), /No team or organisation API key/);

  for (const kind of ['person', 'team', 'org']) held.add(`${kind}:ANTHROPIC_API_KEY`);
  assert.deepEqual(await claude({ team: 't' }), { current: null, kind: 'own-key', label: 'Your API key', keys: { anthropic: 'person-key' }, proxy: {}, allowed: true });
  // a team's workspace takes the team's, never the person's own, sign-in or key
  const { current, ...team } = await claude({ team: 't', shared: true, signedIn: true });
  assert.equal(await current('anthropic'), 'team-key');
  assert.deepEqual(team, { kind: 'team-key', label: 'The team’s API key', keys: {}, proxy: { anthropic: 'team-key' }, allowed: false });
  held.delete('team:ANTHROPIC_API_KEY');
  assert.equal((await claude({ team: 't', shared: true })).kind, 'org-key');

  allow = false;
  held.clear();
  await assert.rejects(claude({ signedIn: true }), /switched off/);
});

test('a request to a model through a shared key is counted here, with the chat it says it is from', async (t) => {
  const provider = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'm1', model: 'claude-sonnet-5-6', usage: { input_tokens: 4, output_tokens: 2 } })); }).listen(0, '127.0.0.1');
  await new Promise((ok) => provider.once('listening', ok));
  t.after(() => provider.close());
  const at = `http://127.0.0.1:${provider.address().port}`, used = [];
  const back = createBack({ token: 'tok', keys: { anthropic: 'real-key' }, mine: async () => true, self: () => at, upstream: { anthropic: at }, spent: (u) => used.push(u) });
  for (const url of ['/model/anthropic/v1/messages', '/model/anthropic/v1/messages/count_tokens']) {
    const r = await back({ method: 'POST', url, headers: { 'x-api-key': 'tok', 'x-claude-code-session-id': 's1' }, body: Buffer.from('{"model":"asked"}'), signal: new AbortController().signal });
    for await (const part of r.body) assert.ok(part.length);
  }
  assert.equal(used.length, 1);
  assert.deepEqual([used[0].model, used[0].input, used[0].output, used[0].session], ['claude-sonnet-5-6', 4, 2, 's1']);
});

// a taken-over workspace: it holds its own key, and sends what it likes
async function hostile(t, sends) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bad-')), socket = path.join(root, 's'), key = 'k'.repeat(64);
  const server = net.createServer((c) => {
    let step = 0, theirs;
    c.on('error', () => {}).setEncoding('utf8').on('data', (d) => {
      for (const m of d.split('\n').filter(Boolean).map((l) => JSON.parse(l))) {
        if (step === 0) { theirs = m.nonce; step = 1; c.write(`${JSON.stringify({ proof: prove(key, 'runner', theirs, 'x') })}\n`); }
        else if (step === 1) { step = 2; c.write('{"ready":{"url":"http://127.0.0.1:1"}}\n'); }
        else for (const reply of sends(m)) c.write(`${reply.map((r) => JSON.stringify(r)).join('\n')}\n`);
      }
    });
    c.write('{"nonce":"x"}\n');
  });
  await new Promise((ok) => server.listen(socket, ok));
  t.after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return (back) => openPipe({ connect: async () => net.connect(socket), key, back });
}

test('output that arrives after the process has ended is ignored', async (t) => {
  const open = await hostile(t, (m) => (m.spawn ? [[{ spawned: {} }, { exit: 0 }, { out: 'eA==' }, { err: 'eA==' }]] : []));
  const pipe = await open();
  const child = pipe.spawn({ cmd: 'claude' });
  child.stdout.resume();
  assert.equal(await new Promise((ok) => child.on('exit', ok)), 0);
  pipe.close();
});

test('a request is answered once, however often the workspace says it was sent', async (t) => {
  const open = await hostile(t, (m) => (m.spawn ? [[{ spawned: {} }, { req: 1, method: 'POST', url: '/x', headers: {} }, { sent: 1 }, { sent: 1 }, { sent: 1 }]] : []));
  let asked = 0;
  const pipe = await open(async () => { asked++; await new Promise((ok) => setTimeout(ok, 100)); return { status: 200 }; });
  pipe.spawn({ cmd: 'claude' });
  await new Promise((ok) => setTimeout(ok, 200));
  assert.equal(asked, 1);
  pipe.close();
});

test('an answer that cannot be a response ends the connection', async (t) => {
  const open = await hostile(t, (m) => (m.http ? [[{ head: m.http, status: 100, headers: {} }]] : []));
  const pipe = await open();
  await assert.rejects(pipe.fetch('http://there/'), /unreadable/);
  assert.ok(pipe.closed);
});
