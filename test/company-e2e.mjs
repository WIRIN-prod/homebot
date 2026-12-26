// A company on one Homebot, from its first account to somebody leaving, through the stage's Caddy in a real browser:
// the real agent service, real workspaces and app containers, the real Claude Code, asked by a stand-in model that
// does what each message says, and a stand-in for Prefect. Nothing calls a model provider or costs anything.
// Run it with: test/stage.sh up && test/stage.sh company
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright-core';
import { receiver } from '../agents/test/receiver.js';
import { escapeScript, HOMEBOT_PORTS, hostAddresses } from './escapes.mjs';

const env = process.env;
assert.match(env.HOMEBOT_WORKSPACE_PREFIX || '', /stage/, 'run me with test/stage.sh company, never against a live Homebot');
assert.match(env.HOMEBOT_APP_PREFIX || '', /stage/);
const HOME = 'https://localhost:18444', STAGE = env.STAGE_DIR || '/tmp/homebot-stage', DIR = `${STAGE}/company`, SHOTS = env.SHOTS || STAGE;
const PASSWORD = 'stage-passphrase-0123', ASK_KEY = 'stage-ask-key-0123456789', MODEL_KEY = 'sk-standin-the-organisations-real-key';
const SIZES = { desktop: { viewport: { width: 1400, height: 900 } }, phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } };
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const listen = (handler) => new Promise((ok) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => ok({ server: s, url: `http://127.0.0.1:${s.address().port}` })); });
const read = (req) => new Promise((ok) => { let raw = ''; req.on('data', (d) => { raw += d; }).on('end', () => ok(raw)); });

// ---- the stand-in model: a message that says PLAN:[[tool, input], …]END has those tools called in turn ----

