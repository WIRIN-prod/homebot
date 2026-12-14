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
await check('an app opens on its status, what it said last time, and what it still needs', async () => {
  await page.locator('.app-row', { hasText: 'Morning weather' }).click();
  await page.waitForURL(/app=weather/);
  assert.equal((await page.locator('.app-status-title').innerText()).trim(), 'Last run succeeded');
  assert.match(await page.locator('.app-status').innerText(), /Every day at 07:00/);
  assert.match(await page.locator('.app-need').innerText(), /weather-key/);
  assert.equal(await page.getByRole('button', { name: 'Run now' }).isDisabled(), true);
  assert.match(await page.locator('.app-output').innerText(), /forecast sent to you/);
  assert.doesNotMatch(await page.locator('.app-output').innerText(), /Beginning flow run/);
});
await check('a missing secret is added in place, and then it can run', async () => {
  await page.getByLabel('Value for weather-key').fill('abc');
  await page.locator('.app-need').getByRole('button', { name: 'Save' }).click();
  await page.locator('.app-need').waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('button', { name: 'Run now' }).isDisabled(), false);
});
await check('Run now adds a run to the history', async () => {
  await page.getByRole('tab', { name: 'Runs' }).click();
  const before = await page.locator('.app-run').count();
  await page.getByRole('button', { name: 'Run now' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.app-run').length > n, before, { timeout: 12000 });
  await page.locator('.app-run button').first().click();
  await page.locator('.app-steps').getByText('fetch').waitFor();
});
await check('the schedule has presets and is shown in words; settings come as a form and are kept', async () => {
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Weekdays at 09:00' }).click();
  assert.equal(await page.getByLabel('Cron').inputValue(), '0 9 * * 1-5');
  await page.getByRole('button', { name: 'Save schedule' }).click();
  await page.waitForFunction(() => /Weekdays at 09:00/.test(document.querySelector('.app-status')?.innerText || ''), null, { timeout: 12000 });
  await page.getByLabel('city').fill('Mumbai');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await page.waitForTimeout(1200);
  await page.reload();
  await page.getByRole('tab', { name: 'Settings' }).click();
  assert.equal(await page.getByLabel('city').inputValue(), 'Mumbai');
});
await check('a failed run shows the error and a button that asks Claude to fix it in a new chat', async () => {
  await page.evaluate(() => fetch('/agents/api/apps/weather/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parameters: { fail: true } }) }));
  await page.locator('.app-failed').waitFor({ timeout: 12000 });
  assert.match(await page.locator('.app-failed').innerText(), /RuntimeError: boom/);
  assert.equal((await page.locator('.app-status-title').innerText()).trim(), 'Last run failed');
  await page.getByRole('button', { name: 'Ask Claude to fix it' }).click();
  await page.waitForURL(/new=/);
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((t) => /failed .* with: RuntimeError: boom/.test(t.value)), null, { timeout: 8000 });
});
await check('Change with agent opens a chat that already names the app', async () => {
  await page.locator('.app-row', { hasText: 'Morning weather' }).click();
  await page.waitForURL(/app=weather/);
  await page.getByRole('button', { name: 'Change with agent' }).click();
  await page.waitForURL(/new=/);
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((t) => /Change my Homebot app .Morning weather. \(id weather\)/.test(t.value)), null, { timeout: 8000 });
});
await check('pausing shows as paused; the code tab shows the program; deleting returns to the list', async () => {
  await page.locator('.app-row', { hasText: 'Morning weather' }).click();
  await page.waitForURL(/app=weather/);
  await page.getByRole('switch', { name: 'Enabled' }).click();
  await page.waitForFunction(() => document.querySelector('.app-status-title')?.innerText.trim() === 'Paused', null, { timeout: 12000 });
  await page.getByRole('tab', { name: 'Code' }).click();
  await page.locator('.app-code').getByText('def run').waitFor();
  await page.getByRole('button', { name: 'More' }).click();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('menuitem', { name: 'Delete app' }).click();
  await page.locator('.apps-empty').waitFor();
});
await page.screenshot({ path: `${process.env.SHOTS || '/tmp'}/apps.png` });
assert.deepEqual(errors, []);
await browser.close();
if (failed.length) { console.log('FAILED:', failed.join('; ')); process.exit(1); }
