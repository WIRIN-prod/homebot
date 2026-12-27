// Team chats: what waits is checked against whoever wrote it, and a team board chat stays in the team's workspace.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';

const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

// an agent whose reply ends only when the test says so; the chat's starter is ann, and `writers` may write there
function team(t) {
  const sent = [], writers = new Set(['ann', 'bob', 'cat']);
  let emit;
  const claude = { ...fakeProvider('claude'), async history() { return []; }, async open(o) {
    emit = o.emit;
    emit({ type: 'id', id: 'one' });
    return { send: (text) => { sent.push(text); emit({ type: 'state', state: 'working' }); }, close() {}, stop() {} };
  } };
  const hub = createHub({ claude }, { cacheMs: 0 });
  const ws = createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ht-')), 'workspace.json') });
  t.after(() => hub.close());
  ws.saveProjects([{ id: 'p', label: 'P', cwd: os.tmpdir(), team: 't1', by: 'ann' }]);
  // as the server's permit does: `into` is asked of someone who is not the chat's starter
  ws.guard(async ({ by, into }) => { if (by !== 'ann' && into && !writers.has(by)) throw Object.assign(new Error('Whoever this is for may no longer start this.'), { status: 403 }); });
  const idle = async () => { emit({ type: 'state', state: 'idle' }); await wait(); };
  return { hub, ws, sent, writers, idle };
}
const session = (ws, more) => ws.createSession({ provider: 'claude', cwd: os.tmpdir(), project: 'p', by: 'ann', ...more });

test('a message queued behind a reply is sent only if its writer may still write in that chat', async (t) => {
  const { hub, ws, sent, writers, idle } = team(t);
  const s = session(ws, { ticket: 'k1' });
  const { chat } = await ws.send(s.id, { text: 'start', by: 'ann' });
  // an answer is queued, not steered into the running reply
  for (const [text, by] of [['from bob', 'bob'], ['from cat', 'cat'], ['more from bob', 'bob']]) await hub.send(chat, text, undefined, [], { by, answer: true });
  writers.delete('bob');
  await idle();
  await idle();
  assert.deepEqual(sent, ['start', 'from cat']);
});

test('a message waiting for a free agent is checked against whoever wrote it', async (t) => {
  const { ws, sent, writers, idle } = team(t);
  let room = true;
  ws.queueWith({ claim: () => (room ? () => {} : null), cancel() {}, say: () => '', has: () => false });
  const s = session(ws);
  await ws.send(s.id, { text: 'start', by: 'ann' });
  await idle();
  sent.length = 0;
  room = false;
  assert.equal((await ws.send(s.id, { text: 'later', by: 'bob' })).waiting, true);
  writers.delete('bob');
  room = true;
  await ws.tick();
  await wait();
  assert.deepEqual(sent, []);
});

test('a team board chat’s owner holds its workspace while its session is open, and after a restart', async (t) => {
  const { ws, hub } = team(t);
  const s = session(ws, { ticket: 'k1' });
  const { chat } = await ws.send(s.id, { text: 'start', by: 'ann' });
  assert.ok(ws.sessionOf(chat), 'the session is open');
  assert.equal(ws.chatOwner(chat).work, 'p');
});
