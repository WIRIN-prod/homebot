import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import { createHub } from '../hub.js';
import { codexProvider, lines, rpc } from '../codex.js';
import { codexServer } from './codex-worker.js';

test('a Codex turn that fails says why, in the chat and in the sidebar line', async (t) => {
  const server = codexServer();
  const hub = createHub({ codex: codexProvider(server) });
  t.after(() => hub.close());
  const id = await hub.create({ provider: 'codex', cwd: os.tmpdir(), text: 'hi', mode: 'ask' });
  server.workers[0].say({ type: 'failure', message: 'Sign in again.' }); server.workers[0].say({ type: 'idle' });
  await new Promise((r) => setTimeout(r, 60));
  let snap; (await hub.subscribe(id, (e) => { snap ||= e; }))();
  assert.deepEqual(snap.items.map((i) => [i.kind, i.text]), [['user', 'hi'], ['note', 'Sign in again.']]);
  assert.equal(hub.state(id).line, 'Sign in again.');
});

test('a line from Codex’s process that cannot be taken is left, and one without end ends the process', async () => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), killed: 0, kill() { this.killed++; } });
  child.stdin.setEncoding('utf8').on('data', (d) => { if (JSON.parse(d).method === 'initialize') child.stdout.write('{"id":1,"result":{}}\n'); });
  const server = rpc(async () => child);
  await server.start();
  server.threads.set('t', { event: (_, p) => p.turn.id, closed() {} });
  child.stdout.write('null\n5\nnot json\n{"method":"turn/started","params":{"threadId":"t"}}\n');
  await new Promise((ok) => setImmediate(ok));
  assert.equal(child.killed, 0);
  const seen = [];
  const other = { stdout: new PassThrough(), kill: () => seen.push('killed') };
  lines(other, (l) => seen.push(l), 10);
  other.stdout.write('ab\ncd');
  other.stdout.write('x'.repeat(20));
  other.stdout.write('\nlater\n');
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(seen, ['ab', 'killed']);
});
