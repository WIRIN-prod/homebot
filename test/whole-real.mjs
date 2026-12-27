// The whole thing once, with real containers, through the stage's Caddy, in a real browser: made from a chat (by the
// stand-in agent, so no model), approved, opened by name and by port, updated, gone back, asleep, woken, started by
// its webhook and its schedule, and still there while another app crashes. Run it: test/stage.sh up && test/stage.sh whole
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createAppApi } from '../agents/app-api.js';
import { createAppBox } from '../agents/app-box.js';
import { createApps } from '../agents/apps.js';
import { testManager } from './manager.mjs';
import { createAskServer } from '../agents/ask.js';
import { board, fakeProvider } from '../agents/fake.js';
import { createGate } from '../agents/gate.js';
import { createAuth } from '../agents/auth.js';
import { createDb } from '../agents/db.js';
import { createHub } from '../agents/hub.js';
import { createNotices } from '../agents/notices.js';
import { createServer } from '../agents/server.js';
import { createStore } from '../agents/store.js';
import { createTables } from '../agents/tables.js';
import { createTeams } from '../agents/teams.js';
import { createWorkspace } from '../agents/workspace.js';

assert.match(process.env.HOMEBOT_APP_PREFIX || '', /stage/, 'run me with test/stage.sh whole, never against live apps');
const HOME = 'https://localhost:18444', STAGE = path.dirname(process.env.HOMEBOT_WEBAPPS), SHOTS = process.env.SHOTS || '/tmp';

// the agent service as server.js puts it together, with the real app platform and the stand-in agent
const askKey = 'stage-ask-key-0123456789';
const bridge = Object.entries(os.networkInterfaces()).find(([n]) => /^(docker|br-)/.test(n))[1].find((a) => a.family === 'IPv4').address;
const notices = createNotices({ keep: (...a) => tables.keepNotices(...a) }); // who sees a notice is read from the database
fs.rmSync(path.join(STAGE, 'whole-workspace.json'), { force: true }); // an earlier run's chats are another database's
let box;
const askServer = createAskServer({ key: askKey, run: async () => 'four', apps: { keyId: (id) => box.keyId(id), notify: (id, m) => box.notify(id, m), useClaude: (id) => box.useClaude(id), record: (id, r) => box.record(id, r) } });
await new Promise((ok) => askServer.listen(0, bridge, ok));
const ask = `http://${bridge}:${askServer.address().port}`;
await testManager({ ask });
box = createAppBox({ notices, ask, askKey });
// the old apps' side gets an empty folder and no Prefect: nothing here may reach the live one
const apps = createAppApi({ box, old: createApps({ dir: path.join(STAGE, 'old-apps'), api: 'http://127.0.0.1:9', notices }) });
const db = createDb(`postgres://homebot:${process.env.DB_PASSWORD}@127.0.0.1:${process.env.DB_PORT}/homebot`);
// who each chat is, as the service keeps it: without it nobody may write in one
const store = createStore(db), tables = createTables(db, STAGE);
const hub = createHub({ claude: fakeProvider('claude') }, { store, apps });
board.apps = apps; board.appTool = (key, tool, args) => hub.appTool(hub.terminalId(key), tool, args);
const workspace = createWorkspace({ hub, notices, tables, record: store.own, file: path.join(STAGE, 'whole-workspace.json') });
const auth = createAuth(db);
const gate = createGate({ box, key: process.env.AGENTS_KEY, auth });
const server = createServer({ hub, workspace, auth, db, teams: createTeams(db), identityKey: process.env.AUTH_SECRET, apps, gate, notices, ready: () => ['claude'], key: process.env.AGENTS_KEY });
await new Promise((ok) => server.listen(Number(process.env.AGENTS_PORT), '127.0.0.1', ok));
const stopWatch = box.watch({}, 10_000);

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1400, height: 860 } });
const page = await context.newPage();
page.setDefaultTimeout(30_000);
// what a failure looked like: the page’s own requests that were dropped or refused, and what it was showing
const lost = [];
context.on('requestfailed', (r) => lost.push(`${r.method()} ${r.url()} ${r.failure()?.errorText}`));
context.on('response', (r) => { if (r.status() >= 400) lost.push(`${r.request().method()} ${r.url()} ${r.status()}`); });
const check = async (name, fn) => {
  const at = Date.now();
  await fn().catch(async (e) => {
    console.log(`NOT OK - ${name}\ndropped or refused:\n  ${lost.slice(-15).join('\n  ')}\non screen:\n${(await page.locator('body').innerText().catch(String)).slice(-2000)}`);
    throw e;
  });
  console.log(`ok - ${name} (${((Date.now() - at) / 1000).toFixed(1)} s)`);
};
const until = async (test, what, seconds = 90) => {
  for (const end = Date.now() + seconds * 1000; ; await new Promise((ok) => setTimeout(ok, 1000))) {
    const value = await test();
    if (value) return value;
    assert.ok(Date.now() < end, `timed out: ${what}`);
  }
};
// Chrome gives up a load when a container starting adds a network interface on this machine; that is this test's doing
const go = (on, url) => on.goto(url).catch((e) => (/ERR_NETWORK_CHANGED|chrome-error/.test(e.message) ? new Promise((ok) => setTimeout(ok, 1000)).then(() => go(on, url)) : Promise.reject(e)));
// a request made by the page itself, on whatever address it is at
const from = (on, url, body) => on.evaluate(async ([url, body]) => {
  const send = () => fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body } : {});
  // a read is asked again; a write is not, so nothing is added twice
  const r = await send().catch((e) => (body ? Promise.reject(e) : new Promise((ok) => setTimeout(ok, 1000)).then(send)));
  return { status: r.status, text: await r.text() };
}, [url, body && JSON.stringify(body)]);
const settled = () => new Promise((ok) => setTimeout(ok, 2000)); // before a write: the network change of a new container has passed
// Homebot's API with the browser's sign-in, but not through the browser, which may drop a request that starts a container
const api = async (p, body) => (await context.request.fetch(`${HOME}/agents/api/${p}`, { timeout: 120_000, headers: { origin: HOME }, ...(body ? { method: 'POST', data: body } : {}) })).json();
const told = async (title) => (await api('workspace')).notices.filter((n) => n.title.includes(title));
const change = async (id, files, more = {}) => {
  const tested = await apps.test({ id, files, ...more, calls: [{ path: '/api/items' }] });
  assert.ok(tested.passed, tested.output);
  return apps.update({ id, files, ...more, reason: 'the whole-thing test' });
};

