// The Apps screen against the staging stack (stand-in apps service, no Prefect needed).
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];
const page = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1400, height: 860 } })).newPage();
page.setDefaultTimeout(5000);
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(BASE);
await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'stage-passphrase-0123' }) }));
await page.reload();
const check = async (name, fn) => { try { await fn(); console.log('ok -', name); } catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 4).join(' | ')); } };

await check('the Apps rail button lists the apps with their schedule', async () => {
  await page.getByRole('button', { name: 'Apps', exact: true }).click();
  const row = page.locator('.app-row', { hasText: 'Morning weather' });
  await row.waitFor();
  assert.match(await row.innerText(), /0 7 \* \* \*/);
});
await check('the Apps tab opens a dashboard: run bars, state counts, runs by app, steps and the worker', async () => {
  const dash = page.getByRole('region', { name: 'Apps overview' });
  await dash.waitFor();
  await dash.locator('.run-bar').first().waitFor();
  assert.match(await dash.locator('.state-tab[aria-label^="Completed"]').getAttribute('aria-label'), /Completed: [1-9]/);
  await dash.locator('.app-group', { hasText: 'Morning weather' }).waitFor();
  assert.match(await dash.locator('.steps-card').innerText(), /6/);
  await dash.locator('.worker-row', { hasText: 'Worker running' }).waitFor();
  await dash.locator('.app-group button').first().click();
  await dash.getByRole('button', { name: 'Open app' }).waitFor();
});
await check('opening an app shows its run and the steps of that run', async () => {
  await page.locator('.app-row', { hasText: 'Morning weather' }).click();
  await page.waitForURL(/app=weather/);
  await page.locator('.app-pane').getByText('Needs a secret: weather-key').waitFor();
  await page.locator('.app-run button').first().click();
  await page.locator('.app-steps').getByText('fetch').waitFor();
});
await check('Run now adds a run', async () => {
  const before = await page.locator('.app-run').count();
  await page.getByRole('button', { name: 'Run now' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.app-run').length > n, before, { timeout: 12000 });
});
await check('a secret can be added, which clears the warning, and removed', async () => {
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.getByLabel('Secret name').fill('weather-key');
  await page.getByLabel('Secret value').fill('abc');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByText('used here').waitFor();
  assert.equal(await page.locator('.app-need').count(), 0);
  await page.getByRole('button', { name: 'Remove weather-key' }).click();
  await page.getByText('used here').waitFor({ state: 'detached' });
});
await check('pausing and the code tab', async () => {
  await page.getByRole('switch', { name: 'Enabled' }).click();
  await page.locator('.app-row', { hasText: 'Paused' }).waitFor();
  await page.getByRole('tab', { name: 'Code' }).click();
  await page.locator('.app-code').getByText('def run').waitFor();
});
await check('deleting returns to the list', async () => {
  await page.getByRole('tab', { name: 'Settings' }).click();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Delete app' }).click();
  await page.locator('.apps-empty').waitFor();
});
await page.screenshot({ path: `${process.env.SHOTS || '/tmp'}/apps.png` });
assert.deepEqual(errors, []);
await browser.close();
if (failed.length) { console.log('FAILED:', failed.join('; ')); process.exit(1); }
