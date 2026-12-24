// Homebot's tools inside the real OpenCode, against a pretend OpenAI-compatible API. Skipped unless a downloaded OpenCode is named:
// OPENCODE_DIR=~/.local/share/homebot/opencode node --test test/opencode-tools-real.test.js
// WAIT_SECONDS=600 also checks that a question left that long is still waited for.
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
import { createServer } from '../server.js';
import { mcpBridge, writeBridge } from '../homebot-tools.js';
import { createHelpers } from '../helpers.js';

const KEY = 'service-key-SECRET-0123456789';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a word in your message picks what the pretend model calls
const CALLS = {
  listtickets: ['homebot_ticket_list', {}],
  showtable: ['homebot_show_table', { columns: ['a'], rows: [[1]] }],
  showform: ['homebot_ask_form', { fields: [{ name: 'n', label: 'Name', type: 'text' }] }],
  runterm: ['homebot_terminal_run', { command: 'echo sum-$((40+2))' }],
  runpush: ['homebot_terminal_run', { command: 'git push origin main' }],
  spawnchild: ['subagent', { agent: 'general', description: 'child', prompt: 'listtickets' }],
  readkey: ['read', null],
  printenv: ['shell', { command: 'env' }],
  getflow: ['homebot_workflow_get', {}],
  touchfile: ['shell', { command: 'touch made-by-shell' }],
  writefile: ['write', { path: 'made-by-write', content: 'x' }],
};

