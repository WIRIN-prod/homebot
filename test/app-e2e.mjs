// The web side of the Android app, against the staging stack: a stand-in for the native bridge.
//   APK_DIR=<folder with homebot.apk and homebot.version> test/stage.sh up
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const DOCS = `${process.env.STAGE_DIR || '/tmp/homebot-stage'}/docs`;
const asset = (name) => readFileSync(new URL(`../android/app/src/main/assets/${name}`, import.meta.url), 'utf8').trim();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [];
const check = async (name, fn) => { await fn(); console.log('ok -', name); };

async function open(app) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1400, height: 860 } });
  if (app) await context.addInitScript((version) => {
    const told = (window.told = { notices: [], asked: 0, volume: null, allowed: false, shown: -1 });
    window.HomebotNative = {
      version: () => version, canNotify: () => told.allowed,
      askNotify: () => { told.asked++; told.allowed = true; window.dispatchEvent(new Event('homebot-permission')); },
      notify: (title, body, tag, url) => told.notices.push({ title, body, tag, url }),
      ...(version >= '1.3.3' && { notifyAs: (channel, title, body, tag, url) => told.notices.push({ channel, title, body, tag, url }) }),
      // KeepAlive.java's side: the choices it was given, and the newest notice either side has shown
      ...(version >= '1.4.0' && {
        watch: (on, off) => { told.watch = { on, off }; },
        noticed: (id) => { const before = told.shown; told.shown = Math.max(before, id); return before; },
      }),
      setVolumeScroll: (on) => { told.volume = on; },
    };
  }, app);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  return page;
}
const signIn = async (page) => {
  await page.locator('#email').fill('stage@example.test');
  await page.locator('#password').fill('stage-passphrase-0123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('.home').waitFor({ timeout: 15000 });
};
const side = (page) => page.locator('[data-sidebar="sidebar"]');
const status = (page, url) => page.evaluate((u) => fetch(u).then((r) => r.status), url);

try {
  const web = await open();
  await check('signed out: the app cannot be downloaded or asked about', async () => {
    assert.equal(await status(web, '/api/app'), 401);
    assert.equal(await status(web, '/api/app?file=1'), 401);
  });
  await signIn(web);
  // the Settings button, then a row of its list; what the screen holds is in `screen`
  const settings = async (page, row = 'About') => {
    await side(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await side(page).getByRole('button', { name: row, exact: true }).click();
  };
  const screen = (page) => page.locator('.settings-screen');
  await check('in a browser: the menu downloads the APK', async () => {
    await settings(web);
    const [download] = await Promise.all([web.waitForEvent('download'), screen(web).getByRole('link', { name: 'Get the Android app' }).click()]);
    assert.equal(download.suggestedFilename(), 'homebot.apk');
    assert.equal(await screen(web).getByText('Volume keys scroll').count(), 0);
  });
  await check('a downloaded note keeps its name and comes from the server', async () => {
    await web.goto(`${BASE}/?file=README.md`);
    const [download] = await Promise.all([web.waitForEvent('download'), web.getByRole('button', { name: 'Download this file' }).click()]);
    assert.equal(download.suggestedFilename(), 'README.md');
    assert.match(download.url(), /\/api\/raw\?path=README\.md&download=1$/);
  });

  const old = await open('0.9.0');
  await signIn(old);
  await check('an older app is offered the update', async () => {
    await settings(old);
    await screen(old).getByRole('link', { name: /^Update app to / }).waitFor();
  });
  await check('volume keys can be turned off and stay off', async () => {
    assert.equal(await old.evaluate(() => window.told.volume), true);
    await screen(old).getByRole('button', { name: 'Volume keys scroll: on' }).click();
    assert.equal(await old.evaluate(() => window.told.volume), false);
    await old.reload();
    await settings(old);
    await screen(old).getByRole('button', { name: 'Volume keys scroll: off' }).waitFor();
    assert.equal(await old.evaluate(() => window.told.volume), false);
  });
  await check('the back button closes what is open, and otherwise leaves it to history', async () => {
    assert.equal(await old.evaluate(asset('back.js')), false);
    await old.keyboard.press('/');
    await old.locator('[role=dialog]').waitFor();
    assert.equal(await old.evaluate(asset('back.js')), true);
    await old.locator('[role=dialog]').waitFor({ state: 'detached' });
  });
  await check('in the app, notifications are on by default: permission is asked once, on first load', async () => {
    const fresh = await open('1.3.1');
    await signIn(fresh);
    assert.equal(await fresh.evaluate(() => window.told.asked), 1);
    assert.equal(await fresh.evaluate(() => localStorage.getItem('homebot-notify')), 'on');
    await fresh.reload();
    await fresh.locator('.home').waitFor({ timeout: 15000 });
    assert.equal(await fresh.evaluate(() => window.told.asked), 0);
    await fresh.context().close();
  });
  await check('a finished agent is told to the phone with its chat link, and the switch turns it off', async () => {
    const id = await old.evaluate((cwd) => fetch('/agents/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'claude', cwd }) }).then((r) => r.json()).then((r) => r.session.id), DOCS);
    await old.goto(`${BASE}/?s=${id}`);
    await old.evaluate(() => { window.told.allowed = true; Object.defineProperty(document, 'hidden', { get: () => true }); });
    const pane = old.locator('.chat-pane');
    await pane.getByRole('textbox', { name: 'Message' }).fill('edit the note');
    await pane.getByLabel('Send', { exact: true }).click();
    await old.waitForFunction(() => window.told.notices.length > 0, null, { timeout: 15000 });
    const [notice] = await old.evaluate(() => window.told.notices);
    assert.match(notice.title, /^(Done|Needs you): /);
    assert.ok(notice.tag);
    assert.equal(notice.url, `${BASE}/?s=${encodeURIComponent(id)}`);
    await old.evaluate(() => localStorage.setItem('homebot-notify', 'off'));
    await old.reload();
    await old.evaluate(() => { window.told.allowed = true; Object.defineProperty(document, 'hidden', { get: () => true }); });
    await pane.getByRole('textbox', { name: 'Message' }).fill('edit the note again');
    await pane.getByLabel('Send', { exact: true }).click();
    await old.waitForTimeout(8000);
    assert.equal(await old.evaluate(() => window.told.notices.length), 0);
  });
  const failRun = (page) => page.evaluate(() => fetch('/agents/api/apps/weather/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parameters: { fail: true } }) }).then((r) => r.status));
  const hide = (page) => page.evaluate(() => { window.told.allowed = true; Object.defineProperty(document, 'hidden', { get: () => true }); });
  await check('a finished chat and a question each go to their own channel, with the link to the chat', async () => {
    const phone = await open('1.3.3');
    await signIn(phone);
    const id = await phone.evaluate((cwd) => fetch('/agents/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'claude', cwd }) }).then((r) => r.json()).then((r) => r.session.id), DOCS);
    await phone.goto(`${BASE}/?s=${id}`);
    await hide(phone);
    const pane = phone.locator('.chat-pane');
    for (const [text, channel, title] of [['edit the note', 'finished', /^Done: /], ['which colour', 'needs_you', /^Needs you: /]]) {
      await phone.evaluate(() => { window.told.notices.length = 0; });
      await pane.getByRole('textbox', { name: 'Message' }).fill(text);
      await pane.getByLabel('Send', { exact: true }).click();
      await phone.waitForFunction(() => window.told.notices.length > 0, null, { timeout: 15000 });
      const notices = await phone.evaluate(() => window.told.notices);
      assert.equal(notices.length, 1);
      assert.equal(notices[0].channel, channel);
      assert.match(notices[0].title, title);
      assert.equal(notices[0].url, `${BASE}/?s=${encodeURIComponent(id)}`);
    }
    await phone.context().close();
  });
  await check("in a browser: a question's toast goes once answered, and the chat on show gets none", async () => {
    const web = await open();
    await signIn(web);
    await web.waitForFunction(() => localStorage.getItem('homebot-notice') !== null);
    const post = (url, body) => web.evaluate(([u, b]) => fetch(`/agents/api/${u}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json()), [url, body]);
    const { session } = await post('sessions', { provider: 'claude', cwd: DOCS, name: 'toasted' });
    const { chat } = await post(`sessions/${session.id}/send`, { text: 'which colour' });
    const toast = web.locator('.notice', { hasText: 'Needs you: toasted' });
    await toast.waitFor({ timeout: 15000 });
    assert.equal(await web.locator('.notice').count(), 1);
    const { sessions } = await web.evaluate(() => fetch('/agents/api/workspace').then((r) => r.json()));
    await post(`chats/${chat}/answer`, { askId: sessions.find((s) => s.id === session.id).ask.id, decision: 'allow', answers: { q: ['Red'] } });
    await toast.waitFor({ state: 'detached', timeout: 15000 });
    await web.locator('.notice', { hasText: 'Done: toasted' }).waitFor({ timeout: 15000 });
    await web.goto(`${BASE}/?s=${session.id}`);
    await web.locator('.chat-pane').waitFor();
    await web.waitForTimeout(4000);
    await post(`sessions/${session.id}/send`, { text: 'hello' });
    await web.waitForTimeout(7000);
    assert.equal(await web.locator('.notice').count(), 0);
    await web.context().close();
  });
  await check('a failed app run is told to the phone once, also after a reload, with the link to the app', async () => {
    const phone = await open('1.3.3');
    await signIn(phone);
    await phone.waitForFunction(() => localStorage.getItem('homebot-notice') !== null);
    await hide(phone);
    assert.equal(await failRun(phone), 200);
    await phone.waitForFunction(() => window.told.notices.length > 0, null, { timeout: 15000 });
    await phone.waitForTimeout(4000); // another poll
    const notices = await phone.evaluate(() => window.told.notices);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].channel, 'apps');
    assert.equal(notices[0].title, 'App failed: weather');
    assert.match(notices[0].body, /boom/);
    assert.equal(notices[0].url, `${BASE}/?app=weather`);
    await phone.reload();
    await hide(phone);
    await phone.waitForTimeout(5000);
    assert.equal(await phone.evaluate(() => window.told.notices.length), 0);
    await phone.context().close();
  });
  await check('the app knows this device\'s choices, and what it showed by itself is not shown again by the page', async () => {
    const phone = await open('1.4.0');
    const watching = (on, off) => phone.waitForFunction(([a, b]) => window.told.watch?.on === a && window.told.watch.off === b, [on, off], { timeout: 15000 });
    await signIn(phone);
    await watching(true, '');
    await phone.waitForFunction(() => window.told.shown >= 0);
    await settings(phone, 'Notifications');
    await screen(phone).getByRole('switch', { name: 'Usage restored' }).click();
    await watching(true, 'usage');
    await phone.reload();
    await watching(true, 'usage');
    await hide(phone);
    await phone.waitForFunction(() => window.told.shown >= 0);
    // what the service does: asks, marks, posts
    const look = (after) => phone.evaluate((a) => fetch(`/agents/api/notices?off=usage&after=${a}`).then((r) => r.json()), after);
    const before = await phone.evaluate(() => window.told.shown);
    await phone.evaluate(() => { window.told.shown = Number.MAX_SAFE_INTEGER; }); // the app is always first
    assert.equal(await failRun(phone), 200);
    let found;
    for (let i = 0; i < 20 && !found?.notices.length; i++) { found = await look(before); await phone.waitForTimeout(500); }
    assert.deepEqual(found.notices.map((n) => [n.channel, n.title, n.url]), [['apps', 'App failed: weather', '/?app=weather']]);
    await phone.waitForTimeout(5000);
    assert.equal(await phone.evaluate(() => window.told.notices.length), 0);
    await settings(phone);
    await side(phone).getByRole('button', { name: 'Lock', exact: true }).click();
    await watching(false, '');
    await phone.context().close();
  });
  await check('in a browser: older notices stay away, a new one shows as a toast and opens the app', async () => {
    const fresh = await open();
    await signIn(fresh);
    await fresh.waitForFunction(() => Number(localStorage.getItem('homebot-notice')) > 0);
    assert.equal(await fresh.locator('.notice').count(), 0);
    assert.equal(await failRun(fresh), 200);
    const toast = fresh.locator('.notice', { hasText: 'App failed: weather' });
    await toast.waitFor({ timeout: 15000 });
    await toast.getByRole('button', { name: 'Open' }).click();
    await fresh.waitForURL(/app=weather/);
    await fresh.locator('.app-status').waitFor();
    // what a tapped system notification sends to the page
    await fresh.goto(BASE);
    await fresh.locator('.home').waitFor();
    await fresh.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { homebot: 'open', key: 'notice:1', url: '/?app=weather' } })));
    await fresh.waitForURL(/app=weather/);
    await fresh.context().close();
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
