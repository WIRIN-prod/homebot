// The phone layout at 390x844 against the staging stack (test/stage.sh up): four tabs, swipes, pushed screens and Back.
// Failures are collected, so one run shows all of them.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;
const DOCS = `${STAGE}/docs`;
const PHONE = { ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' };
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];

const ctx = await browser.newContext(PHONE);
const page = await ctx.newPage();
page.setDefaultTimeout(5000);
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(BASE);
assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
const post = (path, body, method = 'POST') => page.evaluate(([p, b, m]) => fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json().catch(() => ({}))), [path, body, method]);
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 4).join(' | ')); }
};
// a fresh phone, as when a notification or a shared link opens the app cold
const cold = async (options = {}) => {
  const c = await browser.newContext({ ...PHONE, ...options, storageState: await ctx.storageState() });
  const p = await c.newPage(); p.setDefaultTimeout(5000); p.on('pageerror', (e) => errors.push(e.message));
  return [c, p];
};
// a real finger: a horizontal touch drag across the element (synthesizeScrollGesture's touch source does not scroll here)
const swipe = async (p, selector, dx) => {
  const box = await p.locator(selector).first().boundingBox();
  const cdp = await p.context().newCDPSession(p);
  const x = Math.round(box.x + box.width / 2 - dx / 2), y = Math.round(box.y + Math.min(box.height / 2, 300));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 10, y }] }); await p.waitForTimeout(16); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await p.waitForTimeout(800);
};

await post('/agents/api/projects', { projects: [{ id: 'pocket', label: 'Pocket', cwd: DOCS, fav: true }] });
const { session } = await post('/agents/api/sessions', { provider: 'claude', cwd: DOCS, project: 'pocket' });
await post(`/agents/api/sessions/${session.id}`, { name: 'pocket chat' });
await post('/tmux/api/sessions/phterm', null, 'DELETE');
await post('/tmux/api/sessions', { name: 'phterm', cwd: DOCS, project: 'pocket' });

const bar = (p) => p.getByRole('navigation', { name: 'Tabs' });

await check('phone shows four tabs and starts on Projects', async () => {
  await page.goto(BASE); await page.waitForTimeout(700);
  const names = await bar(page).getByRole('button').evaluateAll((els) => els.map((e) => e.textContent.trim()));
  assert.deepEqual(names, ['Projects', 'Overview', 'Apps', 'Settings']);
  assert.equal(await bar(page).getByRole('button', { name: 'Projects', exact: true }).getAttribute('aria-current'), 'page');
  assert.equal(await page.locator('.status-bar').count(), 0, 'no status bar');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, 'no sideways page scroll');
  await page.screenshot({ path: `${SHOTS}/phone-projects.png` });
});

await check('swiping left moves to Overview and the URL says tab=overview with no new history entry', async () => {
  await page.goto(BASE); await page.waitForTimeout(700);
  const before = await page.evaluate(() => history.length);
  await swipe(page, '.phone-pager', -300);
  await page.waitForURL(/tab=overview/);
  assert.equal(await page.evaluate(() => history.length), before, 'replaced, not pushed');
  assert.equal(await bar(page).getByRole('button', { name: 'Overview', exact: true }).getAttribute('aria-current'), 'page');
  // a tap on a tab goes there too, and a reload stays on it
  await bar(page).getByRole('button', { name: 'Apps', exact: true }).tap();
  await page.waitForURL(/tab=apps/);
  await page.reload(); await page.waitForTimeout(900);
  assert.equal(await bar(page).getByRole('button', { name: 'Apps', exact: true }).getAttribute('aria-current'), 'page');
  assert.ok(await page.evaluate(() => { const el = document.querySelector('.phone-pager'); return Math.abs(el.scrollLeft - 2 * el.clientWidth) < 2; }), 'the pager shows Apps');
  assert.equal(await page.evaluate(() => history.length), before);
});

await check('a deep link opens a pushed screen and Back returns to the tab', async () => {
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?s=${session.id}`);
    await p.locator('.phone-stack .chat-pane').waitFor();
    assert.equal(await bar(p).isVisible(), false, 'the pushed screen covers the tab bar');
    await p.screenshot({ path: `${SHOTS}/phone-chat.png` });
    await p.goBack();
    await p.locator('.phone-stack .chat-pane').waitFor({ state: 'detached' });
    assert.doesNotMatch(p.url(), /s=/);
    assert.equal(await bar(p).getByRole('button', { name: 'Projects', exact: true }).getAttribute('aria-current'), 'page');
    // the header's back arrow pops a screen pushed from the tab
    await p.locator('.phone-pager .chat-row', { hasText: 'pocket chat' }).locator('.session-open').first().tap();
    await p.locator('.phone-stack .chat-pane').waitFor();
    await p.locator('.phone-stack').getByRole('button', { name: 'Back', exact: true }).first().tap();
    await p.locator('.phone-stack .chat-pane').waitFor({ state: 'detached' });
    await bar(p).waitFor();
  } finally { await c.close(); }
});

await check('a sideways swipe in a terminal does not change tab', async () => {
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?term=phterm`);
    await p.locator('.phone-stack .xterm').waitFor();
    await p.waitForTimeout(800);
    await swipe(p, '.xterm', -300);
    await swipe(p, '.term-keys', -300);
    assert.doesNotMatch(p.url(), /tab=overview/);
    assert.ok(await p.locator('.phone-stack .xterm').isVisible(), 'the terminal is still open');
  } finally { await c.close(); }
});

await check('reduced motion makes push instant', async () => {
  const [c, p] = await cold({ reducedMotion: 'reduce' });
  try {
    await p.goto(BASE); await p.waitForTimeout(700);
    await p.locator('.phone-pager .chat-row', { hasText: 'pocket chat' }).locator('.session-open').first().tap();
    const ms = await p.locator('.phone-stack .push-in').evaluate((e) => parseFloat(getComputedStyle(e).animationDuration) * 1000);
    assert.ok(ms <= 0.01, `duration ${ms}ms`);
  } finally { await c.close(); }
});

await post(`/agents/api/sessions/${session.id}/close`, {});
await post('/tmux/api/sessions/phterm', null, 'DELETE');
await browser.close();
if (errors.length) failed.push(`page errors: ${errors.join('; ')}`);
if (failed.length) { console.log(`${failed.length} failed`); process.exit(1); }
console.log('all phone checks passed');