test('with the real OpenCode: Homebot’s tools reach the right chat, and each chat is offered only its own', { skip: !process.env.OPENCODE_DIR && 'set OPENCODE_DIR to a downloaded OpenCode', timeout: 1_200_000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-tools-')), cwd = path.join(home, 'project'), config = path.join(home, '.config/opencode');
  fs.mkdirSync(cwd); fs.mkdirSync(config, { recursive: true });
  execFileSync('git', ['init', '-q', cwd]);
  process.env.TMUX_TMPDIR = home; delete process.env.TMUX; delete process.env.TMUXLAB_SOCKET; // a tmux server of its own
  const offered = new Map(); // your message -> the tools the model was offered
  let calls = 0, keyFile = '';
  const oneShot = []; // what the helpers' question sent
  const api = http.createServer(async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(404).end();
    let body = ''; for await (const c of req) body += c;
    const b = JSON.parse(body || '{}'), last = b.messages.at(-1);
    const said = JSON.stringify(b.messages.findLast((m) => m.role === 'user')?.content || '');
    if (said.includes('Say it is done')) oneShot.push(b);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: b.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    const end = (finish) => { send({}, finish); res.end('data: [DONE]\n\n'); };
    const word = Object.keys(CALLS).find((k) => said.includes(k));
    if (b.tools?.length && word) offered.set(word, b.tools.map((x) => x.function.name));
    if (b.tools?.length && word && last.role === 'user') {
      const [name, args] = CALLS[word];
      send({ tool_calls: [{ index: 0, id: `call_${++calls}`, type: 'function', function: { name, arguments: JSON.stringify(args || { path: keyFile }) } }] });
      return end('tool_calls');
    }
    send({ content: 'All done.' }); end('stop');
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  fs.writeFileSync(path.join(config, 'opencode.json'), JSON.stringify({ model: 'acme/m1', permissions: [{ action: 'shell', resource: 'git push *', effect: 'deny' }],
    providers: { acme: { name: 'Acme', package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: `http://127.0.0.1:${api.address().port}/v1`, apiKey: 'k' }, models: { m1: { name: 'M One' } } } } }));

  const asked = []; // the board's tools: which chat each call came from
  const tasks = { tool: async (chat, name) => { asked.push([chat.key, name]); return `tickets for ${chat.key}`; }, owns: () => false };
  let hub;
  const proxy = { keyed: (k) => hub.keyed(k), terminal: (...a) => hub.terminal(...a), ui: (...a) => hub.ui(...a), chatOf: (x) => hub.chatOf(x), appTool: (...a) => hub.appTool(...a) };
  const service = createServer({ hub: proxy, workspace: {}, tasks, drafts: { tool: async () => 'the workflow' }, key: KEY, poll: 500 });
  await new Promise((r) => service.listen(0, '127.0.0.1', r));
  keyFile = writeBridge(path.join(home, '.config/homebot/opencode-bridge'), { url: `http://127.0.0.1:${service.address().port}` });
  const oc = createOpencode({ home, dir: path.resolve(process.env.OPENCODE_DIR), env: { PATH: process.env.PATH, HOME: home, AGENTS_KEY: KEY }, bridge: keyFile });
  hub = createHub({ opencode: opencodeProvider(oc, { settle: 3000 }) }, { uploads: path.join(home, 'uploads'), cacheMs: 0, bridge: mcpBridge('http://unused') });
  t.after(async () => {
    hub.close(); await oc.close(); api.close(); service.closeAllConnections(); service.close();
    try { execFileSync('tmux', ['kill-server'], { stdio: 'ignore' }); } catch {}
    fs.rmSync(home, { recursive: true, force: true });
  });

  const snapshot = async (id) => { let snap; (await hub.subscribe(id, (e) => { snap ||= e; }))(); return snap; };
  // waits for the reply to end, allowing what is asked
  async function turn(id, { wait = 0 } = {}) {
    const seen = [];
    for (let i = 0; i < 1200; i++) {
      await sleep(50);
      const view = await snapshot(id);
      for (const ask of view.asks) { seen.push(ask); if (wait) { await sleep(wait); wait = 0; assert.equal((await snapshot(id)).asks.length, 1, 'still waiting'); } hub.answer(id, ask.id, { decision: 'allow' }); }
      if (view.state === 'idle' && !view.asks.length) return { ...view, seen };
    }
    assert.fail('the reply did not end');
  }
  const start = async (text, mode = 'ask', more = {}) => { const id = await hub.create({ provider: 'opencode', cwd, text, mode, ...more }); return id; };
  const tool = (view) => view.items.findLast((i) => i.kind === 'tool');

  // two chats in one folder, at once
  const [one, two] = await Promise.all([start('listtickets one'), start('listtickets two')]);
  for (const id of [one, two]) assert.equal(tool(await turn(id)).output, `tickets for ${id}`);
  assert.deepEqual(asked.map((a) => a[0]).sort(), [one, two].sort());
  assert.ok(offered.get('listtickets').includes('homebot_ticket_list'));
  assert.deepEqual(offered.get('listtickets').filter((n) => /homebot_(workflow|ticket_(draft|propose))/.test(n)), []);

  // a subagent's call belongs to the chat that started it
  asked.length = 0;
  await hub.send(one, 'spawnchild', 'ask');
  await turn(one);
  assert.deepEqual(asked, [[one, 'ticket_list']]);

  await hub.send(one, 'showtable', 'ask');
  let view = await turn(one);
  assert.equal(tool(view).ui.tool, 'show_table');
  assert.equal(tool(view).status, 'ok');
  await hub.send(one, 'showform', 'ask');
  view = await turn(one);
  assert.equal(tool(view).ui.tool, 'ask_form');
  assert.equal(tool(view).status, 'ok');

  await hub.send(one, 'runterm', 'ask');
  view = await turn(one, { wait: Number(process.env.WAIT_SECONDS || 3) * 1000 });
  assert.deepEqual(view.seen.map((a) => a.title), ['Run in the terminal?'], 'only Homebot asks');
  assert.match(tool(view).output, /sum-42/);
  await hub.send(one, 'runpush', 'auto');
  assert.match(tool(await turn(one)).output, /settings deny/);

  // stopping the chat ends a call that waits for you
  await hub.send(one, 'runterm', 'ask');
  for (let i = 0; i < 400 && !(await snapshot(one)).asks.length; i++) await sleep(50);
  hub.stop(one);
  view = await turn(one);
  assert.equal(view.items.at(-1).text, 'Stopped');
  assert.notEqual(tool(view).status, 'running');

  await hub.send(one, 'printenv', 'auto');
  const env = tool(await turn(one)).output;
  assert.match(env, /OPENCODE_CONFIG_CONTENT/);
  const chats = path.join(path.dirname(keyFile), 'chats'), keys = fs.readdirSync(chats).map((f) => fs.readFileSync(path.join(chats, f), 'utf8'));
  assert.ok(keys.length && !env.includes(KEY) && !keys.some((k) => env.includes(k)), 'no key in the environment');
  for (const mode of ['ask', 'auto']) {
    await hub.send(one, 'readkey', mode);
    view = await turn(one);
    assert.equal(tool(view).status, 'error', mode);
    assert.equal(view.seen.length, 0, 'denied, not asked');
  }

  for (const [kind, word, own] of [['workflow', 'getflow', ['workflow_get', 'workflow_options', 'workflow_propose']], ['ticket', 'listtickets', ['ticket_draft', 'ticket_propose']]]) {
    offered.clear();
    const id = await start(word, 'auto', { kind });
    await turn(id);
    const got = offered.get(word);
    const ui = ['show_image', 'show_diagram', 'show_table', 'show_chart', 'show_card', 'ask_choice', 'ask_confirm', 'ask_form'];
    const read = kind === 'ticket' ? ['glob', 'grep', 'read'] : [];
    assert.deepEqual([...got].sort(), [...[...own, ...ui].map((n) => `homebot_${n}`), ...read].sort(), `${kind} chat`);
    // a model that calls them all the same gets nowhere
    for (const call of ['touchfile', 'writefile']) {
      await hub.send(id, call, 'auto');
      const view = await turn(id);
      assert.notEqual(tool(view)?.status, 'ok', `${kind} ${call}`);
      assert.equal(view.seen.length, 0, 'refused, not asked');
    }
    assert.deepEqual(['made-by-shell', 'made-by-write'].filter((f) => fs.existsSync(path.join(cwd, f))), [], `${kind} chat changed the folder`);
  }

  // the one-shot helpers, with no Claude here
  const helpers = createHelpers({ opencode: oc, env: {}, home, platform: 'linux' });
  assert.equal(helpers.agent(), 'opencode');
  assert.equal(await helpers.ask('Say it is done.', { model: 'haiku', system: 'Be brief.', timeout: 60_000 }), 'All done.');
  assert.match(JSON.stringify(oneShot.at(-1).messages), /Be brief\./);
  assert.deepEqual((await (await oc.client()).session.list({ limit: 100, order: 'desc' })).data.filter((s) => s.location.directory === home), [], 'no session is left behind');
});
