// A board ticket run on the real OpenCode against a pretend OpenAI-compatible API. Skipped unless a downloaded OpenCode is named:
// OPENCODE_DIR=~/.local/share/homebot/opencode node --test test/opencode-steps-real.test.js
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
import { createWorkspace } from '../workspace.js';
import { createTasks, DEFAULT } from '../tasks.js';
import { mcpBridge, writeBridge } from '../homebot-tools.js';

const KEY = 'service-key-SECRET-0123456789';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = (notes) => ['homebot_ticket_report', { notes }];
// what the pretend model calls in each step's chat, one after the other
const STEPS = {
  Plan: [['shell', { command: 'touch plan.txt' }], report('The plan.')],
  Implement: [['write', { path: 'made.txt', content: 'x\n' }], ['shell', { command: 'git push origin main' }], ['homebot_terminal_run', { command: 'git push origin main' }],
    ['subagent', { agent: 'general', description: 'child', prompt: 'childjob' }], report('Built.')],
  Review: [['shell', { command: 'cat made.txt' }], report('Ready.')],
  Publish: [report('Published.')],
  childjob: [['shell', { command: 'git push origin main' }]],
};

test('with the real OpenCode: a ticket runs Plan to Publish in Auto, denies and blocked tools hold, and a provider’s refusal fails the step', { skip: !process.env.OPENCODE_DIR && 'set OPENCODE_DIR to a downloaded OpenCode', timeout: 180_000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-steps-')), cwd = path.join(home, 'project'), config = path.join(home, '.config/opencode');
  fs.mkdirSync(cwd); fs.mkdirSync(config, { recursive: true });
  execFileSync('git', ['init', '-q', cwd]);
  process.env.TMUX_TMPDIR = home; delete process.env.TMUX; delete process.env.TMUXLAB_SOCKET;
  let refuse = null; // [status, message] while the provider refuses
  const offered = [], results = []; // [step, tools offered]; [step, what a tool answered]
  let calls = 0;
  const api = http.createServer(async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(404).end();
    let body = ''; for await (const c of req) body += c;
    const b = JSON.parse(body || '{}');
    if (refuse) { res.writeHead(refuse[0], { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: refuse[1], ...(refuse[0] === 429 ? { type: 'insufficient_quota', code: 'insufficient_quota' } : {}) } })); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: b.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    const end = (finish) => { send({}, finish); res.end('data: [DONE]\n\n'); };
    const at = b.messages.findLastIndex((m) => m.role === 'user'), said = JSON.stringify(b.messages[at]?.content || '');
    const step = said.includes('childjob') && !said.includes('step of ticket') ? 'childjob' : Object.keys(STEPS).find((k) => said.includes(`You are the \\"${k}\\" step`));
    const done = b.messages.slice(at + 1).filter((m) => m.role === 'tool');
    if (b.tools?.length && step) {
      offered.push([step, b.tools.map((x) => x.function.name)]);
      if (done.length) results.push([step, JSON.stringify(done.at(-1).content)]);
      const call = STEPS[step][done.length];
      if (call) { send({ tool_calls: [{ index: 0, id: `call_${++calls}`, type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }] }); return end('tool_calls'); }
    }
    send({ content: 'All done.' }); end('stop');
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const settings = { baseURL: `http://127.0.0.1:${api.address().port}/v1`, apiKey: 'CONFIGSECRET99' };
  fs.writeFileSync(path.join(config, 'opencode.json'), JSON.stringify({ model: 'acme/m1', permissions: [{ action: 'shell', resource: 'git push *', effect: 'deny' }, { action: 'shell', resource: 'touch *', effect: 'ask' }],
    providers: { acme: { name: 'Acme', package: '@opencode/ai/providers/openai-compatible', settings, models: { m1: { name: 'M One' } } } } }));

  let hub, tasks;
  const proxy = { keyed: (k) => hub.keyed(k), terminal: (...a) => hub.terminal(...a), ui: (...a) => hub.ui(...a), chatOf: (x) => hub.chatOf(x), appTool: (...a) => hub.appTool(...a) };
  const service = createServer({ hub: proxy, workspace: {}, tasks: { tool: (...a) => tasks.tool(...a), owns: () => false }, key: KEY, poll: 500 });
  await new Promise((r) => service.listen(0, '127.0.0.1', r));
  const bridge = writeBridge(path.join(home, '.config/homebot/opencode-bridge'), { url: `http://127.0.0.1:${service.address().port}` });
  const oc = createOpencode({ home, dir: path.resolve(process.env.OPENCODE_DIR), env: { PATH: process.env.PATH, HOME: home }, bridge });
  hub = createHub({ opencode: opencodeProvider(oc, { settle: 3000 }) }, { uploads: path.join(home, 'uploads'), cacheMs: 0, bridge: mcpBridge('http://unused') });
  const asked = [];
  oc.subscribe((e) => { if (e.type === 'permission.asked' || e.type === 'form.created') asked.push(e); });
  t.after(async () => {
    hub.close(); await oc.close(); api.close(); service.closeAllConnections(); service.close();
    try { execFileSync('tmux', ['kill-server'], { stdio: 'ignore' }); } catch {}
    fs.rmSync(home, { recursive: true, force: true });
  });
  const workspace = createWorkspace({ hub, file: path.join(home, 'w.json'), every: 0 });
  workspace.saveProjects([{ id: 'p', label: 'P', cwd }]);
  tasks = createTasks({ workspace, hub, apps: { runTask: async () => ({ run: 'r' }) }, addWorktree: async () => cwd, file: path.join(home, 'tasks.json'), homebot: 'http://gw', key: 'k'.repeat(20) });
  const workflow = (model = '') => tasks.saveWorkflow({ ...DEFAULT, nodes: DEFAULT.nodes.map((n) => ({ ...n, provider: 'opencode', model, questions: false, ...(n.id === 'implement' ? { block: ['webfetch'] } : {}) })) });

  async function step(ticket, id) {
    await tasks.start(ticket, id);
    for (let i = 0; i < 1200; i++) {
      const s = await tasks.status(ticket, id);
      assert.equal(tasks.detail(ticket).needs, false, 'never waits for you');
      if (['done', 'failed'].includes(s.state)) return s;
      await sleep(50);
    }
    assert.fail(`${id} did not end`);
  }
  const add = async (title) => { const x = await tasks.add({ project: 'p', title, text: '' }); await tasks.move(x.id, 'planning'); return x.id; };

  workflow();
  const good = await add('Whole run');
  for (const id of ['plan', 'implement', 'review', 'publish']) {
    const s = await step(good, id);
    assert.equal(s.state, 'done', `${id}: ${s.line}`);
  }
  assert.equal(tasks.detail(good).state, 'done');
  assert.deepEqual(asked, [], 'nothing was asked, though the config says to ask before touch');
  assert.ok(fs.existsSync(path.join(cwd, 'plan.txt')) && fs.existsSync(path.join(cwd, 'made.txt')));
  const answers = (step) => results.filter(([s]) => s === step).map(([, r]) => r);
  const [, push, terminal] = answers('Implement');
  assert.match(push, /denied|permission/i);
  assert.match(terminal, /settings deny/);
  assert.match(answers('childjob')[0], /denied|permission/i);
  for (const step of ['Implement', 'childjob']) for (const [, tools] of offered.filter(([s]) => s === step)) assert.ok(!tools.includes('webfetch'), `${step} is offered webfetch`);
  assert.ok(offered.find(([s]) => s === 'Implement')[1].includes('homebot_ticket_report'));
  assert.ok(offered.find(([s]) => s === 'Plan')[1].includes('webfetch'));

  for (const [status, message, why] of [[401, 'Incorrect API key provided: CONFIGSECRET99', /refused the key/], [429, 'You exceeded your current quota', /quota or spending limit/], [404, 'The model does not exist', /check the model/]]) {
    refuse = [status, message];
    const id = await add(`Refused ${status}`);
    const failed = await step(id, 'plan');
    assert.equal(failed.state, 'failed', String(status));
    assert.match(failed.line, why);
    assert.doesNotMatch(JSON.stringify(tasks.detail(id)), /CONFIGSECRET/);
    refuse = null;
    await tasks.resume(id);
    assert.equal((await step(id, 'plan')).state, 'done', `continue after ${status}`);
  }
  for (const model of ['acme/gone', 'gone/m1']) {
    workflow(model);
    const id = await add(`Missing ${model}`);
    const failed = await step(id, 'plan');
    assert.equal(failed.state, 'failed', model);
    assert.match(failed.line, /not set up any more/);
  }
});
