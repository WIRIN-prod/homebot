// The real OpenCode on an empty server, from the browser only: a real agent service with an empty HOME takes the place of the
// stand-ins behind the staging stack (test/stage.sh up), with a pretend model API and a pretend Prefect. Nothing outside
// $STAGE_DIR is written. Skipped unless a downloaded OpenCode is named:
//   OPENCODE_DIR=~/.local/share/homebot/opencode node test/opencode-e2e.mjs
// OPENCODE_DOWNLOAD=1 also presses "Set up OpenCode" (about 270 MB from the npm registry) instead of copying that one in.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const DOWNLOAD = process.env.OPENCODE_DOWNLOAD === '1';
const { VERSION } = await import('../agents/opencode-server.js').catch(() => ({})); // needs `npm ci` in agents/
const BINARY = path.resolve(process.env.OPENCODE_DIR || 'none', VERSION || '');
if (!VERSION || (!DOWNLOAD && !fs.existsSync(path.join(BINARY, 'bin/opencode')))) {
  console.log('skipped: no OpenCode binary. Set OPENCODE_DIR to a downloaded one (or OPENCODE_DOWNLOAD=1 to fetch it), and `npm ci` in agents/.');
  process.exit(0);
}
const { chromium } = await import('playwright-core');
const { parse } = await import('../agents/node_modules/jsonc-parser/lib/esm/main.js').catch(() => import('../agents/node_modules/jsonc-parser/lib/umd/main.js'));

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;
const HOME = fs.mkdtempSync(path.join(STAGE, 'empty-home-'));
const CWD = path.join(STAGE, 'docs', path.basename(HOME).replace('empty-home', 'oc-project')); // the web app sees only the stage's docs
const PATHS = `${STAGE}/bin:/usr/bin:/bin`; // the stage's stand-in gh, and no agent
for (const cli of ['claude', 'codex', 'opencode']) for (const dir of PATHS.split(':')) assert.ok(!fs.existsSync(path.join(dir, cli)), `${dir}/${cli} is on the test's PATH`);
const secret = (name) => `sk-${name}-${crypto.randomBytes(12).toString('hex')}`;
const KEYS = { own: secret('own'), known: secret('known'), wrong: secret('wrong') };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 30_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await fn()) return; assert.fail(`gave up waiting for ${what}`); };

