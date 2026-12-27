// A one-person Homebot made by the code of an earlier commit (UPGRADE_FROM; the default is the last
// commit before accounts), filled, upgraded to
// this code, compared, taken back with agents/move-back.js and compared again. Run it with: test/stage.sh upgrade
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const env = process.env;
assert.match(env.HOMEBOT_APP_PREFIX || '', /stage/, 'run me with test/stage.sh upgrade, never against the live Homebot');
const FROM = env.UPGRADE_FROM || '9033d23';
const HOME = 'https://localhost:18444', AGENTS = `http://127.0.0.1:${env.AGENTS_PORT}`;
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-upgrade-'));
const OLD = `${DIR}/old`, STATE = `${DIR}/state`, WORK = `${DIR}/project`;
for (const d of [OLD, `${STATE}/home`, WORK]) fs.mkdirSync(d, { recursive: true });
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (test, what, seconds = 180) => {
  for (const end = Date.now() + seconds * 1000; ; await sleep(500)) {
    const value = await test().catch(() => false);
    if (value) return value;
    assert.ok(Date.now() < end, `timed out: ${what}`);
  }
};

execFileSync('sh', ['-c', `git archive "$1" | tar -x -C "$2"`, 'sh', FROM, OLD]);
execFileSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: `${OLD}/agents`, stdio: 'ignore' });
execFileSync('git', ['init', '-q', WORK]);

const DATABASE_URL = `postgres://homebot:${env.DB_PASSWORD}@127.0.0.1:${env.DB_PORT}/homebot`;
const kept = Object.fromEntries(Object.entries(env).filter(([k]) => /^(PATH|HOMEBOT_|DOCS_DIR|AGENTS_(KEY|PORT)|AUTH_SECRET|DOCS_PASSWORD|TMUXLAB_KEY|XDG_RUNTIME_DIR$)/.test(k)));
const serviceEnv = { ...kept, AGENTS_FAKE: '1', HOME: `${STATE}/home`, DATABASE_URL, AGENTS_STATE: `${STATE}/workspace.json`, AGENTS_SEED: '/nonexistent',
  AGENTS_UPLOADS: `${STATE}/uploads`, TMUXLAB_UPSTREAM: '127.0.0.1:7682', HOMEBOT_MASTER_KEY_FILE: `${STATE}/master.key` };
let service;
process.on('exit', () => service?.kill());
async function start(code) {
  assert.ok(!await fetch(`${AGENTS}/api/workspace`).catch(() => null), `something else answers on port ${env.AGENTS_PORT}`);
  const log = fs.openSync(`${DIR}/service.log`, 'a');
  service = spawn('node', [`${code}/agents/server.js`], { cwd: code, env: serviceEnv, stdio: ['ignore', log, log] });
  await until(() => fetch(`${AGENTS}/api/workspace`).then(() => true), 'the agent service', 60);
}
const stop = async () => { const gone = new Promise((ok) => service.once('exit', ok)); service.kill(); await gone; };

// the old service takes its one key; the new one takes a signed-in person, through Caddy
const old = async (p, body) => {
  const r = await fetch(`${AGENTS}/api/${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${env.AGENTS_KEY}` }, body: body && JSON.stringify(body) });
  const data = await r.json();
  assert.ok(r.ok, `${p}: ${r.status} ${data.error}`);
  return data;
};