const main = (title) => `import json
from prefect import flow
from homebot import app, step, notify, data_dir

FILE = data_dir / "items.json"

@step
def list_items():
    return json.loads(FILE.read_text()) if FILE.exists() else []

@step
def add_item(text):
    FILE.write_text(json.dumps(list_items() + [text]))

@app.get("/api/items")
def items():
    return list_items()

@app.post("/api/items")
def add(body: dict):
    add_item(body["text"])
    return list_items()

@flow(timeout_seconds=900)
def run(payload: dict = {}):
    notify("${title}", payload.get("text", "on time"))
`;
const files = (title) => ({ 'main.py': main(title), 'ui/index.html': `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>\n` });
const rowdy = `import os
from homebot import app

@app.get("/api/items")
def items():
    return []

@app.get("/api/crash")
def crash():
    os._exit(1)

@app.get("/api/memory")
def memory():
    kept = []
    while True:
        kept.append(bytearray(10_000_000))
`;

let byPort, byName, app;
try {
  for (const { id } of box.list()) await box.remove(id);
  await go(page, HOME);
  assert.equal((await from(page, '/api/auth/login', { email: 'stage@example.test', password: 'stage-passphrase-0123' })).status, 200);
  await page.reload();

  await check('described on the Apps screen, built in a chat, approved, and its secret typed', async () => {
    await go(page, `${HOME}/?app=_apps`);
    const home = page.locator('.apps-home').filter({ visible: true });
    await home.getByLabel('What should it do?').fill('A shopping list');
    await home.getByRole('button', { name: 'Build it' }).click();
    await page.getByRole('group', { name: /Create the app/ }).getByRole('button', { name: 'Create it' }).click({ timeout: 300_000 }); // builds the image the first time
    const ready = page.locator('.app-ready');
    const value = ready.getByLabel('Value for shop-key'), retry = page.getByRole('button', { name: 'Retry' });
    // the card's own load can fall to the same network change, more than once
    for (let tries = 1; ; tries++) {
      await value.or(retry).first().waitFor({ timeout: 120_000 });
      if (await value.isVisible() || tries === 5) break;
      await retry.click();
      await page.waitForTimeout(1000);
    }
    await value.fill('abc');
    // the card’s reload after Save is dropped on purpose, once: it has to say so and offer it again, not stay as it was
    let dropped = false;
    await page.route('**/agents/api/apps/shopping-list', (r) => { if (dropped || r.request().method() !== 'GET') return r.continue(); dropped = true; return r.abort(); });
    await ready.getByRole('button', { name: 'Save' }).click();
    await retry.click();
    const open = ready.locator('.app-open');
    for (let tries = 1; ; tries++) {
      await open.or(retry).first().waitFor();
      if (await open.isVisible() || tries === 5) break;
      await retry.click();
      await page.waitForTimeout(1000);
    }
    await open.waitFor();
    await page.unroute('**/agents/api/apps/shopping-list');
    const m = box.find({ id: 'shopping-list' });
    byPort = `https://localhost:${m.port}`; byName = 'https://shopping-list.localhost:18444';
  });

  await check('it opens at both addresses, and by an old /apps/ link', async () => {
    app = await context.newPage();
    app.setDefaultTimeout(60_000);
    for (const url of [byPort, byName]) {
      await go(app, url);
      await app.locator('h1', { hasText: 'Shopping list' }).waitFor();
    }
    await go(app, `${HOME}/apps/shopping-list/`);
    await app.locator('h1', { hasText: 'Shopping list' }).waitFor();
    assert.equal(new URL(app.url()).origin, byPort);
  });

  await check('updated, it saves data and keeps it over a restart and another update', async () => {
    await change('shopping-list', files('Shopping list 2'), { webhook: 'run' });
    await settled();
    await go(app, byPort);
    assert.match((await from(app, '/api/items', { text: 'milk' })).text, /milk/);
    execFileSync('docker', ['restart', `${process.env.HOMEBOT_APP_PREFIX}-shopping-list`]);
    await until(() => from(app, '/api/items').then((r) => r.status === 200 && /milk/.test(r.text), () => false), 'back after a restart');
    await change('shopping-list', files('Shopping list 3'), { webhook: 'run' });
    await go(app, byPort);
    assert.equal(await app.title(), 'Shopping list 3');
    assert.match((await from(app, '/api/items')).text, /milk/);
  });

  await check('it goes back a version with today’s data', async () => {
    const { version } = box.find({ id: 'shopping-list' });
    await settled();
    const back = await api('apps/shopping-list/back', { version: version - 1 });
    assert.equal(back.error, undefined, JSON.stringify(box.versions('shopping-list')));
    await go(app, byPort);
    await until(async () => { await app.reload(); return (await app.title()) === 'Shopping list 2'; }, 'the earlier version');
    assert.match((await from(app, '/api/items')).text, /milk/);
  });

  const sleep = async () => {
    const quick = createAppBox({ idle: 1, ask, askKey });
    await go(app, 'about:blank'); // an open connection keeps an app awake
    await until(async () => { await quick.tick(); return box.find({ id: 'shopping-list' }).asleep; }, 'asleep', 90);
  };
  await check('asleep, a visit wakes it', async () => {
    await sleep();
    await go(app, byPort);
    await app.waitForFunction(() => document.title === 'Shopping list 2');
    assert.match((await from(app, '/api/items')).text, /milk/);
  });

  await check('asleep, its webhook wakes it and the call is not lost; the notification arrives', async () => {
    await settled();
    await api('apps/shopping-list/hook', { on: true });
    const { hook } = await api('apps/shopping-list');
    await sleep();
    const r = await context.request.post(`${HOME}/hooks/shopping-list/${hook}`, { data: { text: 'from the webhook' }, timeout: 120_000 });
    assert.equal(r.status(), 202, await r.text());
    const [notice] = await until(async () => { const all = await told('Shopping list 2'); return all.length && all; }, 'the notification');
    assert.match(JSON.stringify(notice), /from the webhook/);
  });

  await check('its schedule runs it', async () => {
    await api('apps/shopping-list/schedule', { flow: 'run', cron: '* * * * *', timezone: 'UTC' });
    await until(async () => (await told('Shopping list 2')).some((n) => JSON.stringify(n).includes('on time')), 'the scheduled run', 150);
    await api('apps/shopping-list/schedule', { flow: 'run', cron: '' });
  });

  await check('another app runs out of memory and crashes: this one and Homebot answer, and that one comes back', async () => {
    const other = { id: 'rowdy', files: { 'main.py': rowdy } };
    assert.ok((await apps.test(other)).passed);
    await apps.create(other);
    const address = async () => (await box.get('rowdy')).address;
    await go(app, byPort);
    for (const bad of ['/api/memory', '/api/crash']) {
      const hit = fetch((await address()) + bad, { signal: AbortSignal.timeout(30_000) }).then(() => 'answered', () => 'died');
      assert.match((await from(app, '/api/items')).text, /milk/);
      assert.equal((await from(page, '/agents/api/workspace')).status, 200);
      assert.equal((await from(page, '/api/files')).status, 200);
      assert.equal(await hit, 'died', bad);
      await until(async () => (await box.get('rowdy')).running, `running again after ${bad}`);
    }
    const visit = await context.newPage();
    const r = await go(visit, `https://localhost:${box.find({ id: 'rowdy' }).port}/api/items`);
    assert.equal(r.status(), 200);
    await visit.close();
  });

  await go(page, `${HOME}/?app=shopping-list`);
  await page.locator('.app-pane').waitFor();
  await page.screenshot({ path: `${SHOTS}/whole-canvas.png` });
} catch (e) {
  await page.screenshot({ path: `${SHOTS}/whole-fail.png` }).catch(() => {});
  throw e;
} finally {
  await browser.close();
  stopWatch();
  for (const { id } of box.list()) await box.remove(id);
  server.closeAllConnections(); server.close();
  await db.close();
  askServer.closeAllConnections(); askServer.close();
  hub.close();
}
process.exit(0);
