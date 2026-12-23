// From an empty Apps screen, through New app with the stand-in agent, to the opened app, at both sizes.
// Against the staging stack. It deletes the stage's demo apps: restart the stand-in (test/stage.sh up) to get them back.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444', SHOTS = process.env.SHOTS || '/tmp';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [];

async function signIn(options) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'stage-passphrase-0123' }) }));
  await page.reload();
  return { context, page };
}
const api = (page, path, body) => page.evaluate(([p, b]) => fetch(`/agents/api/${p}`, b ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: b } : {}).then((r) => r.json()), [path, body && JSON.stringify(body)]);

for (const [size, options] of [['desktop', { viewport: { width: 1400, height: 860 } }], ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
  const { context, page } = await signIn(options);
  for (const a of (await api(page, 'apps')).apps) await api(page, `apps/${a.id}/delete`, {});
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => localStorage.setItem('theme', t), theme);
    await page.goto(`${BASE}/?${size === 'phone' ? 'tab=apps' : 'app=_apps'}`);
    await page.locator('.apps-none').filter({ visible: true }).waitFor();
    await page.screenshot({ path: `${SHOTS}/apps-empty-${size}-${theme}.png` });
  }
  const home = page.locator('.apps-home').filter({ visible: true });
  await home.getByRole('button', { name: 'A shopping list my family can open on their phones' }).click();
  assert.match(await home.getByLabel('What should it do?').inputValue(), /shopping list/);
  await home.getByRole('button', { name: 'Build it' }).click();
  await page.locator('.app-build', { hasText: 'trying it out' }).waitFor();
  await page.locator('.app-build', { hasText: 'passed its checks' }).waitFor();
  const ask = page.getByRole('group', { name: /Create the app/ });
  assert.match(await ask.locator('.ask-app').innerText(), /What it does\s+A list you add to[\s\S]*Page[\s\S]*Runs\s+When you use its page[\s\S]*shop-key[\s\S]*Access/);
  await page.screenshot({ path: `${SHOTS}/apps-approve-${size}.png` });
  await ask.getByRole('button', { name: 'Create it' }).click();
  const ready = page.locator('.app-ready');
  await ready.getByLabel('Value for shop-key').fill('abc');
  assert.equal(await ready.locator('.app-open').count(), 0, 'not before its secrets are in');
  await ready.getByRole('button', { name: 'Save' }).click();
  await ready.locator('.app-open').waitFor();
  await page.screenshot({ path: `${SHOTS}/apps-ready-${size}.png` });
  const [app] = await Promise.all([context.waitForEvent('page'), ready.locator('.app-open').click()]);
  await app.locator('h1', { hasText: 'Shopping list' }).waitFor();
  await app.close();
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => localStorage.setItem('theme', t), theme);
    await page.goto(`${BASE}/?${size === 'phone' ? 'tab=apps' : 'app=_apps'}`);
    const card = home.getByRole('group', { name: 'Shopping list' });
    await card.waitFor();
    assert.match(await card.innerText(), /Running[\s\S]*Its page[\s\S]*Has not run yet/);
    await page.screenshot({ path: `${SHOTS}/apps-cards-${size}-${theme}.png` });
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll');
  for (const s of (await api(page, 'workspace')).sessions || []) await api(page, `sessions/${s.id}/close`, {});
  await context.close();
  console.log('ok -', size);
}
assert.deepEqual(errors, []);
await browser.close();