// ---- the pretend model: a word in your message picks what it calls ----
const WORDS = {
  writeit: ['write', { path: 'made.txt', content: 'x\n' }],
  runalpha: ['shell', { command: 'touch ran-alpha' }],
  runbeta: ['shell', { command: 'touch ran-beta' }],
  makedir: ['shell', { command: 'mkdir refused' }],
  writeagain: ['write', { path: 'again.txt', content: 'y\n' }],
  phonewrite: ['write', { path: 'phone.txt', content: 'z\n' }],
  phonedir: ['shell', { command: 'mkdir refused-phone' }],
};
const report = (notes) => ['homebot_ticket_report', { notes }];
const STEPS = {
  Plan: [report('The plan.')],
  Implement: [['shell', { command: 'echo built > built.txt && git add built.txt && git commit -qm built' }], report('Built.')],
  Review: [['shell', { command: 'cat built.txt' }], report('Ready.')],
  Publish: [report('Published.')],
};
let calls = 0;
const served = new Set(); // which keys the API was sent
const api = http.createServer(async (req, res) => {
  const key = String(req.headers.authorization || '').replace(/^Bearer /, '');
  // a provider that repeats the key in its refusal: the worst case for leaks
  if (![KEYS.own, KEYS.known].includes(key)) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${key}` } })); }
  served.add(key);
  if (req.method === 'GET' && req.url.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'm1' }] })); }
  if (!req.url.endsWith('/chat/completions')) return res.writeHead(404).end();
  let body = ''; for await (const c of req) body += c;
  const b = JSON.parse(body || '{}');
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: b.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  const end = (finish) => { send({}, finish); res.end('data: [DONE]\n\n'); };
  const at = b.messages.findLastIndex((m) => m.role === 'user'), said = JSON.stringify(b.messages[at]?.content || '');
  const done = b.messages.slice(at + 1).filter((m) => m.role === 'tool').length;
  const step = Object.keys(STEPS).find((k) => said.includes(`You are the \\"${k}\\" step`));
  const word = Object.keys(WORDS).find((k) => said.includes(k));
  if (b.tools?.length) {
    if (said.includes('slowly')) return send({ content: 'Thinking about it' }); // never ends: for Stop
    const call = step ? STEPS[step][done] : !done && WORDS[word];
    if (call) { send({ tool_calls: [{ index: 0, id: `call_${++calls}`, type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }] }); return end('tool_calls'); }
  }
  send({ content: b.tools?.length ? `Finished ${word || 'hello'}.` : 'Test chat' }); end('stop');
});

// ---- the pretend Prefect: a flow run walks the ticket's steps over the service's own ask endpoint, as agents/task-flow.py does ----
const ASK_KEY = secret('ask');
let askPort;
const flowKeys = new Map(); // each run has a key of its own, kept as a Secret block
async function walk(task) {
  const ask = (what, b) => fetch(`http://127.0.0.1:${askPort}/task/${what}`, { method: 'POST', headers: { authorization: `Bearer ${flowKeys.get(task.replace('_', '-'))}` }, body: JSON.stringify(b) }).then((r) => r.json());
  for (const { id: step } of (await ask('order', { task })).steps) {
    let s = await ask('start', { task, step });
    while (['waiting', 'running'].includes(s.state)) { await sleep(300); s = await ask('status', { task, step }); }
    if (s.state !== 'done') return;
  }
}
const prefect = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const b = body ? JSON.parse(body) : {};
  const out = (data) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  const named = /homebot-run-([\w-]+)/.exec(body);
  if (named && b.data) flowKeys.set(named[1], b.data.value);
  if (req.url === '/deployments/filter') return out(b.deployments?.tags?.all_?.[0] === 'homebot-task' ? [{ id: 'd1' }] : []);
  if (req.url === '/block_types/slug/secret') return out({ id: 't' });
  if (req.url === '/block_schemas/filter') return out([{ id: 's' }]);
  if (req.url === '/deployments/d1/create_flow_run') { walk(b.parameters.task).catch((e) => console.log('walk:', e.message)); return out({ id: 'run' }); }
  out(req.url.endsWith('/filter') ? [] : {});
});

const listen = (server) => new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server.address().port)));
const freePort = async () => { const s = net.createServer(); const port = await listen(s); s.close(); return port; };
const apiPort = await listen(api), prefectPort = await listen(prefect);
askPort = await freePort();
const API = `http://127.0.0.1:${apiPort}/v1`;

// ---- the empty server ----
const log = path.join(STAGE, `${path.basename(HOME)}.log`);
let service = null;
async function startService() {
  const out = fs.openSync(log, 'a');
  service = spawn(process.execPath, [path.join(ROOT, 'agents/server.js')], { cwd: HOME, stdio: ['ignore', out, out], env: {
    HOME, PATH: PATHS, TMUX_TMPDIR: HOME, AGENTS_PORT: '7691', AGENTS_KEY: 'stage-agents-key-0123', AUTH_SECRET: 'stage-secret-0123456789', AGENTS_SEED: '/nonexistent',
    AGENTS_UPLOADS: path.join(HOME, 'uploads'), DATABASE_URL: 'postgres://homebot:stage-db-password@127.0.0.1:15434/homebot',
    ASK_BIND: '127.0.0.1', ASK_PORT: String(askPort), ASK_KEY, PREFECT_API: `http://127.0.0.1:${prefectPort}` } });
  fs.closeSync(out);
  await until(() => fetch('http://127.0.0.1:7691/api/workspace').then(() => true, () => false), 'the agent service');
}
async function stopService() {
  if (!service || service.exitCode !== null) return;
  const gone = new Promise((ok) => service.once('exit', ok));
  service.kill('SIGTERM');
  await gone;
}