// what a person sees, without what moves by itself (times of the last look, states, counters)
async function seen(api, box) {
  const ws = await api('workspace'), board = await api('tasks');
  const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o?.[k]]));
  const chats = {};
  for (const s of ws.sessions) if (s.chat) chats[s.name] = (await api(`chats/${s.chat}/older`)).items.filter((i) => i.text).map((i) => `${i.kind}: ${i.text}`);
  // settings: what the agents are told and given, read from the person's own files
  const memory = await api(`memory?cwd=${encodeURIComponent(WORK)}`);
  return {
    memories: memory.memories.map((m) => pick(m, ['file', 'text'])),
    rules: memory.instructions.map((r) => pick(r, ['id', 'body', 'exists'])),
    skills: (await api('config/skills')).skills,
    mcp: (await api('config/mcp')).servers.filter((s) => s.agent === 'claude'),
    projects: ws.projects.map((p) => pick(p, ['id', 'label', 'cwd', 'build'])),
    sessions: ws.sessions.map((s) => pick(s, ['id', 'name', 'chat', 'project', 'provider', 'cwd', 'mode', 'pinned'])),
    schedules: ws.schedules.map((s) => pick(s, ['id', 'text', 'at', 'repeat', 'project'])),
    chats,
    columns: board.board,
    tickets: board.tasks.map((t) => pick(t, ['id', 'n', 'title', 'text', 'column', 'project', 'workflow', 'points', 'type'])),
    workflows: board.workflows,
    pipeline: (await api('pipelines?project=shop')).steps,
    ticketDraft: (await api('ticket-draft')).ticket,
    apps: box.list().map((m) => pick(m, ['id', 'name', 'version', 'secrets', 'awake'])),
  };
}
const appData = () => fs.readFileSync(`${env.HOMEBOT_WEBAPPS}/diary/data/note`, 'utf8');
const appSecrets = () => JSON.parse(fs.readFileSync(`${env.HOMEBOT_WEBAPPS}/diary/secrets.json`, 'utf8'));
// the new code keeps the copies the old code made of the chats, so wait for them before the old one stops
const sql = (q) => execFileSync('docker', ['exec', env.DB_NAME, 'psql', '-tAU', 'homebot', '-d', 'homebot', '-c', q]).toString().trim();
const copied = (n) => until(async () => Number(sql('select count(distinct chat) from items')) >= n, 'the chats to be copied to the database', 300);
const copies = () => sql('select c.key, c.title, i.seq, i.body from chats c join items i on i.chat = c.key order by 1, 3');
let browser, failed = 0;
try {
  // ---- made by the old code ----
  await start(OLD);
  await old('projects', { projects: [{ id: 'shop', label: 'Shop', cwd: WORK }] });
  for (const [name, words] of [['Stock list', 'count the blue mugs'], ['Letters', 'write to the supplier']]) {
    const { session } = await old('sessions', { provider: 'claude', project: 'shop', cwd: WORK, name });
    await old(`sessions/${session.id}/send`, { text: words });
  }
  await old('memory', { cwd: WORK, rule: 'global', body: 'Answer briefly.\n' });
  await old('memory', { cwd: WORK, file: 'shop-hours.md', body: 'The shop opens at nine.\n' });
  fs.mkdirSync(`${STATE}/home/.claude/skills/stock`, { recursive: true });
  fs.writeFileSync(`${STATE}/home/.claude/skills/stock/SKILL.md`, '---\nname: stock\ndescription: Count the stock.\n---\nCount it.\n');
  fs.writeFileSync(`${STATE}/home/.claude.json`, JSON.stringify({ mcpServers: { till: { command: 'till-server', env: { TILL: 'made-up' } } } }));
  await old('schedules', { project: 'shop', provider: 'claude', text: 'weekly count', at: Date.now() + 30 * 86_400_000, repeat: 'daily' });
  await old('tasks', { title: 'A price list', text: 'Make a price list.', project: 'shop' });
  await old('tasks', { title: 'Opening hours', text: 'Put the hours on the page.', project: 'shop' });
  await old('pipelines', { project: 'shop', steps: [{ id: 'test', name: 'Tests', command: 'true', group: 'check' }, { id: 'ship', name: 'Ship', command: 'true', group: 'deploy' }] });
  await old('ticket-draft', { rev: (await old('ticket-draft')).rev, ticket: { title: 'Half written', body: 'Finish me.', project: 'shop' } });
  const oldBox = (await import(`${OLD}/agents/app-box.js`)).createAppBox({ notices: { add() {} } });
  const files = { 'main.py': 'from homebot import app\n\n@app.get("/api/hello")\ndef hello():\n    return {"text": "hello"}\n' };
  const tested = await oldBox.test({ id: 'diary', files, calls: [{ path: '/api/hello' }] });
  assert.ok(tested.passed, tested.output);
  await oldBox.create({ id: 'diary', name: 'Diary', files, secrets: ['weather-key'] });
  await oldBox.setSecret('diary', 'weather-key', 'made-up-value');
  await oldBox.setAwake('diary', true);
  fs.writeFileSync(`${env.HOMEBOT_WEBAPPS}/diary/data/note`, 'dear diary');
  await copied(2);
  const before = await seen(old, oldBox), copy = copies();
  assert.ok(Object.values(before.chats).every((c) => c.length), 'each chat has something in it');
  assert.equal(before.tickets.length, 2);
  assert.equal(before.apps.length, 1);
  assert.deepEqual([before.memories.length, before.skills.length, before.mcp.length], [1, 1, 1]);
  assert.ok(before.rules.some((r) => r.body === 'Answer briefly.\n'));
  await stop();
  console.log(`ok - a one-person Homebot made by ${FROM}: ${before.sessions.length} chats, ${before.tickets.length} tickets, ${before.apps.length} app, a pipeline, a schedule, memory, a rule, a skill and an MCP server`);

  // ---- upgraded ----
  await start('.');
  browser = await chromium.launch({ executablePath: env.CHROME_PATH });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
  const call = async (p, data) => {
    const r = await context.request.fetch(`${HOME}${p}`, { method: data ? 'POST' : 'GET', headers: { origin: HOME }, data });
    assert.ok(r.ok(), `${p}: ${r.status()} ${await r.text()}`);
    return r.json();
  };
  // the first account is made from the old passphrase, and signs in
  await call('/api/auth/setup', { passphrase: env.DOCS_PASSWORD, email: 'owner@example.test', password: env.DOCS_PASSWORD });
  const api = (p, body) => call(`/agents/api/${p}`, body);
  const box = (await import('../agents/app-box.js')).createAppBox({ notices: { add() {} } });
  await until(async () => Object.keys(appSecrets()).length === 0 || !fs.existsSync(`${env.HOMEBOT_WEBAPPS}/diary/secrets.json`), 'the app’s secrets to move into the store', 60).catch(() => {});
  const after = await seen(api, box);
  assert.deepEqual(after, before);
  assert.equal(appData(), 'dear diary');
  const page = await context.newPage();
  for (const [size, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
    await page.setViewportSize(viewport);
    await page.goto(`${HOME}/?s=${before.sessions[0].id}`);
    await page.getByText('count the blue mugs').first().waitFor();
    await page.screenshot({ path: `${env.SHOTS || DIR}/upgrade-${size}.png` });
  }
  await stop();
  console.log('ok - upgraded: the first account is made from the passphrase, and everything is as it was, on a desktop and a phone');

  // ---- taken back ----
  execFileSync('node', ['agents/move-back.js'], { env: serviceEnv, stdio: ['ignore', 'ignore', 'inherit'] });
  await start(OLD);
  // the stand-in keeps no chat of its own, so after a restart the old code has only the database's copies to go by
  const { chats: _, ...rest } = before, { chats: __, ...back } = await seen(old, oldBox);
  assert.deepEqual(back, rest);
  assert.equal(copies(), copy);
  assert.equal((await old('chats/search?q=blue%20mugs')).chats.length, 1, 'the old code still finds what was said');
  const { session } = await old('sessions', { provider: 'claude', project: 'shop', cwd: WORK, name: 'After' });
  await old(`sessions/${session.id}/send`, { text: 'and the red ones' });
  await copied(3); // and can still write its copies
  assert.equal(appData(), 'dear diary');
  assert.deepEqual(appSecrets(), { 'weather-key': 'made-up-value' });
  await stop();
  console.log(`ok - taken back to ${FROM}: everything is as it was, and the app has its secret again`);
} catch (e) {
  failed = 1;
  console.log(`NOT OK - ${e.message}\n${e.stack.split('\n').filter((l) => l.startsWith('    at ')).slice(0, 4).join('\n')}`);
  console.log(`see ${DIR}/service.log`);
} finally {
  await browser?.close();
  service?.kill();
  if (!failed) fs.rmSync(DIR, { recursive: true, force: true });
}
process.exit(failed);