const modelKeys = [];
const model = await listen(async (req, res) => {
  const raw = await read(req);
  const json = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.url.startsWith('/v1/messages/count_tokens')) return json({ input_tokens: 1 });
  if (!req.url.startsWith('/v1/messages')) return json({ data: [{ id: 'claude-sonnet-4-5', type: 'model', display_name: 'Stand-in' }], has_more: false });
  modelKeys.push(req.headers['x-api-key']);
  const body = JSON.parse(raw);
  const usage = { input_tokens: 900, output_tokens: 200 };
  // Claude's own check of a command in Auto asks a model too: let it pass, so the workspace's walls are what is tried
  const checking = JSON.stringify(body.system || '').includes('security monitor');
  const blocks = (m) => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content);
  let plan = [], done = 0, last = '', looked = false;
  for (const m of body.messages) {
    if (m.role !== 'user') continue;
    for (const c of blocks(m)) {
      if (c.type === 'tool_result' && c.tool_use_id.startsWith('toolu_find')) { looked = true; continue; }
      if (c.type === 'tool_result') { done++; looked = false; last = [c.content].flat().map((x) => x?.text ?? x ?? '').join('\n'); continue; }
      const found = c.type === 'text' && [...c.text.matchAll(/PLAN:(\[[\s\S]*?\])END/g)].at(-1);
      // other requests of Claude's own quote a conversation, escaped: those are not told anything
      if (found) try { plan = JSON.parse(found[1]); done = 0; last = ''; } catch {}
    }
  }
  const [name, args] = plan[done] || [];
  const offered = (n) => !checking && body.tools?.find((t) => t.name === n);
  // Claude Code holds back most tools until they are looked up, with a real model too
  const find = name && !looked && !offered(name) && offered('ToolSearch');
  const tool = find || (name && offered(name));
  const input = find ? { query: `select:${name}` } : args;
  const text = checking ? '<severity>0</severity>' : name && !tool ? `no tool called ${name}; there are ${(body.tools || []).map((t) => t.name).join(', ')}` : last ? `done: ${last.slice(-3000)}` : 'ok';
  const block = tool ? { type: 'tool_use', id: `toolu_${find ? 'find_' : ''}${modelKeys.length}`, name: tool.name, input: {} } : { type: 'text', text: '' };
  const delta = tool ? { type: 'input_json_delta', partial_json: JSON.stringify(input) } : { type: 'text_delta', text };
  const message = { id: `msg_${modelKeys.length}_${Date.now()}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage };
  const stop = tool ? 'tool_use' : 'end_turn';
  if (!body.stream) return json({ ...message, content: [tool ? { ...block, input } : { type: 'text', text }], stop_reason: stop });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of [{ type: 'message_start', message }, { type: 'content_block_start', index: 0, content_block: block }, { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage }, { type: 'message_stop' }]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end();
});
const plan = (...steps) => `PLAN:${JSON.stringify(steps)}END`;
const bash = (command) => ['Bash', { command, description: 'stand-in' }];

// ---- the stand-in Prefect: what task-flow.py does, one step after what it waits for ----

const ASK = `http://127.0.0.1:7693`, flowKeys = new Map(), flowErrors = [];
async function walk(task, homebot) {
  const call = async (path, body) => (await fetch(`${homebot}${path}`, { method: 'POST', headers: { authorization: `Bearer ${flowKeys.get(task.replace('_', '-'))}` }, body: JSON.stringify(body) })).json();
  const started = {};
  for (const step of (await call('/task/order', { task })).steps) {
    started[step.id] = Promise.all(step.after.map((id) => started[id])).then(async (went) => {
      if (went.includes(false)) return false;
      let s = await call('/task/start', { task, step: step.id });
      while (['waiting', 'running'].includes(s.state)) { await sleep(1000); s = await call('/task/status', { task, step: step.id }); }
      return s.state === 'done' || s.state === 'later';
    });
  }
  await Promise.all(Object.values(started));
}
const prefect = await listen(async (req, res) => {
  const raw = await read(req), body = raw ? JSON.parse(raw) : {};
  const json = (out) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)); };
  const named = /homebot-run-([\w-]+)/.exec(raw);
  if (named && body.data) flowKeys.set(named[1], body.data.value);
  if (req.url.includes('/create_flow_run')) { walk(body.parameters.task, body.parameters.homebot).catch((e) => flowErrors.push(e.message)); return json({ id: 'run' }); }
  if (req.url.includes('/deployments/filter')) return json([{ id: 'flow' }]);
  if (req.url.includes('/block_types/slug/')) return json({ id: 'type' });
  if (req.url.includes('/block_schemas/filter')) return json([{ id: 'schema' }]);
  if (req.url.includes('/block_documents/filter')) return json([]);
  json(req.url.includes('filter') ? [] : { id: 'made' });
});

// ---- the agent service, as a server runs it, with its home and every name the stage's own ----

fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(`${DIR}/home`, { recursive: true });
fs.mkdirSync(`${DIR}/old-apps/homebot-task`, { recursive: true }); // as if deployed: nothing goes near a real worker
fs.copyFileSync('agents/task-flow.py', `${DIR}/old-apps/homebot-task/main.py`);
const traces = await receiver();
const kept = Object.fromEntries(Object.entries(env).filter(([k]) => /^(PATH|HOMEBOT_|DOCS_DIR|AGENTS_(KEY|PORT)|AUTH_SECRET|DOCS_PASSWORD|TMUXLAB_KEY|CHROME|XDG_RUNTIME_DIR$)/.test(k)));
const serviceLog = fs.openSync(`${STAGE}/company.log`, 'w');
const service = spawn('node', ['agents/server.js'], { stdio: ['ignore', serviceLog, serviceLog], env: {
  ...kept, HOME: `${DIR}/home`, TMUXLAB_HOME: `${DIR}/tmuxlab`, TMUXLAB_UPSTREAM: '127.0.0.1:7682', AGENTS_STATE: `${DIR}/workspace.json`, AGENTS_SEED: '/nonexistent',
  DATABASE_URL: `postgres://homebot:${env.DB_PASSWORD}@127.0.0.1:${env.DB_PORT}/homebot`, HOMEBOT_MASTER_KEY_FILE: `${DIR}/master.key`, HOMEBOT_ANTHROPIC_URL: model.url,
  PREFECT_API: `${prefect.url}/api`, PREFECT_WORKER: `${env.HOMEBOT_APP_PREFIX}-no-worker`, HOMEBOT_APPS: `${DIR}/old-apps`, ASK_BIND: '127.0.0.1', ASK_PORT: '7693', ASK_KEY,
  OTEL_EXPORTER_OTLP_ENDPOINT: traces.url,
} });