fs.mkdirSync(CWD, { recursive: true });
// a Homebot that was in use before keeps the host workspace, which this test works in
fs.mkdirSync(path.join(HOME, '.config/homebot'), { recursive: true });
fs.writeFileSync(path.join(HOME, '.config/homebot/workspace.json'), '{"projects":[],"sessions":[]}');
fs.writeFileSync(path.join(HOME, '.gitconfig'), '[user]\n\tname = Test\n\temail = test@example.invalid\n');
fs.writeFileSync(path.join(CWD, 'README.md'), '# Project\n');
for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start']]) execFileSync('git', args, { cwd: CWD });
const task = path.join(HOME, '.config/homebot/apps/homebot-task'); // "already deployed", so Docker is not asked
fs.mkdirSync(task, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'agents/task-flow.py'), path.join(task, 'main.py'));
if (!DOWNLOAD) fs.cpSync(BINARY, path.join(HOME, '.local/share/homebot/opencode', VERSION), { recursive: true });

// ---- the browser ----
const answers = []; // [where, text] of everything the service sent to a page
const errors = [], failed = [];
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
let page;
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) {
    failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 6).join(' | '));
    await page?.screenshot({ path: `${SHOTS}/opencode-fail-${failed.length}.png` }).catch(() => {});
  }
};
async function open(options) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
  await context.exposeBinding('seenEvent', (_, url, data) => answers.push([url, data]));
  await context.addInitScript(() => { // a live stream's body cannot be read from outside, so each message is handed out
    window.EventSource = class extends EventSource {
      constructor(...a) { super(...a); this.addEventListener('message', (e) => window.seenEvent(String(a[0]), e.data)); }
    };
  });
  context.on('response', (r) => { if (r.url().includes('/agents/')) r.text().then((t) => answers.push([r.url(), t]), () => {}); });
  // Chrome drops requests in flight when a network interface comes or goes (any container on this machine), so all but the
  // live streams are made by Node
  await context.route((url) => !url.pathname.endsWith('/events'), async (route) => route.fetch({ timeout: 90_000 }).then((response) => route.fulfill({ response }), () => route.abort().catch(() => {})).catch(() => {}));
  const p = await context.newPage();
  p.setDefaultTimeout(30_000);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => answers.push(['console', m.text()]));
  await p.goto(BASE);
  assert.equal(await p.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
  return p;
}
const get = (p, url) => p.evaluate((u) => fetch(u).then((r) => r.json()), url);
const pane = (p) => p.locator('.chat-pane, .new-chat').first();
const card = (p) => p.locator('.chat-pane .chat-ask');
const press = (p, name) => card(p).getByRole('button', { name, exact: true }).click();
const finished = (p, word) => p.locator('.chat-pane .msg-agent', { hasText: `Finished ${word}.` }).last().waitFor();
const stop = (p) => pane(p).getByRole('button', { name: 'Stop', exact: true });
const say = async (p, text) => { await pane(p).getByRole('textbox', { name: 'Message' }).fill(text); await pane(p).getByLabel('Send', { exact: true }).click(); };
// agent, permissions, own branch and git details are folded under the message box
const options = async (p) => { const t = p.locator('.chat-options').getByRole('button').first(); await t.waitFor(); if (await t.getAttribute('aria-expanded') !== 'true') await t.click(); };
const exists = (name) => fs.existsSync(path.join(CWD, name));
async function newChat(p, model, text) {
  await p.goto(`${BASE}/?new=oc-e2e`);
  await options(p); await p.getByRole('group', { name: 'Agent' }).getByRole('button', { name: 'OpenCode' }).click();
  const option = p.locator('.model-picker').getByRole('option', { name: model, exact: true }).first();
  await until(async () => { // the button is swapped for the searchable picker once the models have loaded
    if (!(await option.isVisible())) await pane(p).getByRole('button', { name: 'Model and effort' }).click();
    return option.waitFor({ timeout: 2000 }).then(() => true, () => false);
  }, `the model ${model}`);
  await option.click();
  await p.keyboard.press('Escape'); // a model with effort levels keeps the sheet open
  await p.locator('.model-picker').waitFor({ state: 'detached' });
  await say(p, text);
  await p.locator('.chat-pane').waitFor();
}
async function allowDenyStop(p, write, dir, file) {
  await card(p).waitFor();
  assert.ok(!exists(file), 'nothing is written before you answer');
  await press(p, 'Allow');
  await finished(p, write);
  assert.ok(exists(file));
  await say(p, dir);
  await card(p).waitFor();
  await press(p, 'Deny');
  await until(async () => !(await card(p).count()) && !(await stop(p).count()), 'the turn to end');
  assert.ok(!exists(dir === 'makedir' ? 'refused' : 'refused-phone'), 'denied, so not run');
  await say(p, 'slowly please');
  await p.getByText('Thinking about it').last().waitFor();
  await stop(p).click();
  await stop(p).waitFor({ state: 'detached' });
}
const providers = async (p, size) => {
  await p.goto(`${BASE}/?set=providers`);
  await p.locator('.providers').waitFor();
};
const testsFine = async (scope) => { await scope.getByRole('button', { name: 'Test', exact: true }).click(); await scope.locator('.provider-result', { hasText: 'It works' }).waitFor({ timeout: 60_000 }); };

