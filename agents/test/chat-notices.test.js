// A finished chat and a question each give the page one notice, with the chat's link.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { createNotices } from '../notices.js';
import { fakeProvider } from '../fake.js';

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
async function setup(t, more = {}) {
  const fake = fakeProvider('claude'), notices = createNotices();
  let agent;
  const hub = createHub({ claude: { ...fake, open: async (o) => { agent = o; return fake.open(o); } } }, { cacheMs: 0 });
  const ws = createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'told-')), 'workspace.json'), notices, every: 0 });
  t.after(() => hub.close());
  const { id } = ws.createSession({ provider: 'claude', cwd: os.tmpdir(), name: 'planner', ...more });
  const say = async (text) => { const r = await ws.send(id, { text }); await wait(); return r; };
  return { hub, ws, id, say, agent: () => agent, told: () => notices.list().map(({ kind, title, text, url, session }) => ({ kind, title, text, url, session })) };
}

test('a finished chat gives one notice, also when it is open on a screen', async (t) => {
  const { hub, id, say, told } = await setup(t);
  const { chat } = await say('hello');
  const done = { kind: 'done', title: 'Done: planner', text: 'You said: hello', url: `/?s=${id}`, session: id };
  assert.deepEqual(told(), [done]);
  t.after(await hub.subscribe(chat, () => {}));
  await say('again');
  assert.deepEqual(told(), [done, { ...done, text: 'You said: again' }]);
});

test('a question gives one notice, and so does the answer it leads to', async (t) => {
  const { hub, ws, id, say, told } = await setup(t);
  const { chat } = await say('which colour');
  const asks = { kind: 'blocked', title: 'Needs you: planner', text: 'Red or blue?', url: `/?s=${id}`, session: id };
  assert.deepEqual(told(), [asks]);
  hub.answer(chat, ws.view().sessions[0].ask.id, { decision: 'allow', answers: { q: ['Red'] } });
  await wait();
  assert.deepEqual(told().map((n) => [n.kind, n.text]), [['blocked', 'Red or blue?'], ['done', 'You chose Red.']]);
});

test('two requests at once are one notice; one after the other are two', async (t) => {
  const { hub, ws, say, agent, told } = await setup(t);
  const { chat } = await say('hello');
  const ask = (detail) => { agent().ask({ kind: 'permission', title: 'Allow Bash?', detail }); };
  const answer = async () => { hub.answer(chat, ws.view().sessions[0].ask.id, { decision: 'allow' }); await wait(20); };
  const asked = () => told().filter((n) => n.kind === 'blocked').map((n) => n.text);
  ask('one'); ask('two');
  assert.deepEqual(asked(), ['one']);
  await answer(); await answer();
  ask('three');
  assert.deepEqual(asked(), ['one', 'three']);
});

test('an agent that dies while working is told, with the reason; one that dies at rest is not', async (t) => {
  const { say, agent, told } = await setup(t);
  await say('hello');
  agent().emit({ type: 'closed', error: 'It crashed.' });
  assert.equal(told().length, 1);
  await say('again');
  agent().emit({ type: 'state', state: 'working' });
  agent().emit({ type: 'closed', error: 'It crashed.' });
  assert.deepEqual(told().slice(2).map((n) => [n.kind, n.text]), [['done', 'It crashed.']]);
});

test("a ticket's step and a side chat give no notice of their own", async (t) => {
  const step = await setup(t, { ticket: 't_1' });
  await step.say('hello');
  assert.deepEqual(step.told(), []);
  const main = await setup(t);
  await main.say('hello');
  const side = await main.ws.fork(main.id, { side: true });
  await main.ws.send(side.id, { text: 'aside' });
  await wait();
  assert.equal(main.told().length, 1);
});
