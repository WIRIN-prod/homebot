// Apps at their own addresses, in a real browser through the stage's Caddy, with real containers.
// Run it with: test/stage.sh up && test/stage.sh gate
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createAppBox } from '../agents/app-box.js';

assert.match(process.env.HOMEBOT_APP_PREFIX || '', /stage/, 'run me with test/stage.sh gate, never against live apps');
const HOME = 'https://localhost:18444';
const box = createAppBox();
const sample = (name) => {
  const root = new URL(`../apps-runtime/examples/${name}`, import.meta.url).pathname;
  return Object.fromEntries(fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name !== 'app.json')
    .map((f) => [path.relative(root, path.join(f.parentPath, f.name)), fs.readFileSync(path.join(f.parentPath, f.name), 'utf8')]));
};
// an app that tells what it was sent, and tries to set and clear cookies
const nosy = `from fastapi import Request, Response, WebSocket
from homebot import app

@app.get("/api/headers")
def headers(request: Request, response: Response):
    response.set_cookie("__Host-homebot_session", "from-the-app", secure=True)
    response.headers["clear-site-data"] = '"cookies"'
    return dict(request.headers)

@app.websocket("/api/live")
async def live(socket: WebSocket):
    await socket.accept()
    await socket.send_json(dict(socket.headers))
    await socket.close()
`;
const make = async (id, files) => {
  const tested = await box.test({ id, files });
  assert.ok(tested.passed, tested.output);
  return box.create({ id, files });
};

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const context = await browser.newContext({ ignoreHTTPSErrors: true });
const page = await context.newPage();
page.setDefaultTimeout(10_000);
// Chrome gives up loads when a container starting adds a network interface on this machine; that is this test's doing.
// A dropped script leaves a page that never comes alive, so those count too.
let dropped = 0;
page.on('requestfailed', (r) => { if (r.failure()?.errorText.includes('ERR_NETWORK_CHANGED')) dropped++; });
const load = page.goto.bind(page);
page.goto = async (url, options) => {
  for (let tries = 1; ; tries++) {
    const before = dropped;
    try {
      const response = await load(url, options);
      await page.waitForLoadState('networkidle');
      if (dropped === before || tries === 5) return response;
    } catch (e) { if (tries === 5 || !/ERR_NETWORK_CHANGED|chrome-error/.test(e.message)) throw e; }
    await new Promise((ok) => setTimeout(ok, 1000));
  }
};
// a failure says which page was showing: a load that fails here looks like many different things
const check = async (name, fn) => {
  await fn().catch(async (e) => { console.log(`NOT OK - ${name}, at ${page.url()}: ${(await page.locator('body').innerText().catch((x) => x.message)).slice(0, 400)}`); throw e; });
  console.log('ok -', name);
};
const body = () => page.locator('body').innerText();
// a request the page itself makes; 'blocked' when the browser will not let it read the answer
const from = (url, init) => page.evaluate(async ([url, init]) => {
  try { const r = await fetch(url, init); return { status: r.status, text: await r.text() }; } catch { return 'blocked'; }
}, [url, init || {}]);
const signIn = () => from('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) });

try {
  for (const { id } of box.list()) await box.remove(id);
  const todo = await make('todo', sample('todo'));
  const bad = await make('hostile', { 'main.py': nosy, 'ui/index.html': '<!doctype html><title>Hostile</title><p>hostile</p>' });
  const byName = 'https://todo.localhost:18444', byPort = `https://localhost:${todo.port}`, byIp = `https://127.0.0.1:${todo.port}`;
  const entered = [];
  context.on('request', (r) => { if (r.url().includes('/_homebot/enter')) entered.push(r.url()); });

  await check('signed out, an app shows Homebot’s sign-in, and signing in goes on to the app', async () => {
    for (let tries = 1; ; tries++) {
      await page.goto(byPort);
      if (tries > 1 && new URL(page.url()).origin !== HOME) break; // signed in after all
      assert.equal(new URL(page.url()).origin, HOME);
      await page.waitForLoadState('networkidle'); // typed before the page is alive, it would not be seen
      const before = dropped;
      try {
        await page.getByLabel('Email').fill('stage@example.test');
        await page.getByLabel('Password', { exact: true }).fill('stage-passphrase-0123');
        await page.getByRole('button', { name: 'Sign in' }).click();
        await page.waitForURL(`${byPort}/`);
        break;
      } catch (e) { if (tries === 3 || dropped === before) throw e; } // only a dropped load is tried again
    }
    assert.equal(await page.title(), 'To-do');
  });
  await check('signed in, it opens by name and by port, and saves data', async () => {
    await page.goto(byName);
    assert.equal(await page.title(), 'To-do');
    const added = await from('/api/items', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'water the plants' }) });
    assert.match(added.text, /water the plants/);
    await page.goto(byPort);
    assert.match((await from('/api/items')).text, /water the plants/);
  });
  await check('by IP address too, after signing in there', async () => {
    await page.goto(byIp);
    await page.waitForLoadState('networkidle'); // typed before the page is alive, it would not be seen
    await page.getByLabel('Email').fill('stage@example.test');
    await page.getByLabel('Password', { exact: true }).fill('stage-passphrase-0123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL(`${byIp}/`);
  });
  await check('a token works once', async () => {
    assert.ok(entered.length >= 3);
    await page.goto(entered[0]);
    assert.match(await body(), /no longer works/);
  });
  await check('an unknown name or port says there is no such app', async () => {
    for (const url of ['https://nope.localhost:18444', 'https://localhost:18607']) {
      assert.equal((await page.goto(url)).status(), 404);
      assert.match(await body(), /No such app/);
    }
  });
  await check('an app never sees a cookie, cannot set one, and is not told where a visitor wants to go', async () => {
    await page.goto(`https://localhost:${bad.port}`);
    const before = (await context.cookies()).map((c) => c.name).sort();
    assert.ok(before.includes('__Host-homebot_session') && before.includes('__Host-homebot_app_hostile'));
    const seen = JSON.parse((await from('/api/headers', { headers: { 'x-homebot-upstream': '127.0.0.1:13001' } })).text);
    assert.equal(seen.cookie, undefined);
    assert.equal(seen['x-homebot-upstream'], undefined);
    const socket = await page.evaluate(() => new Promise((done) => { const ws = new WebSocket(`wss://${location.host}/api/live`); ws.onmessage = (e) => done(JSON.parse(e.data)); ws.onerror = () => done(null); }));
    assert.ok(socket, 'the app’s own WebSocket works');
    assert.equal(socket.cookie, undefined);
    const after = await context.cookies();
    assert.deepEqual(after.map((c) => c.name).sort(), before);
    assert.notEqual(after.find((c) => c.name === '__Host-homebot_session').value, 'from-the-app');
  });

  await check('a sleeping app is woken by the visit, which is held until it answers', async () => {
    const quick = createAppBox({ idle: 1 });
    await page.goto(HOME);
    for (const until = Date.now() + 60_000; !box.find({ id: 'todo' }).asleep; await new Promise((ok) => setTimeout(ok, 1000))) {
      assert.ok(Date.now() < until, 'it did not fall asleep');
      await quick.tick();
    }
    const at = Date.now();
    await page.goto(byPort);
    await page.waitForFunction(() => document.title === 'To-do', null, { timeout: 60_000 }); // by way of the "starting" page, when slow
    console.log(`   woken and shown in ${((Date.now() - at) / 1000).toFixed(1)} s`);
    assert.equal(box.find({ id: 'todo' }).asleep, undefined);
    assert.match((await from('/api/items')).text, /water the plants/);
    if (box.find({ id: 'hostile' }).asleep) await box.wake('hostile'); // the quick box puts every unused app to sleep
  });

  // Homebot and the other app, as a hostile app's page attacks them: by port (the same site, cookies sent) and by name
  for (const [how, hostile, other] of [['by port', `https://localhost:${bad.port}`, byPort], ['by name', 'https://hostile.localhost:18444', byName]]) {
    await check(`a hostile page (${how}) reads and changes nothing in Homebot or another app`, async () => {
      await page.goto(hostile);
      // the server's status for each, from DevTools: an answer the browser withholds from the page shows nowhere else
      const devtools = await context.newCDPSession(page);
      const sent = new Map(), status = new Map();
      devtools.on('Network.requestWillBeSent', (e) => sent.set(e.requestId, `${e.request.method} ${e.request.url}`));
      devtools.on('Network.responseReceivedExtraInfo', (e) => status.set(e.requestId, e.statusCode));
      await devtools.send('Network.enable');
      const targets = [`${HOME}/api/files`, `${HOME}/agents/api/workspace`, `${HOME}/tmux/api/sessions`, `${HOME}/prefect/api/health`, `${other}/api/items`];
      for (const url of targets) {
        assert.equal(await from(url, { credentials: 'include' }), 'blocked', url);
        await from(url, { credentials: 'include', mode: 'no-cors' });
      }
      for (const url of [`${HOME}/api/auth/logout`, `${HOME}/agents/api/signout`, `${HOME}/tmux/api/sessions`, `${other}/api/items`]) {
        await from(url, { method: 'POST', credentials: 'include', mode: 'no-cors', body: JSON.stringify({ text: 'planted', name: 'planted' }) });
      }
      const tried = await page.evaluate(async ([HOME, other]) => {
        const settle = (make) => new Promise((done) => { const el = make(done); if (el) document.body.append(el); setTimeout(() => done('nothing'), 3000); });
        const script = (src) => settle((done) => Object.assign(document.createElement('script'), { src, onload: () => done('loaded'), onerror: () => done('refused') }));
        const socket = (url) => settle((done) => { const ws = new WebSocket(url); ws.onopen = () => done('opened'); ws.onerror = () => done('refused'); });
        const frame = (src) => settle((done) => Object.assign(document.createElement('iframe'), { name: `f${Math.random()}`, src, onload() { let text; try { text = this.contentDocument.body.innerText; } catch { text = 'unreadable'; } done(text); } }));
        const form = (action) => {
          const f = Object.assign(document.createElement('form'), { method: 'post', action, target: 'sink' });
          document.body.append(Object.assign(document.createElement('iframe'), { name: 'sink' }), f);
          f.submit();
        };
        for (const url of [`${HOME}/api/auth/logout`, `${other}/api/items`]) { form(url); await new Promise((ok) => setTimeout(ok, 700)); }
        const opened = window.open(`${HOME}/`);
        await new Promise((ok) => setTimeout(ok, 2000));
        let inside; try { inside = opened.document.body.innerText; } catch { inside = 'unreadable'; }
        return {
          scripts: [await script(`${HOME}/agents/api/workspace`), await script(`${other}/api/items`)],
          sockets: [await socket(`${HOME.replace('https', 'wss')}/tmux/ws?s=x`), await socket(`${other.replace('https', 'wss')}/api/live`)],
          frames: [await frame(`${HOME}/`), await frame(`${other}/`)],
          inside: opened ? inside : 'unreadable',
        };
      }, [HOME, other]);
      assert.deepEqual(tried.scripts, ['refused', 'refused']);
      assert.deepEqual(tried.sockets, ['refused', 'refused']);
      for (const text of [...tried.frames, tried.inside]) assert.doesNotMatch(String(text), /water the plants|Lock|New chat|Library/);
      await page.waitForTimeout(500);
      const attacks = [...sent].filter(([, what]) => what.includes(` ${HOME}/`) || what.includes(` ${other}/`)).map(([id, what]) => [status.get(id), what]);
      await devtools.detach();
      for (const extra of context.pages().slice(1)) await extra.close();
      assert.deepEqual(attacks.filter(([code]) => code !== undefined && code !== 403), [], 'every attack was refused by the server');
      for (const url of [...targets, `${HOME}/api/auth/logout`, `${HOME}/agents/api/signout`]) assert.ok(attacks.some(([code, what]) => code === 403 && what.endsWith(` ${url}`)), `refused: ${url}\n${attacks.join('\n')}`);
      await page.goto(HOME);
      assert.equal((await from('/agents/api/workspace')).status, 200, 'still signed in');
      assert.doesNotMatch((await from('/tmux/api/sessions')).text, /planted/);
      await page.goto(byPort);
      assert.doesNotMatch((await from('/api/items')).text, /planted/);
    });
  }

  await check('a webhook call from elsewhere is not held back by the browser rule', async () => {
    const r = await context.request.post(`${HOME}/hooks/nothing/${'a'.repeat(43)}`, { headers: { origin: 'https://elsewhere.test' } });
    assert.notEqual(r.status(), 403);
  });
  await check('signing out of Homebot ends the app’s sign-in', async () => {
    await page.goto(byPort);
    assert.equal(await page.title(), 'To-do');
    await page.goto(HOME);
    await page.waitForLoadState('networkidle');
    const told = page.getByRole('button', { name: 'I understand' }); // the notice about who reads chats, when an earlier suite added people
    if (await told.isVisible()) await told.click();
    await page.locator('[data-sidebar="sidebar"]').getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Lock', exact: true }).click();
    await page.getByLabel('Email').waitFor();
    for (const url of [byPort, byName, byIp.replace('127.0.0.1', 'localhost')]) {
      await page.goto(url);
      await page.getByLabel('Email').waitFor();
      assert.equal((await context.cookies()).some((c) => c.name === '__Host-homebot_app_todo'), true, 'the app cookie is still there, and refused');
    }
  });
} finally {
  await browser.close();
  for (const { id } of box.list()) await box.remove(id);
}
