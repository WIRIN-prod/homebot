import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';
import * as real from '../terminal.js';
import { api } from './via.js';
import fs from 'node:fs';
import path from 'node:path';

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));

test('! runs a command in a folder and reports what it printed and how it ended', async () => {
  assert.deepEqual(await api.shell('echo hi; echo oops >&2; exit 3', os.tmpdir()), { output: 'hi\noops', exit: 3, timedOut: false });
  assert.equal((await api.shell('sleep 5', os.tmpdir(), 200)).timedOut, true);
});

test('the shared terminal runs a command, sees it fail, and stops at a password prompt', async (t) => {
  const runner = !!process.env.HOMEBOT_TEST_RUNNER; // whose runner was started on a tmux socket of its own (runner.test.js)
  if (!runner) process.env.TMUXLAB_SOCKET = `hbt${process.pid}`;
  const mod = runner ? api : await import(`../terminal.js?sock=${process.pid}`);
  t.after(() => { try { import('node:child_process').then((c) => c.execFileSync('tmux', ['-L', process.env.TMUXLAB_SOCKET, 'kill-server'])); } catch {} });
  const ok = await mod.run('hb-test', os.tmpdir(), 'echo hello');
  assert.equal(ok.status, 'done'); assert.equal(ok.exit, 0); assert.match(ok.screen, /hello/);
  assert.equal((await mod.run('hb-test', os.tmpdir(), 'false')).exit, 1);
  const waiting = await mod.run('hb-test', os.tmpdir(), 'read -s -p "[sudo] password for me: " x', 5000);
  assert.equal(waiting.status, 'waiting');
  assert.match(await mod.screen('hb-test'), /password for me/);
  const odd = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-'));
  fs.mkdirSync(path.join(odd, '#{session_name}')); // taken as it is written, not filled in by tmux
  assert.match((await mod.run('hb-odd', path.join(odd, '#{session_name}'), 'pwd')).screen, /#\{session_name\}/);
});

function setup(t) {
  const ran = [];
  const terminal = { NEEDS_YOU: real.NEEDS_YOU, run: async (tid, cwd, command) => { ran.push(command); return { status: 'done', exit: 0, screen: 'ok' }; }, screen: async () => 'screen' };
  const hub = createHub({ claude: fakeProvider('claude'), codex: fakeProvider('codex') }, { idleMs: 60_000, cacheMs: 0, terminal });
  const ws = createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tm-')), 'workspace.json') });
  t.after(() => hub.close());
  return { hub, ws, ran };
}

test('the agent’s terminal commands follow the chat’s permission mode; sudo always asks', async (t) => {
  const env = setup(t);
  const { hub, ran } = env;
  const open = async (mode) => {
    const s = env.ws.createSession({ provider: 'claude', cwd: os.tmpdir(), mode });
    const { chat } = await env.ws.send(s.id, { text: 'hello' });
    await wait();
    let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))();
    return { chat, tid: hub.terminalId(chat) };
  };
  const auto = await open('auto');
  assert.match(await hub.terminal(auto.tid, 'run', { command: 'ls' }), /ok\n\[exit 0\]/);
  assert.deepEqual(ran, ['ls']);

  const pending = hub.terminal(auto.tid, 'run', { command: 'sudo apt update' });
  await wait();
  const ask = (await new Promise((r) => hub.subscribe(auto.chat, (e) => e.type === 'snapshot' && r(e)))).asks[0];
  assert.equal(ask.detail, 'sudo apt update');
  hub.answer(auto.chat, ask.id, { decision: 'deny' });
  assert.equal(await pending, 'The user said no.');
  assert.deepEqual(ran, ['ls']);

  const readonly = await open('read');
  assert.match(await hub.terminal(readonly.tid, 'run', { command: 'ls' }), /read-only/);
});
