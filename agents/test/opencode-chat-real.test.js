// The real OpenCode's chat features against a pretend API and a pretend MCP server. Skipped unless a downloaded OpenCode is named:
// OPENCODE_DIR=~/.local/share/homebot/opencode node --test test/opencode-chat-real.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHub } from '../hub.js';
import { opencodeProvider } from '../opencode.js';
import { createOpencode } from '../opencode-server.js';
import { usageHistory } from '../usage-history.js';

// one tool, `ask`, which asks the person: for a name, or (once the file `url` exists) to open a link
const MCP = `
import fs from 'node:fs'; import readline from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
let call;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') out({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 't', version: '1' } } });
  else if (m.method === 'tools/list') out({ id: m.id, result: { tools: [{ name: 'ask', description: 'asks', inputSchema: { type: 'object', properties: {} } }] } });
  else if (m.method === 'tools/call') { call = m.id; out({ id: 'e', method: 'elicitation/create', params: fs.existsSync(process.argv[2])
    ? { mode: 'url', message: 'Please sign in', url: 'https://example.com/login', elicitationId: 'e1' }
    : { message: 'Who are you?', requestedSchema: { type: 'object', properties: { name: { type: 'string', title: 'Name' }, age: { type: 'integer' } }, required: ['name'] } } }); }
  else if (m.id === 'e') out({ id: call, result: { content: [{ type: 'text', text: 'got ' + JSON.stringify(m.result || m.error) }] } });
  else if (m.id !== undefined) out({ id: m.id, result: {} });
});`;
// what OpenCode asks of a summary: its sections, filled in
const SUMMARY = ['Objective', 'Requirements', 'Decisions', 'Work State', 'Next Move', 'Relevant Files', 'Important Context']
  .map((h) => `## ${h}\n${h === 'Work State' ? '### Completed\n- (none)\n\n### Active\n- (none)\n\n### Blocked\n- (none)' : '- (none)'}`).join('\n\n');

