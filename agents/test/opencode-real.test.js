// The real OpenCode against a pretend OpenAI-compatible API. Skipped unless a downloaded OpenCode is named:
// OPENCODE_DIR=~/.local/share/homebot/opencode node --test test/opencode-real.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHub } from '../hub.js';
import { opencodeProvider } from '../opencode.js';
import { createOpencodeConfig } from '../opencode-config.js';
import { createOpencode } from '../opencode-server.js';

// the last message of yours picks what the pretend model does
const CALLS = {
  writefile: ['write', { path: 'note.txt', content: 'hello\n' }],
  editfile: ['edit', { path: 'note.txt', oldString: 'hello', newString: 'goodbye' }],
  runpush: ['shell', { command: 'git push origin main' }],
  runtouch: ['shell', { command: 'touch made.txt' }],
  askme: ['question', { questions: [{ question: 'Red or blue?', header: 'Colour', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }] }] }],
  spawnchild: ['subagent', { agent: 'general', description: 'child', prompt: 'runtouch' }],
};
let calls = 0;
const model = () => http.createServer(async (req, res) => {
  if (req.method !== 'POST') return res.writeHead(404).end(); // OpenCode also looks around for a website, for the provider's icon
  let body = ''; for await (const c of req) body += c;
  const b = JSON.parse(body || '{}'), last = b.messages.at(-1);
  const said = JSON.stringify(b.messages.findLast((m) => m.role === 'user')?.content || '');
  if (/breakkey/.test(said)) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${req.headers.authorization.slice(7)}` } })); }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: b.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  const end = (finish) => { send({}, finish); res.end('data: [DONE]\n\n'); };
  if (/hang/.test(said)) return send({ content: 'thinking about it' });
  // a title is asked for without tools
  const call = b.tools?.length && last.role === 'user' && Object.entries(CALLS).find(([k]) => said.includes(k))?.[1];
  if (call) { send({ tool_calls: [{ index: 0, id: `call_${++calls}`, type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }] }); return end('tool_calls'); }
  send({ content: 'All ' }); send({ content: 'done.' }); end('stop');
});

test('with the real OpenCode: edits, asks, denies, stops, and carries on after a restart', { skip: !process.env.OPENCODE_DIR && 'set OPENCODE_DIR to a downloaded OpenCode', timeout: 120_000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-real-')), cwd = path.join(home, 'project'), config = path.join(home, '.config/opencode');
  fs.mkdirSync(cwd); fs.mkdirSync(path.join(config, 'agents'), { recursive: true });
  execFileSync('git', ['init', '-q', cwd]);
  const api = model();
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  fs.writeFileSync(path.join(config, 'opencode.json'), JSON.stringify({ model: 'acme/org/m1', permissions: [{ action: 'shell', resource: 'git push *', effect: 'deny' }],
    providers: { acme: { name: 'Acme', package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: `http://127.0.0.1:${api.address().port}/v1`, apiKey: 'CONFIGSECRET99' }, models: { 'org/m1': { name: 'M One' } } } } }));
  let oc, hub;
  const boot = () => {
    oc = createOpencode({ home, dir: path.resolve(process.env.OPENCODE_DIR), env: { PATH: process.env.PATH, HOME: home } });
    hub = createHub({ opencode: opencodeProvider(oc, { settle: 3000 }) }, { uploads: path.join(home, 'uploads'), cacheMs: 0 });
  };
  t.after(async () => { hub.close(); await oc.close(); api.close(); fs.rmSync(home, { recursive: true, force: true }); });
  boot();

  let id, view, asked = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const snapshot = async () => { let snap; (await hub.subscribe(id, (e) => { snap ||= e; }))(); return snap; };
  // waits for the reply to end, answering what is asked with `decision`
  async function turn(decision = 'allow') {
    asked = [];
    for (let i = 0; i < 600; i++) {
      await sleep(50);
      view = await snapshot();
      for (const ask of view.asks) { asked.push(ask); hub.answer(id, ask.id, { decision, answers: { q0: ['Blue'] } }); }
      if (view.state === 'idle' && !view.asks.length) return view;
    }
    assert.fail('the reply did not end');
  }
  const say = async (text, mode, decision) => { await hub.send(id, text, mode); return turn(decision); };
  const made = (name) => fs.existsSync(path.join(cwd, name));

  id = await hub.create({ provider: 'opencode', cwd, text: 'writefile', mode: 'ask' });
  await turn();
  assert.deepEqual(asked.map((a) => a.title), ['Allow Edit?']);
  assert.equal(fs.readFileSync(path.join(cwd, 'note.txt'), 'utf8'), 'hello\n');
  assert.equal(view.items.at(-1).text, 'All done.');
  await say('editfile', 'edits');
  assert.equal(asked.length, 0, 'Allow edits');
  assert.match(view.items.findLast((i) => i.kind === 'tool').diff, /-hello\n\+goodbye/);

  await say('runtouch', 'ask', 'deny');
  assert.equal(asked.length, 1);
  assert.equal(made('made.txt'), false);
  assert.equal(view.items.at(-1).text, 'All done.', 'the turn goes on after No');

  for (const mode of ['ask', 'edits', 'read', 'auto']) {
    await say('runpush', mode);
    assert.equal(asked.length, 0, `git push is denied in ${mode}, not asked`);
    assert.equal(view.items.findLast((i) => i.kind === 'tool').status, 'error');
  }
  await say('askme', 'ask');
  assert.equal(asked.at(-1).questions[0].question, 'Red or blue?');
  await say('spawnchild', 'ask');
  assert.deepEqual(asked.map((a) => a.title), ['Allow Agent?', 'Allow Bash?'], 'the subagent asks in this chat');
  assert.ok(made('made.txt'));

  await say('breakkey', 'ask');
  assert.match(view.items.at(-1).text, /Incorrect API key provided: \[key\]/);
  assert.doesNotMatch(JSON.stringify(view), /CONFIGSECRET99/);

  await hub.send(id, 'hang', 'ask');
  await sleep(1500);
  hub.stop(id);
  await turn();
  assert.equal(view.items.at(-1).text, 'Stopped');

  const before = view.items;
  hub.close(); await oc.close(); boot(); // the service restarts
  assert.deepEqual((await snapshot()).items.map((i) => [i.id, i.text]), before.map((i) => [i.id, i.text]), 'the history reads the same');
  assert.equal((await hub.list()).chats.filter((c) => c.id === id).length, 1);
  assert.equal((await hub.list()).chats.length, 1, 'the subagent is not a chat');
  await say('carry on', 'ask');
  assert.equal(view.items.at(-1).text, 'All done.');

  // saved in the config editor while the chat is open: the next message has it
  const editor = createOpencodeConfig({ home, env: {} }), got = editor.read('');
  fs.rmSync(path.join(cwd, 'made.txt'));
  editor.save('', got.text.replace('"git push *"', '"touch *"'), got.revision);
  await sleep(2000); // OpenCode rereads changed files within about a second
  await say('runtouch', 'auto');
  assert.equal(made('made.txt'), false);
  assert.equal(view.items.findLast((i) => i.kind === 'tool').status, 'error');
});