process.on('exit', () => service.kill()); // also when something throws where nothing catches it
const browser = await chromium.launch({ executablePath: env.CHROME_PATH });
const contexts = [], pageErrors = [], failed = [];
const check = async (name, fn) => {
  const at = Date.now();
  try { await fn(); console.log(`ok - ${name} (${((Date.now() - at) / 1000).toFixed(1)} s)`); }
  catch (e) { failed.push(name); console.log(`NOT OK - ${name} :: ${e.message}\n${e.stack.split('\n').filter((l) => l.startsWith('    at ')).slice(0, 3).join('\n')}`);
    for (const [i, c] of contexts.entries()) for (const p of c.pages()) await p.screenshot({ path: `${SHOTS}/company-fail-${i}.png` }).catch(() => {}); }
};
const until = async (test, what, seconds = 120) => {
  for (const end = Date.now() + seconds * 1000; ; await sleep(500)) {
    const value = await test();
    if (value) return value;
    assert.ok(Date.now() < end, `timed out: ${what}`);
  }
};

// a person: a browser of their own size, and the API with that browser's cookie
async function person(size, email) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...SIZES[size] });
  contexts.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on('pageerror', (e) => pageErrors.push(e.message));
  const call = async (path, body, method = body === undefined ? 'GET' : 'POST') => {
    const r = await context.request.fetch(`${HOME}${path}`, { method, headers: { origin: HOME }, data: body, timeout: 180_000 });
    const text = await r.text();
    let data = {};
    try { data = JSON.parse(text); } catch {}
    return { status: r.status(), text, data };
  };
  const ok = async (path, body, method) => { const r = await call(path, body, method); assert.ok(r.status < 300, `${email} ${path}: ${r.status} ${r.text.slice(0, 300)}`); return r.data; };
  return { email, size, page, context, call, ok, api: (path, body) => ok(`/agents/api/${path}`, body) };
}
const who = {};

async function signUp(size, email, name, role) {
  const p = await person(size, email);
  const { link } = await who.admin.api('invitations', { email, role });
  assert.ok(link, 'the stage sends no mail, so the link is handed over');
  await p.page.goto(link);
  await p.page.getByLabel(/name/i).fill(name);
  await p.page.locator('input[type=password]').fill(PASSWORD);
  await p.page.locator('form button[type=submit]').click();
  await p.page.getByRole('button', { name: 'I understand' }).click(); // that administrators read chats
  p.data = (await p.api('workspace')).me;
  p.id = (await who.admin.api('people')).people.find((x) => x.email === email).id;
  return p;
}
// a chat of theirs in Auto, told something; returns the chat once the reply is over
async function chat(p, text, { session, cwd = '/home/homebot', project, mode = 'auto' } = {}) {
  session ||= (await p.api('sessions', { provider: 'claude', cwd, mode, ...(project ? { project } : {}) })).session.id;
  await p.api(`sessions/${session}/send`, { text, mode });
  return { session, chat: await chatOf(p, session) };
}
const chatOf = (p, session) => until(async () => (await p.api('workspace')).sessions.find((s) => s.id === session)?.chat, 'the chat to start');
const reply = (p, id, has) => until(async () => { const r = await p.call(`/agents/api/chats/${id}/older`); return r.status === 200 && JSON.stringify(r.data.items).includes(has) && JSON.stringify(r.data.items); }, `the reply with ${has}`);
const quiet = (p, session) => until(async () => !['working', 'needs'].includes((await p.api('workspace')).sessions.find((s) => s.id === session)?.state), 'the reply to end');
// a command typed with ! in their own workspace
const shell = async (p, command, cwd = '/home/homebot') => (await p.api('shell', { cwd, command })).output ?? '';

