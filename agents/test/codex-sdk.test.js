// Codex chats through its SDK: what the process beside the SDK makes of its events, and what the chat makes of that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { codexProvider } from '../codex.js';
import { codexServer } from './codex-worker.js';

const wait = (ms = 20) => new Promise((ok) => setTimeout(ok, ms));
const total = (input, cached, output) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output });
const count = (all, last) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: all, last_token_usage: last, model_context_window: 1000 } } });

// the real process with a stand-in SDK, which says `turns` one after the other and adds `records` to Codex's own file
function runner(t, turns, records = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-sdk-')), home = path.join(dir, 'home'), sdk = path.join(dir, 'node_modules/@openai/codex-sdk');
  fs.mkdirSync(path.join(home, 'sessions/2027'), { recursive: true }); fs.mkdirSync(sdk, { recursive: true });
  const file = path.join(home, 'sessions/2027/rollout-T1.jsonl');
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  for (const f of ['codex-sdk-runner.js', 'spend.js', 'prices.js', 'check.js']) fs.copyFileSync(new URL(`../${f}`, import.meta.url), path.join(dir, f));
  fs.writeFileSync(path.join(sdk, 'package.json'), '{"name":"@openai/codex-sdk","type":"module","main":"index.js"}');
  fs.writeFileSync(path.join(sdk, 'index.js'), `import fs from 'node:fs';
    const turns = ${JSON.stringify(turns)}, records = ${JSON.stringify(records)};
    const thread = (id) => ({ id, async runStreamed(_, { signal }) { const self = this; return { events: (async function* () {
      self.id = 'T1'; yield { type: 'thread.started', thread_id: 'T1' };
      for (const e of turns.shift()) { if (e === 'hang') await new Promise((_, no) => { const held = setInterval(() => {}, 1000); signal.addEventListener('abort', () => { clearInterval(held); fs.appendFileSync(${JSON.stringify(file)}, records.shift() + '\\n'); no(new Error('aborted')); }); }); else if (e.throw) throw new Error(e.throw); else yield e; }
      if (records.length) fs.appendFileSync(${JSON.stringify(file)}, records.shift() + '\\n');
    })() }; } });
    export class Codex { constructor(o) { process.stdout.write(JSON.stringify({ type: 'options', o: { config: o.configOverrides, key: o.env.HOMEBOT_KEY } }) + '\\n'); } startThread() { return thread(null); } resumeThread(id) { return thread(id); } }`);
  const child = spawn(process.execPath, [path.join(dir, 'codex-sdk-runner.js')], { env: { ...process.env, CODEX_HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  const said = [];
  readline.createInterface({ input: child.stdout }).on('line', (l) => said.push(JSON.parse(l)));
  const until = async (type, n = 1) => { for (let i = 0; i < 500; i++) { const all = said.filter((m) => m.type === type); if (all.length >= n) return all; await wait(10); } throw new Error(`never: ${type}`); };
  return { child, file, said, until, put: (m) => child.stdin.write(`${JSON.stringify(m)}\n`) };
}
const reply = (text) => ({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text } });
const done = { type: 'turn.completed', usage: {} };

test('two turns keep their own replies, though the SDK numbers both from 0, and each counts only what it used', async (t) => {
  const r = runner(t, [[reply('one'), done], [reply('two'), done]], [count(total(100, 40, 10), total(100, 40, 10)), count(total(250, 140, 15), total(150, 100, 5))]);
  r.put({ type: 'start', cwd: '/', mode: 'edits', model: 'm', env: { HOMEBOT_KEY: 'secret' }, configOverrides: ['a="b"'] });
  await r.until('ready');
  for (const n of [1, 2]) { r.put({ type: 'send', text: 'x' }); await r.until('idle', n); }
  const items = await r.until('item', 2);
  assert.deepEqual(items.map((m) => m.item.text), ['one', 'two']);
  assert.notEqual(items[0].item.id, items[1].item.id);
  const rows = (await r.until('usage', 2)).map((m) => m.rows[0]);
  assert.deepEqual(rows.map((u) => [u.model, u.input, u.cacheRead, u.output]), [['m', 60, 40, 10], ['m', 50, 100, 5]]);
  assert.notEqual(rows[0].source, rows[1].source);
  assert.deepEqual((await r.until('context', 2)).at(-1), { type: 'context', used: 155, max: 1000 });
  assert.deepEqual((await r.until('options'))[0].o, { config: ['a="b"'], key: 'secret' });
});

test('a resumed chat does not count again what it used before; a stopped turn counts, also when the chat is closed under it', async (t) => {
  const r = runner(t, [['hang'], ['hang']], [count(total(300, 0, 30), total(100, 0, 10)), count(total(400, 0, 40), total(100, 0, 10))]);
  fs.writeFileSync(r.file, `${JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-x' } })}\n${count(total(200, 0, 20), total(200, 0, 20))}\n`);
  r.put({ type: 'start', id: 'T1', cwd: '/', mode: 'edits' });
  await r.until('context');
  r.put({ type: 'send', text: 'x' }); await r.until('id');
  r.put({ type: 'stop' }); await r.until('idle');
  assert.equal(r.said.filter((m) => m.type === 'stopped').length, 1);
  r.put({ type: 'send', text: 'y' }); await r.until('id', 2);
  const gone = new Promise((ok) => r.child.on('exit', ok));
  r.child.stdin.end();
  assert.equal(await gone, 0, 'it ends by itself');
  assert.deepEqual((await r.until('usage', 2)).map((m) => [m.rows[0].model, m.rows[0].input, m.rows[0].output]), [['gpt-x', 100, 10], ['gpt-x', 100, 10]]);
});

test('a fork counts only its own turn, not what its parent used', async (t) => {
  const r = runner(t, [[reply('one'), done]], [count(total(500, 0, 50), total(100, 0, 10))]);
  r.put({ type: 'start', id: 'T1', cwd: '/', mode: 'edits' }); await r.until('ready');
  fs.writeFileSync(r.file, '');
  r.put({ type: 'send', text: 'x' }); await r.until('idle');
  assert.deepEqual((await r.until('usage')).map((m) => [m.rows[0].input, m.rows[0].output]), [[100, 10]]);
});

test('a command shows while it runs; a failed turn says why, and the usage limit is told apart', async (t) => {
  const run = (status, exit_code) => ({ type: status === 'in_progress' ? 'item.started' : 'item.completed', item: { id: 'item_1', type: 'command_execution', command: 'ls', aggregated_output: '', status, exit_code } });
  const r = runner(t, [[run('in_progress', null), run('failed', 1), { type: 'error', message: 'Sign in again.' }, { throw: 'exited with code 1' }], [{ type: 'turn.failed', error: { message: "You've hit your usage limit." } }]]);
  r.put({ type: 'start', cwd: '/', mode: 'edits' }); await r.until('ready');
  r.put({ type: 'send', text: 'x' }); await r.until('idle');
  assert.deepEqual((await r.until('item', 2)).map((m) => [m.item.status, m.item.exitCode]), [['inProgress', null], ['failed', 1]]);
  assert.equal(r.said.filter((m) => m.type === 'limit').length, 0);
  r.put({ type: 'send', text: 'y' }); await r.until('idle', 2);
  assert.deepEqual((await r.until('failure', 2)).map((m) => m.message), ['Sign in again.', "You've hit your usage limit."]);
  assert.equal(r.said.filter((m) => m.type === 'limit').length, 1);
});

test('your message shows in the chat, and a fork finds it under the id Codex gave it', async () => {
  const user = (id, text) => ({ id: `turn-${id}`, items: [{ type: 'userMessage', id, content: [{ type: 'text', text }] }] });
  const server = codexServer(async (method) => (method === 'thread/read' ? { thread: { turns: [user('a', 'old'), user('b', 'first'), { id: 'c', items: [{ type: 'contextCompaction', id: 'c' }] }, user('d', 'second')] } } : { thread: { id: 'fork' } }));
  const codex = codexProvider(server), events = [];
  const session = await codex.open({ cwd: '/', mode: 'edits', emit: (e) => events.push(e) });
  session.send('first', []); await wait();
  session.send('second', []); await wait();
  const mine = events.filter((e) => e.item?.kind === 'user').map((e) => e.item);
  assert.deepEqual(mine.map((i) => i.text), ['first', 'second']);
  assert.equal(await codex.fork('th', mine[1].id), 'fork');
  assert.equal(server.calls.at(-1)[1].lastTurnId, 'c');
  await codex.fork('th', mine[0].id);
  assert.equal(server.calls.at(-1)[1].lastTurnId, 'turn-a');
  assert.deepEqual([server.asides, server.closed], [2, 2], 'the process that forked lets go of the new thread');
  await assert.rejects(codex.fork('th', 'u:unknown'), /no longer/);
  session.close();
});

test('/compact ends, and lets go of the thread; one that fails says so', async () => {
  let status = 'completed';
  const server = codexServer(async (method, _, s) => { if (method === 'thread/compact/start') setTimeout(() => s.threads.get('th').event('turn/completed', { turn: { status, error: { message: 'No room.' } } }), 5); return {}; });
  const events = [];
  const session = await codexProvider(server).open({ id: 'th', cwd: '/', mode: 'edits', emit: (e) => events.push(e) });
  session.send('/compact', []); await wait(50);
  assert.deepEqual(events.filter((e) => e.type === 'state').map((e) => e.state), ['working', 'idle']);
  assert.deepEqual(server.calls.map(([m]) => m), ['thread/resume', 'thread/compact/start']);
  assert.deepEqual([server.asides, server.closed], [1, 1]);
  status = 'failed';
  await assert.rejects(session.control('compact'), /No room/);
  session.close();
});

test('a first message that Codex cannot start with ends the chat with the reason, not a minute later', async () => {
  const server = codexServer(undefined, { thread: '' }), events = [];
  const session = await codexProvider(server).open({ cwd: '/', mode: 'edits', emit: (e) => events.push(e) });
  session.send('hi', []); await wait();
  server.workers[0].say({ type: 'failure', message: 'Bad settings.' }); server.workers[0].say({ type: 'idle' });
  await wait();
  assert.deepEqual(events.filter((e) => e.type === 'closed'), [{ type: 'closed', error: 'Bad settings.' }]);
});

test('the key of a chat’s tools is not in Codex’s settings, which go on its command line', async () => {
  const server = codexServer();
  (await codexProvider(server).open({ cwd: '/', mode: 'edits', terminal: { script: '/x.js', url: 'u', key: 'top-secret', term: 't' }, emit() {} })).close();
  const [start] = server.put;
  assert.ok(!start.configOverrides.join().includes('top-secret'));
  assert.ok(start.configOverrides.includes('mcp_servers.homebot.env_vars=["HOMEBOT_AGENTS","HOMEBOT_KEY","HOMEBOT_TERM"]'), start.configOverrides.join('\n'));
  assert.equal(start.env.HOMEBOT_KEY, 'top-secret');
});