const CALLS = {
  askme: ['question', { questions: [{ question: 'Red or blue?', header: 'Colour', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }] }] }],
  askmcp: ['execute', { code: 'return await tools.t.ask({})' }],
  spawnchild: ['subagent', { agent: 'general', description: 'child job', prompt: 'childrun' }],
  childrun: ['shell', { command: 'touch kid.txt' }],
};
let calls = 0, summary = SUMMARY;
const sent = []; // every request made with tools
const model = () => http.createServer(async (req, res) => {
  if (req.method !== 'POST') return res.writeHead(404).end();
  let body = ''; for await (const c of req) body += c;
  const b = JSON.parse(body || '{}'), last = b.messages.at(-1);
  if (b.tools?.length) sent.push(b);
  const said = JSON.stringify(b.messages.findLast((m) => m.role === 'user')?.content || '');
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: b.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  const end = (finish) => { send({}, finish); res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: b.model, choices: [], usage: { prompt_tokens: 1200, completion_tokens: 30, total_tokens: 1230 } })}\n\n`); res.end('data: [DONE]\n\n'); };
  if (/summarize the conversation above|required summary template/.test(JSON.stringify(last.content))) { send({ content: summary }); return end('stop'); }
  const call = b.tools?.length && last.role === 'user' && Object.entries(CALLS).find(([k]) => said.includes(k))?.[1];
  if (call) { send({ tool_calls: [{ index: 0, id: `call_${++calls}`, type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }] }); return end('tool_calls'); }
  send({ content: 'All ' }); send({ content: 'done.' }); end('stop');
});

test('with the real OpenCode: questions, commands, skills, subagents, compact, fork and MCP', { skip: !process.env.OPENCODE_DIR && 'set OPENCODE_DIR to a downloaded OpenCode', timeout: 120_000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-real-')), cwd = path.join(home, 'project'), config = path.join(home, '.config/opencode'), urlFlag = path.join(home, 'url');
  for (const dir of [cwd, path.join(config, 'commands'), path.join(config, 'skills/shout')]) fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', cwd]);
  fs.writeFileSync(path.join(home, 'mcp.mjs'), MCP);
  fs.writeFileSync(path.join(config, 'commands/greet.md'), '---\ndescription: Say hello\n---\nSay hello to $ARGUMENTS please.\n');
  fs.writeFileSync(path.join(config, 'skills/shout/SKILL.md'), '---\nname: shout\ndescription: Shouting\n---\nAlways shout.\n');
  const api = model();
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  fs.writeFileSync(path.join(config, 'opencode.json'), JSON.stringify({ model: 'acme/m1', mcp: { servers: { t: { type: 'local', command: [process.execPath, path.join(home, 'mcp.mjs'), urlFlag] } } },
    providers: { acme: { name: 'Acme', package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: `http://127.0.0.1:${api.address().port}/v1`, apiKey: 'CONFIGSECRET99' },
      models: { m1: { name: 'M One', limit: { context: 100000, output: 4000 } } } } } }));
  const oc = createOpencode({ home, dir: path.resolve(process.env.OPENCODE_DIR), env: { PATH: process.env.PATH, HOME: home } });
  const hub = createHub({ opencode: opencodeProvider(oc, { settle: 3000 }) }, { uploads: path.join(home, 'uploads'), cacheMs: 0 });
  t.after(async () => { hub.close(); await oc.close(); api.close(); fs.rmSync(home, { recursive: true, force: true }); });

  let id, view;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const snapshot = async (chat = id) => { let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))(); return snap; };
  const until = async (ready) => {
    for (let i = 0; i < 600; i++) { await sleep(50); view = await snapshot(); if (ready(view)) return view; }
    assert.fail(`gave up: ${JSON.stringify(view).slice(-600)}`);
  };
  const idle = () => until((v) => v.state === 'idle' && !v.asks.length);
  const say = async (text) => { await hub.send(id, text, 'auto'); await sleep(200); return idle(); };
  const asked = () => until((v) => v.asks.length).then((v) => v.asks[0]);
  const output = () => view.items.findLast((i) => i.kind === 'tool').output;

  id = await hub.create({ provider: 'opencode', cwd, text: 'askme', mode: 'auto' });
  let ask = await asked();
  assert.equal(ask.questions[0].question, 'Red or blue?');
  hub.answer(id, ask.id, { decision: 'allow', answers: { [ask.questions[0].key]: ['Blue'] } });
  await idle();
  assert.match(output(), /Blue/);

  const catalog = await hub.catalog('opencode', cwd);
  assert.ok(['/compact', '/greet', '/shout'].every((n) => catalog.commands.some((c) => c.name === n)));
  assert.equal((await say('/greet Bob')).items.findLast((i) => i.kind === 'user').text, 'Say hello to Bob please.');
  await say('/shout now');
  assert.match(JSON.stringify(sent.at(-1).messages.at(-1)), /Always shout/);

  await hub.send(id, 'askmcp', 'auto');
  ask = await asked();
  assert.equal(ask.message, 't: Who are you?');
  assert.deepEqual(ask.questions.map((q) => [q.key, !!q.optional]), [['name', false], ['age', true]]);
  hub.answer(id, ask.id, { decision: 'allow', answers: { name: ['Bo'] } });
  await idle();
  assert.match(output(), /accept.*Bo/);
  fs.writeFileSync(urlFlag, '1');
  await hub.send(id, 'askmcp again', 'auto');
  ask = await asked();
  assert.equal(ask.questions[0].link, 'https://example.com/login');
  hub.answer(id, ask.id, { decision: 'allow', answers: { [ask.questions[0].key]: ['Done'] } });
  await idle();
  assert.match(output(), /accept/);

  await hub.send(id, 'spawnchild', 'auto');
  await until((v) => v.state === 'idle' && v.items.some((i) => i.agent && i.status === 'ok'));
  const agent = view.items.find((i) => i.agent);
  assert.deepEqual([agent.summary, agent.output], ['child job', 'All done.']);
  assert.deepEqual((await hub.inside(id, agent.id)).map((i) => i.kind), ['tool', 'assistant']);
  assert.ok(fs.existsSync(path.join(cwd, 'kid.txt')));

  assert.equal((await hub.control(id, 'context')).max, 100000);
  await hub.control(id, 'compact');
  await sleep(200); await idle();
  assert.equal(view.items.at(-1).text, 'Conversation compacted');
  summary = 'not in that format';
  await say('/compact');
  assert.match(view.items.at(-1).text, /^Could not compact: /);

  // token history from the real stats: each reply is 1230 tokens, and a model without a price has no known cost
  const used = async () => (await usageHistory(7, fs.mkdtempSync(path.join(home, 'h-')), oc)).days.reduce((n, d) => n + d.opencode, 0);
  const [today] = (await usageHistory(7, fs.mkdtempSync(path.join(home, 'h-')), oc)).days;
  assert.ok(today.opencode >= 1230 && today.unpriced && !today.cost, JSON.stringify(today));
  const before = await used();

  const users = view.items.filter((i) => i.kind === 'user');
  const forked = await hub.fork(id, users[1].id);
  const copy = (await snapshot(forked)).items.filter((i) => i.kind === 'user');
  assert.deepEqual(copy.map((i) => i.text), [users[0].text]);
  assert.equal(await used(), before, 'a fork’s copied messages are counted once');
  await hub.send(forked, 'carry on', 'ask');
  await sleep(200);
  await until(() => true);
  assert.equal(await hub.fork(id, users[0].id), '');

  const [server] = await hub.control(id, 'mcp');
  assert.deepEqual([server.name, server.status], ['t', 'connected']);
  await hub.control(id, 'mcpToggle', { name: 't', enabled: false });
  assert.equal((await hub.control(id, 'mcp'))[0].status, 'disabled');
  await hub.control(id, 'mcpReconnect', { name: 't' });
  assert.equal((await hub.control(id, 'mcp'))[0].status, 'connected');

  // the server stops while something is being asked
  await say('hello');
  await hub.send(id, 'askme once more', 'auto');
  await asked();
  await oc.restart();
  await until((v) => v.state === 'idle' && !v.asks.length);
  assert.equal(view.items.filter((i) => i.kind === 'note' && /not found/i.test(i.text)).length, 0);
});