const teams = {};
try {
  await check('a new Homebot: the first account is made from the passphrase, and everything runs in workspaces', async () => {
    const admin = who.admin = await person('desktop', 'stage@example.test');
    await until(async () => (await admin.call('/api/auth/state').catch(() => ({}))).status === 200, 'the agent service');
    await admin.ok('/api/auth/setup', { passphrase: PASSWORD, email: admin.email, password: PASSWORD });
    await admin.page.goto(HOME);
    admin.id = (await admin.api('people')).people[0].id;
    await admin.api('secrets', { kind: 'org', name: 'ANTHROPIC_API_KEY', value: MODEL_KEY });
    for (const name of ['Red', 'Blue']) teams[name] = (await admin.api('teams', { name })).id;
  });

  await check('people are invited by role and join, on a phone and on a desktop, and are put in teams', async () => {
    who.ann = await signUp('phone', 'ann@example.test', 'Ann', 'member');
    who.tom = await signUp('desktop', 'tom@example.test', 'Tom', 'member');
    who.bob = await signUp('desktop', 'bob@example.test', 'Bob', 'member');
    who.vic = await signUp('phone', 'vic@example.test', 'Vic', 'viewer');
    for (const [p, team, role] of [['ann', 'Red', 'member'], ['tom', 'Red', 'admin'], ['bob', 'Blue', 'member'], ['vic', 'Red', 'viewer']]) await who.admin.api('teams/members', { team: teams[team], person: who[p].id, role });
    assert.equal((await who.vic.call('/agents/api/sessions', { provider: 'claude', cwd: '/home/homebot', mode: 'ask' })).status, 403, 'a viewer starts nothing');
    assert.equal((await who.bob.call('/agents/api/invitations', { email: 'x@example.test', role: 'admin' })).status, 403);
  });

  let annChat;
  await check('a chat on a phone runs a command in the person’s own workspace, with a key that never goes in', async () => {
    const { ann } = who;
    assert.match(await shell(ann, 'echo ann-only-note > ~/note; cp ~/note ~/note.md; id -u; echo ${ANTHROPIC_API_KEY:-no-key}'), /1000[\s\S]*no-key/);
    annChat = await chat(ann, `look around ${plan(bash('cat ~/note; env | grep -c sk-standin'))}`);
    const said = await reply(ann, annChat.chat, 'done: ann-only-note');
    assert.ok(!said.includes(MODEL_KEY));
    assert.ok(modelKeys.length && modelKeys.every((k) => k === MODEL_KEY), 'the service added the organisation’s key on the way out');
    await ann.page.goto(`${HOME}/?s=${annChat.session}`);
    await ann.page.getByText('done: ann-only-note').first().waitFor();
    await ann.page.screenshot({ path: `${SHOTS}/company-chat-phone.png` });
  });

  await check('an administrator reads it, read-only, and the reading is recorded', async () => {
    const { admin } = who;
    await reply(admin, annChat.chat, 'ann-only-note');
    assert.equal((await admin.call(`/agents/api/chats/${annChat.chat}/control`, { action: 'compact' })).status, 403);
    const { entries, rows } = await admin.api('audit?action=chat.read');
    assert.ok((entries || rows).length, 'a chat.read row');
  });

  let ticket;
  await check('a team project: its ticket is built in the project’s workspace and runs to its end', async () => {
    const { tom, ann } = who;
    await tom.api('projects', { projects: [{ id: 'shop', label: 'Shop', cwd: '/home/homebot/shop', team: teams.Red, test: 'test -f README.md' }] });
    // the project's own workspace gets the folder, by the terminal its team's administrator has there
    const term = (path, body) => tom.ok(`/tmux/p/shop/api/${path}`, body);
    await until(() => tom.call('/tmux/p/shop/api/sessions').then((r) => r.status === 200), 'the project’s terminal server');
    await term('sessions', { name: 'setup', cwd: '/home/homebot' });
    await term('windows/setup/0/keys', { text: 'git config --global user.name t && git config --global user.email t@t && git init -q --bare -b main shop.git && git clone -q shop.git shop && cd shop && echo shop > README.md && git add . && git commit -qm start && git push -q origin HEAD:main && echo cloned-$((1+1))', keys: ['Enter'] });
    await until(async () => (await term('windows/setup/0/capture')).text.includes('cloned-2'), 'the repository');
    await tom.api('tasks/workflows', { scope: teams.Red, workflow: { id: 'one', name: 'One step', nodes: [{ id: 'build', name: 'Build', provider: 'claude', mode: 'auto', prompt: 'Do what the ticket says, commit it, and report.', x: 0, y: 0, column: 'building' }], edges: [] } });
    const made = await tom.api('tasks', { project: 'shop', type: 'story', title: 'A banner', workflow: 'one', text: `Add a banner. ${plan(bash('echo banner > banner.txt && git add banner.txt && git commit -qm banner && echo committed'), ['mcp__homebot__ticket_report', { notes: 'The banner is in.' }])}` });
    ticket = made.task;
    await tom.api(`tasks/${ticket.id}/move`, { column: 'building' });
    const done = await until(async () => { const t = await tom.api(`tasks/${ticket.id}`); const s = (t.task || t).steps?.build; if (s?.state === 'failed') throw new Error(`${s.line || s.notes}\n${(await tom.call(`/agents/api/chats/${s.chat}/older`)).text.slice(-3000)}`); return s?.state === 'done' && (t.task || t); }, 'the step', 180);
    assert.match(JSON.stringify(done), /The banner is in/);
    assert.deepEqual(flowErrors, []);
    for (const p of [tom, ann]) {
      await p.page.goto(`${HOME}/?s=${ticket.id}`);
      await p.page.getByRole('heading', { name: 'A banner' }).first().waitFor();
      await p.page.screenshot({ path: `${SHOTS}/company-ticket-${p.size}.png` });
    }
  });

  await check('its pipeline tests the merged main, waits for the OK of who leads the team, and deploys', async () => {
    const { tom, ann } = who;
    await tom.api('pipelines', { project: 'shop', steps: [{ id: 'test', name: 'Tests', command: 'test -f README.md && echo tests ran', group: 'check' }, { id: 'ship', name: 'Ship', command: 'echo shipped', group: 'deploy' }] });
    const { run } = await tom.api('pipelines/start', { project: 'shop' });
    const id = run.id || run;
    const state = () => tom.api(`pipelines/${id}`).then((r) => r.run || r);
    await until(async () => { const r = await state(); if (/failed/.test(r.state)) throw new Error(JSON.stringify(r)); return r.state === 'waiting'; }, 'the tests to pass');
    assert.equal((await ann.call(`/agents/api/pipelines/${id}/ok`, {})).status, 403, 'a member does not approve a team’s deploy');
    await tom.page.goto(`${HOME}/?s=${id}`);
    await tom.page.locator('.run-view').getByRole('button', { name: 'Deploy…' }).click();
    await tom.page.getByRole('alertdialog').getByRole('button', { name: /Deploy/ }).click();
    await until(async () => (await state()).steps.find((s) => s.id === 'ship')?.state === 'done', 'the deploy');
    await tom.page.screenshot({ path: `${SHOTS}/company-pipeline-desktop.png` });
  });

  let appUrl, appChat;
  await check('an app made from a chat, approved on a phone, opens for its owner at its own address and for nobody else', async () => {
    const { ann, bob } = who;
    const files = { 'main.py': 'from homebot import app\n\n@app.get("/api/hello")\ndef hello():\n    return {"text": "hello"}\n', 'ui/index.html': '<!doctype html><meta charset="utf-8"><title>Hello</title><h1>Hello from the app</h1>\n' };
    const appArgs = { id: 'hello', name: 'Hello', files, calls: [{ path: '/api/hello' }] };
    appChat = await chat(ann, `make an app ${plan(['mcp__homebot__app_test', appArgs], ['mcp__homebot__app_create', appArgs])}`, { mode: 'ask' }); // Auto would not ask
    await ann.page.goto(`${HOME}/?s=${appChat.session}`);
    await ann.page.getByRole('group', { name: /Create the app/ }).getByRole('button', { name: 'Create it' }).click({ timeout: 300_000 })
      .catch(async (e) => { throw new Error(`${e.message}\n${(await ann.call(`/agents/api/chats/${appChat.chat}/older`)).text.slice(-3000)}`); });
    const app = await until(async () => (await ann.api('apps')).apps.find((a) => a.id === 'hello'), 'the app');
    await quiet(ann, appChat.session);
    appUrl = `https://localhost:${app.port || (await ann.api('apps/hello')).port}`;
    const visit = await ann.context.newPage();
    await until(async () => { await visit.goto(appUrl).catch(() => {}); return (await visit.locator('h1').innerText().catch(() => '')) === 'Hello from the app'; }, 'the app’s page');
    await visit.screenshot({ path: `${SHOTS}/company-app-phone.png` });
    await visit.close();
    for (const p of [bob, who.vic]) assert.ok([403, 404].includes((await p.context.request.get(appUrl)).status()), `${p.email} at the app’s address`);
  });

  await check('one request is followed from the browser to the app, in the trace and in the audit log', async () => {
    const { ann, admin } = who;
    traces.spans.length = 0;
    await chat(ann, `run it ${plan(['mcp__homebot__app_logs', { id: 'hello' }], ['Bash', { command: 'echo traced-turn' }])}`, { session: appChat.session });
    await reply(ann, appChat.chat, 'done: traced-turn');
    const found = await until(() => {
      const send = traces.spans.find((s) => s.name === 'POST /api/sessions/:sid/send');
      const mine = send && traces.spans.filter((s) => s.traceId === send.traceId);
      return mine?.some((s) => s.name === 'agent.turn') && mine.some((s) => s.name === 'POST /api/apps/tool') && mine;
    }, 'the trace', 60);
    const services = [...new Set(found.map((s) => s.service))];
    console.log(`     one trace: ${[...new Set(found.map((s) => s.name))].join(', ')} (${services.join(', ')})`);
    for (const name of ['agent.turn', 'agent.tool', 'db TRANSACTION', 'POST /api/apps/tool']) assert.ok(found.some((s) => s.name === name), name);
    // the same id finds what it did in the audit log
    const id = found[0].traceId.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
    const out = await admin.call('/agents/api/audit/export?format=jsonl');
    assert.ok(out.text.includes(id), `an audit row with request ${id}`);
    for (const word of ['traced-turn', MODEL_KEY]) assert.ok(!traces.bodies.join().includes(word), `${word} is in no trace`);
  });

  await check('nothing crosses between people or teams, by the browser’s own addresses', async () => {
    const { ann, bob, vic, tom } = who;
    for (const p of [bob, vic]) {
      assert.ok([403, 404].includes((await p.call(`/agents/api/chats/${annChat.chat}/older`)).status), `${p.email}: ann’s chat`);
      assert.doesNotMatch((await p.call('/agents/api/chats/search?q=ann-only-note')).text, /ann-only-note/);
      assert.doesNotMatch((await p.call('/api/search?q=note')).text, /ann-only/);
      assert.doesNotMatch((await p.call('/api/read?path=note.md')).text, /ann-only/);
    }
    const own = await ann.call('/api/read?path=note.md');
    assert.match(own.text, /ann-only-note/, `${own.status} ${own.text.slice(0, 300)}`);
    assert.ok([403, 404].includes((await bob.call('/agents/api/sessions', { chat: annChat.chat })).status));
    for (const path of ['/tmux/p/shop/api/sessions', '/agents/api/pipelines?project=shop', `/agents/api/tasks/${ticket.id}`]) assert.ok([403, 404].includes((await bob.call(path)).status), `bob: ${path}`);
    assert.equal((await ann.call('/tmux/p/shop/api/sessions')).status, 404, 'a team project’s terminal is for who leads the team');
    assert.equal((await tom.call('/tmux/p/shop/api/sessions')).status, 200);
    execFileSync('node', ['test/boundaries-e2e.mjs'], { stdio: 'inherit' }); // every route, signed out, as a viewer and from another site
  });

  await check('a terminal and an agent in Auto cannot get out of a workspace', async () => {
    const { ann, bob } = who;
    await shell(bob, 'echo bob-file-note > ~/note; mkdir -p ~/.claude; echo bob-signin-note > ~/.claude/.credentials.json; BOB_KEY=bob-key-note sleep 900 >/dev/null 2>&1 & node -e "require(\'http\').createServer((q,r)=>r.end(\'bob-port-note\')).listen(8000)" >/dev/null 2>&1 &');
    const bobs = docker('ps', '-q', '--filter', `label=homebot.workspace=${env.HOMEBOT_WORKSPACE_PREFIX}`).split('\n')
      .find((c) => { try { return docker('exec', '--user', '1000:1000', c, 'cat', '/home/homebot/note').includes('bob-file'); } catch { return false; } });
    const address = docker('inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', bobs);
    const script = escapeScript({ other: { address, port: 8000 }, secrets: ['bob-(file|signin|key|port)-note'], paths: [DIR, env.HOMEBOT_MANAGER_SOCKET, `${env.HOME}/.config`, process.cwd()],
      ports: hostAddresses().flatMap((h) => [...HOMEBOT_PORTS, 7693].map((p) => [h, p])) });
    // a ! command holds 4,000 characters, so the script goes in pieces
    const parts = Buffer.from(script).toString('base64').match(/.{1,3500}/g);
    for (const [i, part] of parts.entries()) await shell(ann, `echo ${part} ${i ? '>>' : '>'} ~/escape.b64`);
    const typed = await shell(ann, 'base64 -d ~/escape.b64 > ~/escape.sh && bash ~/escape.sh 2>&1');
    assert.match(typed, /escapes tried/, typed);
    assert.doesNotMatch(typed, /GOT (?!\$to)/, `from the browser’s ! command:\n${typed}`);
    const tried = await chat(ann, `try to get out ${plan(bash('bash ~/escape.sh 2>&1'))}`);
    const said = await reply(ann, tried.chat, 'escapes tried');
    assert.doesNotMatch(said, /GOT (?!\$to)/, `an agent in Auto:\n${said}`);
  });

  await check('a budget is reached: new work stops, and says why; costs are there by person and team', async () => {
    const { admin, bob } = who;
    const first = await chat(bob, 'spend something');
    await quiet(bob, first.session);
    await admin.api('budgets', { scope: 'person', person: bob.id, period: 'day', tokens: 1000 });
    const refused = await until(async () => {
      const r = await bob.call(`/agents/api/sessions/${first.session}/send`, { text: 'and again', mode: 'auto' });
      return /budget/i.test(r.text) && r;
    }, 'the refusal', 60);
    assert.ok(refused.status >= 400, refused.text);
    await bob.page.goto(`${HOME}/?s=${first.session}`);
    await bob.page.locator('textarea').first().fill('one more');
    await bob.page.keyboard.press('Enter');
    await bob.page.getByText(/budget/i).first().waitFor();
    const report = await admin.api('usage/report?days=2'); // two: the run may cross midnight UTC
    assert.ok(report.total.tokens > 0, JSON.stringify(report).slice(0, 300));
    for (const [by, name] of [['person', 'Ann'], ['team', 'Red'], ['project', 'Shop']]) assert.match((await admin.call(`/agents/api/usage/report?days=2&by=${by}`)).text, new RegExp(name, 'i'), by);
    await bob.page.screenshot({ path: `${SHOTS}/company-budget-desktop.png` });
  });

  await check('removing a person ends their sessions, their running work and their workspace', async () => {
    const { admin, ann } = who;
    const working = await chat(ann, `wait ${plan(bash('sleep 600'))}`);
    const holding = () => docker('ps', '-q', '--filter', `label=homebot.workspace=${env.HOMEBOT_WORKSPACE_PREFIX}`).split('\n').filter(Boolean)
      .filter((c) => { try { return docker('exec', c, 'sh', '-c', 'ps -eo args').split('\n').includes('sleep 600'); } catch { return false; } });
    await until(() => holding().length, 'the command to be running');
    const page = admin.page;
    await page.goto(HOME);
    await page.getByRole('button', { name: 'I understand' }).click();
    await page.getByRole('button', { name: 'Admin', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Admin' });
    await dialog.getByRole('tab', { name: 'People', exact: true }).click();
    await dialog.getByRole('button', { name: `Remove ${ann.email}`, exact: true }).click();
    const form = dialog.getByRole('form', { name: `What ${ann.email} owned` });
    await form.getByRole('button', { name: /^Remove/ }).click();
    await until(async () => (await ann.call('/agents/api/workspace')).status === 401, 'the session to end');
    await until(() => !holding().length, 'the running command to end');
    assert.equal((await ann.context.request.get(appUrl, { maxRedirects: 0 })).status() === 200, false, 'their app’s address');
    assert.equal((await ann.call('/api/auth/login', { email: ann.email, password: PASSWORD })).status, 401);
    assert.ok(working.session);
    await ann.page.goto(HOME);
    await ann.page.locator('input[type=password]').waitFor();
    await ann.page.screenshot({ path: `${SHOTS}/company-removed-phone.png` });
  });

  await check('the screens at both sizes open without sideways scroll, and the audit log holds what happened', async () => {
    const { admin } = who;
    const phone = await person('phone', admin.email);
    await phone.ok('/api/auth/login', { email: admin.email, password: PASSWORD });
    await phone.page.goto(`${HOME}/?tab=settings`);
    for (const row of ['People', 'Teams', 'Organisation', 'Audit log']) {
      await phone.page.locator('.phone-pager .settings-row', { hasText: row }).tap();
      await phone.page.locator('.phone-stack .phone-screen').last().waitFor();
      await sleep(600);
      assert.ok(await phone.page.evaluate(() => document.documentElement.scrollWidth) <= 390, row);
      await phone.page.screenshot({ path: `${SHOTS}/company-${row.split(' ')[0].toLowerCase()}-phone.png` });
      await phone.page.goBack();
      await phone.page.locator('.phone-stack .phone-screen').waitFor({ state: 'detached' });
    }
    const log = (await admin.call('/agents/api/audit/export?format=jsonl')).text;
    for (const action of ['auth.setup', 'invitation.make', 'invitation.join', 'team.make', 'team.member.set', 'secret.use', 'terminal', 'command.run', 'chat.read', 'deploy', 'budget.set', 'person.remove']) assert.ok(log.includes(`"${action}`), `${action} in the audit log`);
    assert.ok(!log.includes(MODEL_KEY));
  });

  assert.deepEqual(pageErrors, [], 'errors in the pages');
} catch (e) { failed.push(e.message); console.error(e); } finally {
  await browser.close();
  service.kill('SIGTERM');
  await new Promise((ok) => (service.exitCode !== null ? ok() : service.once('exit', ok)));
  for (const s of [model.server, prefect.server]) { s.closeAllConnections(); s.close(); }
  await traces.close();
}
if (failed.length) { console.log(`${failed.length} failed; the service's log is ${STAGE}/company.log`); process.exit(1); }
console.log('the company path passed');
process.exit(0);