let session, ticket;
try {
  execFileSync(path.join(ROOT, 'test/stage.sh'), ['agents-stop']);
  await startService();
  const desk = page = await open({ viewport: { width: 1400, height: 860 } });
  await desk.evaluate((cwd) => fetch('/agents/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projects: [{ id: 'oc-e2e', label: 'OpenCode trial', cwd }] }) }), CWD);

  await check('computer: set up OpenCode, add an own address and key, test and save it', async () => {
    await desk.goto(`${BASE}/?new=oc-e2e`);
    await options(desk); await desk.getByRole('group', { name: 'Agent' }).getByRole('button', { name: 'OpenCode' }).click();
    const setup = desk.locator('.new-chat .opencode-setup');
    if (DOWNLOAD) {
      await setup.getByRole('button', { name: 'Set up OpenCode' }).click();
      await setup.getByText('No model provider yet').waitFor({ timeout: 600_000 });
    }
    await setup.getByRole('button', { name: 'Provider settings' }).click();
    const box = desk.locator('.providers');
    await box.getByRole('button', { name: 'Add provider' }).click();
    const form = box.locator('.add-provider');
    await form.getByRole('button', { name: 'Own address' }).click();
    await form.getByLabel('Name').fill('Acme Gateway');
    await form.getByLabel('API address').fill(API);
    await form.getByLabel('Key', { exact: true }).fill(KEYS.own);
    await form.getByLabel('Models').fill('m1 = Acme One');
    await testsFine(form);
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await box.locator('.config-provider', { hasText: 'Acme Gateway' }).getByText('Key saved').waitFor();
  });
  await check('computer: a coding chat changes a file after Allow; Deny refuses; Stop stops', async () => {
    await newChat(desk, 'Acme One', 'writeit please');
    await allowDenyStop(desk, 'writeit', 'makedir', 'made.txt');
    session = new URL(desk.url()).searchParams.get('s');
    await desk.screenshot({ path: `${SHOTS}/opencode-real-chat.png` });
  });
  await check('computer: "Allow for session" is not asked again in this chat', async () => {
    await say(desk, 'runalpha');
    await card(desk).waitFor();
    await press(desk, 'Allow for session');
    await finished(desk, 'runalpha');
    await say(desk, 'runbeta');
    await finished(desk, 'runbeta');
    assert.equal(await card(desk).count(), 0);
    assert.ok(exists('ran-alpha') && exists('ran-beta'));
  });
  await check('computer: the service restarts in the middle of a question; the chat opens again and goes on', async () => {
    await say(desk, 'writeagain');
    await card(desk).waitFor();
    await stopService();
    await startService();
    await desk.reload();
    await finished(desk, 'writeit');
    await until(async () => !(await card(desk).count()) && !(await stop(desk).count()), 'the old question to be gone');
    assert.ok(!exists('again.txt'), 'the unanswered write did not happen');
    await say(desk, 'hello after the restart');
    await finished(desk, 'hello');
  });

  const phone = page = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await check('phone: open that chat, then a new one with Allow, Deny and Stop', async () => {
    await phone.goto(`${BASE}/?s=${session}`);
    await finished(phone, 'hello');
    await newChat(phone, 'Acme One', 'phonewrite please');
    await allowDenyStop(phone, 'phonewrite', 'phonedir', 'phone.txt');
    await phone.screenshot({ path: `${SHOTS}/opencode-real-phone.png` });
  });

  page = desk;
  await check('computer: a known provider, its address pointed at the pretend API in the config editor', async () => {
    await desk.goto(`${BASE}/?set=opencode`);
    await desk.getByRole('button', { name: 'Config file' }).click();
    const box = desk.locator('.opencode-editor'), text = box.getByRole('textbox', { name: 'Config file' });
    await until(async () => (await text.inputValue()).includes('acme'), 'the config');
    const config = parse(await text.inputValue());
    config.providers.deepseek = { settings: { baseURL: API } };
    await text.fill(JSON.stringify(config, null, 2));
    await box.getByRole('button', { name: 'Save', exact: true }).click();
    await box.getByText('Saved.', { exact: false }).waitFor();
    await providers(desk);
    await desk.locator('.providers').getByRole('button', { name: 'Add provider' }).click();
    const form = desk.locator('.providers .add-provider');
    await form.getByPlaceholder(/Search \d+ providers/).fill('deepseek');
    await form.getByRole('option', { name: 'DeepSeek', exact: true }).click();
    await form.getByLabel('Key', { exact: true }).fill(KEYS.known);
    await testsFine(form);
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await desk.locator('.config-provider', { hasText: 'DeepSeek' }).getByText('Key saved').waitFor();
    served.delete(KEYS.known);
  });
  await check('computer: a coding chat on the known provider changes a file', async () => {
    fs.rmSync(path.join(CWD, 'made.txt'), { force: true });
    const found = (await get(desk, '/agents/api/opencode/providers')).providers.find((p) => p.id === 'deepseek');
    await newChat(desk, found.models[0].name, 'writeit on the known one');
    await card(desk).waitFor();
    await press(desk, 'Allow');
    await finished(desk, 'writeit');
    assert.ok(exists('made.txt') && served.has(KEYS.known), 'the known provider’s key was used');
  });

  const runTicket = async (title) => {
    await desk.goto(BASE);
    await desk.getByRole('button', { name: 'Board', exact: true }).first().click();
    await desk.getByRole('button', { name: 'New ticket' }).first().click();
    await desk.getByLabel('Title').fill(title);
    await desk.getByRole('button', { name: 'Add and start' }).click();
    await desk.getByRole('heading', { name: title }).last().waitFor();
    const { tasks } = await get(desk, '/agents/api/tasks');
    return tasks.find((t) => t.title === title).id;
  };
  const ended = async (id) => { let t; await until(async () => ['done', 'failed', 'stopped'].includes((t = await get(desk, `/agents/api/tasks/${id}`)).state) || t.needs, `ticket ${id}`, 180_000); return t; };
  await check('computer: switch the workflow to OpenCode, and a ticket runs through all of it', async () => {
    await desk.goto(BASE);
    await desk.getByRole('button', { name: 'Board', exact: true }).first().click();
    await desk.getByRole('button', { name: 'Workflows' }).click();
    await desk.getByRole('button', { name: 'Switch all to OpenCode' }).click();
    await desk.locator('.auto-confirm').getByRole('button', { name: 'Use Auto' }).click();
    await desk.getByRole('button', { name: 'Save workflow' }).click();
    await desk.getByText('Saved. New tickets run it', { exact: false }).waitFor();
    ticket = await runTicket('Build a thing');
    const t = await ended(ticket);
    assert.equal(t.state, 'done', JSON.stringify(t).slice(0, 600));
    await desk.screenshot({ path: `${SHOTS}/opencode-real-ticket.png` });
  });
  await check('phone: the finished ticket is there', async () => {
    await phone.goto(`${BASE}/?s=${ticket}`);
    await phone.getByRole('heading', { name: 'Build a thing' }).last().waitFor();
  });
  await check('computer: with a wrong key the ticket fails and says why', async () => {
    // the providers you have: each gets the wrong key, so whichever the steps pick is refused
    for (const name of ['Acme Gateway', 'DeepSeek']) {
      await providers(desk);
      await desk.getByRole('button', { name: `Edit ${name}` }).click();
      const form = desk.locator('.providers .add-provider');
      await form.getByLabel('Key', { exact: true }).fill(KEYS.wrong);
      await form.getByRole('button', { name: 'Test', exact: true }).click();
      await form.locator('.provider-result', { hasText: 'The key was refused' }).waitFor({ timeout: 60_000 });
      await form.getByRole('button', { name: 'Save', exact: true }).click();
      await form.waitFor({ state: 'detached' });
    }
    const id = await runTicket('Build with a wrong key');
    const t = await ended(id);
    assert.equal(t.state, 'failed', JSON.stringify(t).slice(0, 600));
    await desk.getByText('refused the key', { exact: false }).first().waitFor();
    await desk.screenshot({ path: `${SHOTS}/opencode-real-wrong-key.png` });
    await newChat(desk, 'Acme One', 'hello with a wrong key');
    await desk.locator('.chat-pane').getByText(/refused|API key/i).first().waitFor();
  });

  await check('no saved key is in any answer, log, state file, the chat database or a process argument', async () => {
    await providers(desk);
    await desk.locator('.config-provider').first().waitFor();
    await stopService(); await startService(); // the database copy is made shortly after a start
    await sleep(15_000);
    const found = [];
    const look = (where, text) => { for (const [name, key] of Object.entries(KEYS)) if (String(text).includes(key)) found.push(`${name} key in ${where}`); };
    assert.ok(answers.length > 100 && answers.some(([u]) => u.includes('/events')), 'answers and live streams were read');
    for (const [url, text] of answers) look(url, text);
    look('the service log', fs.readFileSync(log, 'utf8'));
    for (const name of ['homebot-stage-reader', 'homebot-stage-caddy']) look(`${name} log`, execFileSync('sh', ['-c', `docker logs ${name} 2>&1`], { maxBuffer: 1e8 }));
    const walkFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : []);
    const files = ['.config', 'uploads', '.local/share/opencode/log', '.claude', '.codex'].flatMap((d) => walkFiles(path.join(HOME, d)));
    assert.ok(files.some((f) => f.includes('opencode/log/')), 'OpenCode’s log was there to search'); // the board is in the database, searched below
    for (const file of [...files, ...walkFiles(CWD)]) look(file, fs.readFileSync(file));
    const dump = execFileSync('docker', ['exec', 'homebot-stage-db', 'pg_dump', '-U', 'homebot', 'homebot'], { maxBuffer: 1e8 }).toString();
    assert.ok(dump.includes('writeit'), 'the chats were in the database');
    look('the chat database', dump);
    for (const pid of fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n))) { try { look(`arguments of process ${pid}`, fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')); } catch {} }
    assert.deepEqual([...new Set(found)], []);
    console.log(`  searched ${answers.length} answers and events, ${files.length} files under HOME, 3 logs, the database and process arguments`);
  });
} finally {
  if (errors.length) console.log('page errors:', errors);
  await browser.close();
  await stopService();
  for (const s of [api, prefect]) { s.closeAllConnections(); s.close(); }
  execFileSync(path.join(ROOT, 'test/stage.sh'), ['agents']); // the stand-ins again
  if (failed.length || errors.length) console.log(`kept for a look: ${HOME} and ${log}`);
  else { fs.rmSync(HOME, { recursive: true, force: true }); fs.rmSync(CWD, { recursive: true, force: true }); }
}
if (failed.length || errors.length) process.exit(1);
