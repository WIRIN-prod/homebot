// The Apps screen against the staging stack (stand-in app platform: no docker or Prefect needed for the apps).
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];
let port = 0; // the demo app's own
const page = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1400, height: 860 } })).newPage();
page.setDefaultTimeout(5000);
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(BASE);
await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
await page.reload();
const tab = (name) => page.locator('.app-pane').getByRole('tab', { name, exact: true }).click();
const run = () => page.locator('.app-pane').getByRole('button', { name: 'Run', exact: true });
const check = async (name, fn) => { try { await fn(); console.log('ok -', name); } catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 4).join(' | ')); } };

await check('the Apps rail button lists the apps with their schedule', async () => {
  await page.getByRole('button', { name: 'Apps', exact: true }).click();
  const row = page.locator('.app-row', { hasText: 'Morning weather' });
  await row.waitFor();
  assert.match(await row.innerText(), /0 7 \* \* \*/);
});
await check('the Apps tab opens a card per app, saying its state and what starts it', async () => {
  const card = page.getByRole('region', { name: 'Apps', exact: true }).getByRole('group', { name: 'Morning weather' });
  await card.waitFor();
  assert.match(await card.innerText(), /Running[\s\S]*Every day at 07:00 · Its page[\s\S]*Last ran/);
});
await check('the Dashboard row opens one: run bars, state counts, runs by app, steps and the worker', async () => {
  await page.locator('.app-overview-row').click();
  const dash = page.getByRole('region', { name: 'Apps overview' });
  await dash.waitFor();
  await dash.locator('.run-bar').first().waitFor();
  assert.match(await dash.locator('.state-tab[aria-label^="Completed"]').getAttribute('aria-label'), /Completed: [1-9]/);
  await dash.locator('.app-group', { hasText: 'Morning weather' }).waitFor();
  assert.match(await dash.locator('.steps-card').innerText(), /[1-9]/);
  await dash.locator('.running-row', { hasText: '4 of 4 apps running' }).waitFor();
  await dash.locator('.app-group button').first().click();
  await dash.getByRole('button', { name: 'Open app' }).waitFor();
});
await check('an app opens on its status, what it said last time, and what it still needs', async () => {
  await page.locator('.app-row', { hasText: 'Morning weather' }).click();
  await page.waitForURL(/app=weather/);
  assert.equal((await page.locator('.app-status-title').innerText()).trim(), 'Last run succeeded');
  assert.match(await page.locator('.app-status').innerText(), /Every day at 07:00/);
  assert.match(await page.locator('.app-need').innerText(), /weather-key/);
  assert.equal(await run().isDisabled(), true);
  await tab('Runs');
  assert.match(await page.locator('.app-output').innerText(), /forecast sent to you/);
  await page.waitForURL(/view=runs/); // the open tab is in the address: it outlives a reload, and Back from elsewhere
  await page.reload(); await page.locator('.app-output').waitFor();
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Home', exact: true }).click(); await page.goBack(); await page.locator('.app-output').waitFor();
  await tab('Canvas'); assert.doesNotMatch(page.url(), /view=/); await tab('Runs');
});
await check('a missing secret is added in place, and then it can run', async () => {
  await page.getByLabel('Value for weather-key').fill('abc');
  await page.locator('.app-need').getByRole('button', { name: 'Save' }).click();
  await page.locator('.app-need').waitFor({ state: 'detached' });
  assert.equal(await run().isDisabled(), false);
});
await check('Run adds a run to the history', async () => {
  await tab('Runs');
  const before = await page.locator('.app-run').count();
  await run().click();
  await page.waitForFunction((n) => document.querySelectorAll('.app-run').length > n, before, { timeout: 12000 });
  await page.locator('.app-run button').first().click();
  await page.locator('.app-steps').getByText('fetch_forecast').first().waitFor();
});
await check('an old app is listed as not moved yet: it can be run, but not changed', async () => {
  await page.locator('.app-row', { hasText: 'Old digest' }).locator('.app-old').waitFor();
  await page.locator('.app-row', { hasText: 'Old digest' }).click();
  await page.locator('.app-not-moved').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Change with agent' }).count(), 0);
  assert.equal(await page.getByRole('tab', { name: 'Settings' }).count(), 0);
  assert.equal(await run().isDisabled(), false);
  assert.equal(await page.getByRole('tab', { name: 'Canvas' }).count(), 0, 'nothing to draw it from');
  await page.locator('.app-row', { hasText: 'Morning weather' }).click();
  await page.waitForURL(/app=weather/);
});
await check('the schedule has presets and is shown in words; settings come as a form and are kept', async () => {
  await tab('Settings');
  await page.getByRole('button', { name: 'Weekdays at 09:00' }).click();
  assert.equal(await page.getByLabel('Cron').inputValue(), '0 9 * * 1-5');
  await page.getByRole('button', { name: 'Save schedule' }).click();
  await page.waitForFunction(() => /Weekdays at 09:00/.test(document.querySelector('.app-status')?.innerText || ''), null, { timeout: 12000 });
  await page.getByLabel('city').fill('Mumbai');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await page.waitForTimeout(1200);
  await page.reload();
  await tab('Settings');
  assert.equal(await page.getByLabel('city').inputValue(), 'Mumbai');
});
await check('the Notifications switch turns an app\'s notifications off, and it stays off', async () => {
  await tab('Settings');
  const bell = page.getByRole('switch', { name: 'Notifications', exact: true });
  assert.equal(await bell.getAttribute('aria-checked'), 'true');
  await bell.click();
  await page.waitForFunction(() => document.querySelector('.app-access [aria-label="Notifications"]')?.getAttribute('aria-checked') === 'false');
  await page.reload();
  await tab('Settings');
  await bell.waitFor();
  assert.equal(await bell.getAttribute('aria-checked'), 'false');
});
await check('a failed run shows the error and a button that asks Claude to fix it in a new chat', async () => {
  await page.evaluate(() => fetch('/agents/api/apps/weather/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parameters: { fail: true } }) }));
  await page.locator('.app-failed').waitFor({ timeout: 12000 });
  assert.match(await page.locator('.app-failed').innerText(), /RuntimeError: boom/);
  assert.equal((await page.locator('.app-status-title').innerText()).trim(), 'Last run failed');
  await page.getByRole('button', { name: 'Ask Claude to fix it' }).click();
  await page.waitForURL(/new=/);
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((t) => /failed on[\s\S]*<app-output>\nRuntimeError: boom[\s\S]*<\/app-output>/.test(t.value)), null, { timeout: 8000 });
});
await check('Change with agent opens a chat that already names the app', async () => {
  await page.getByRole('button', { name: 'Apps', exact: true }).click(); // the chat brought the Chats list with it
  await page.locator('.app-row', { hasText: 'Morning weather' }).click();
  await page.waitForURL(/app=weather/);
  await page.getByRole('button', { name: 'Change with agent' }).click();
  await page.waitForURL(/new=/);
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((t) => /Change my Homebot app .Morning weather. \(id weather\)/.test(t.value)), null, { timeout: 8000 });
});
await check('Runs lists every Prefect flow run, Prefect-style, with a chart and filters', async () => {
  await page.getByRole('button', { name: 'Apps', exact: true }).click();
  await page.locator('.app-runs-row').click();
  const view = page.locator('.runs-view');
  await view.locator('.run-card').first().waitFor();
  await page.evaluate(() => fetch('/agents/api/apps/digest/run', { method: 'POST', body: '{}' }));
  await page.locator('.app-overview-row').click();
  await page.locator('.app-runs-row').click();
  await view.locator('.run-card', { hasText: 'digest' }).first().waitFor();
  assert.ok(await view.locator('.run-dot').count() >= 2, 'one dot per run');
  assert.match(await view.innerText(), /quiet-lynx/, 'a run outside any app is listed too');
  assert.match(await view.locator('.run-card', { hasText: 'digest' }).first().innerText(), /Parameter[\s\S]*Task run/);
  await view.getByRole('radio', { name: 'Failed' }).or(view.getByRole('button', { name: 'Failed', exact: true })).first().click();
  assert.doesNotMatch(await view.innerText(), /quiet-lynx/);
  await view.getByRole('radio', { name: 'All' }).or(view.getByRole('button', { name: 'All', exact: true })).first().click();
  await view.getByLabel('Search by flow run name').fill('lynx');
  assert.equal(await view.locator('.run-card').count(), 1);
});
await check('a run opens on its logs, task runs and parameters', async () => {
  await page.locator('.runs-view .run-name', { hasText: 'quiet-lynx' }).click();
  const run = page.locator('.run-view');
  await run.locator('.run-title', { hasText: 'quiet-lynx' }).waitFor(); // the title comes with the run's details: wait for it before reading
  assert.equal((await run.locator('.run-title').innerText()).trim(), 'quiet-lynx');
  assert.match(await run.locator('.run-logs').innerText(), /INFO[\s\S]*forecast sent to you/);
  await run.getByRole('tab', { name: 'Task Runs' }).click(); assert.match(await run.innerText(), /fetch[\s\S]*save/);
  await run.getByRole('tab', { name: 'Parameters' }).click(); assert.match(await run.locator('.run-params').innerText(), /"n": 1/);
  await run.getByRole('button', { name: 'Runs', exact: true }).click(); await page.locator('.runs-view').waitFor();
});
await check('Flows lists every flow with its last run, deployments and activity; a flow opens its runs', async () => {
  await page.locator('.app-flows-row').click();
  const row = page.locator('.flow-row', { hasText: 'digest' });
  assert.match(await row.innerText(), /digest/);
  assert.equal(await page.locator('.flow-row').count(), 2, 'the old app’s flow and one that is no app’s');
  assert.equal(await row.locator('.flow-activity span').count(), 20);
  await page.locator('.flows-table').getByRole('button', { name: 'run', exact: true }).click();
  await page.locator('.runs-view .run-card').first().waitFor();
  assert.equal(await page.locator('.runs-view .run-card').count(), 1, 'only that flow');
  await page.locator('.app-flows-row').click();
  await row.getByRole('button', { name: 'digest', exact: true }).last().click();
  await page.locator('.app-pane').waitFor();
});
await check('an app with its own page is marked in the list and has Open, with both its addresses', async () => {
  await page.locator('.app-row', { hasText: 'Morning weather' }).click();
  await page.waitForURL(/app=weather/);
  await page.locator('.app-row', { hasText: 'Morning weather' }).locator('.app-has-page').waitFor();
  const open = page.locator('.app-pane .app-open');
  port = Number(new URL(await open.getAttribute('href')).port);
  assert.equal(await open.getAttribute('target'), '_blank');
  await tab('Settings');
  assert.deepEqual(await page.locator('.app-addresses a').allInnerTexts(), [`https://weather.localhost:18444/`, `https://localhost:${port}/`]);
});
// the app's page at its own address: signs in on the way, calls its backend and shows the answer, at both sizes
async function tryPage(context, label) {
  const p = await context.newPage(); const problems = [];
  p.on('pageerror', (e) => problems.push(e.message));
  await p.goto(`https://localhost:${port}/`);
  await p.locator('h1', { hasText: 'Morning weather' }).waitFor({ timeout: 15000 });
  assert.match(await p.evaluate(() => getComputedStyle(document.body).fontFamily), /system-ui/, 'its own stylesheet loads');
  await p.getByLabel('City').fill(label);
  await p.getByRole('button', { name: 'Get forecast' }).click();
  await p.locator('#out', { hasText: `Forecast for ${label} is ready.` }).waitFor({ timeout: 15000 });
  assert.deepEqual(problems, []);
  await p.screenshot({ path: `${process.env.SHOTS || '/tmp'}/app-page-${label}.png` });
  await p.close();
}
// the Access part: a device allowed and removed, Claude and its limit; everything is left as it was
async function useAccess(p) {
  const access = p.locator('.app-access');
  const on = (name, value) => access.locator(`[role=switch][aria-label="${name}"][aria-checked="${value}"]`).waitFor();
  for (const name of ['Anyone on my network', 'Use Claude', 'Keep awake']) await on(name, false);
  await access.getByLabel('Device address').fill('192.168.50.20');
  await access.getByLabel('Device port').fill('8123');
  await access.getByRole('button', { name: 'Allow' }).click();
  await access.getByRole('button', { name: 'Remove 192.168.50.20:8123' }).click();
  await access.getByRole('button', { name: 'Remove 192.168.50.20:8123' }).waitFor({ state: 'detached' });
  await access.getByRole('switch', { name: 'Use Claude' }).click(); await on('Use Claude', true);
  const limit = String(Number(await access.getByLabel('Daily limit').inputValue()) + 1);
  await access.getByLabel('Daily limit').fill(limit);
  await access.getByRole('button', { name: 'Save limit' }).click();
  await access.getByRole('button', { name: 'Save limit' }).and(p.locator(':disabled')).waitFor();
  assert.equal(await access.getByLabel('Daily limit').inputValue(), limit);
  assert.match(await access.locator('.app-claude-used').innerText(), /used today/);
  await access.getByRole('switch', { name: 'Use Claude' }).click(); await on('Use Claude', false);
}
await check('Access: devices and Claude are changed in the app’s settings (desktop)', async () => {
  await tab('Settings');
  await useAccess(page);
  await page.screenshot({ path: `${process.env.SHOTS || '/tmp'}/app-access.png` });
});
await check('the app\'s page opens at its address and calls its backend (desktop)', () => tryPage(page.context(), 'Paris'));
await check('at phone size the app page has Open, and the app\'s page works', async () => {
  const phone = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p = await phone.newPage();
  await p.goto(BASE);
  await p.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
  await p.goto(`${BASE}/?app=weather`);
  const open = p.locator('.app-pane .app-open');
  await open.waitFor({ timeout: 10000 });
  await p.locator('.app-pane').getByRole('tab', { name: 'Settings', exact: true }).click();
  await useAccess(p);
  await p.screenshot({ path: `${process.env.SHOTS || '/tmp'}/app-access-phone.png`, fullPage: true });
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll on a phone');
  await p.goto(`${BASE}/?app=weather`);
  await open.waitFor({ timeout: 10000 });
  assert.ok(await open.isVisible());
  await p.screenshot({ path: `${process.env.SHOTS || '/tmp'}/apps-phone-open.png` });
  await tryPage(phone, 'Oslo');
  await phone.close();
});
await check('signed out, the app\'s page and its backend are refused', async () => {
  const out = await browser.newContext({ ignoreHTTPSErrors: true });
  const p = await out.newPage();
  await p.goto(`https://localhost:${port}/`);
  assert.equal(new URL(p.url()).origin, BASE, 'sent to sign in');
  assert.equal((await out.request.get(`${BASE}/agents/api/apps/weather`)).status(), 401);
  await out.close();
});
await check('“Anyone on my network” opens the app signed out, and turning it off ends that', async () => {
  await page.locator('.app-row', { hasText: 'Morning weather' }).click();
  await page.waitForURL(/app=weather/);
  await tab('Settings');
  const anyone = page.getByRole('switch', { name: 'Anyone on my network' });
  await anyone.click();
  await page.locator('.app-access [aria-label="Anyone on my network"][aria-checked="true"]').waitFor();
  const out = await browser.newContext({ ignoreHTTPSErrors: true });
  const p = await out.newPage();
  await p.goto(`https://localhost:${port}/`);
  await p.locator('h1', { hasText: 'Morning weather' }).waitFor({ timeout: 15000 });
  assert.equal((await out.request.get(`${BASE}/agents/api/apps/weather`)).status(), 401, 'its settings and record stay behind the sign-in');
  await anyone.click();
  await page.locator('.app-access [aria-label="Anyone on my network"][aria-checked="false"]').waitFor();
  await p.reload();
  assert.equal(new URL(p.url()).origin, BASE, 'sent to sign in');
  await out.close();
});
await check('an app can be kept awake, and taken back to an earlier version from the Versions tab', async () => {
  await page.locator('.app-row', { hasText: 'Tally counter' }).click();
  await page.waitForURL(/app=tally/);
  await tab('Settings');
  const awake = page.getByRole('switch', { name: 'Keep awake' });
  await awake.click();
  await page.locator('.app-pane [role=switch][aria-label="Keep awake"][aria-checked="true"]').waitFor();
  await tab('Versions');
  const row = (n) => page.locator('.app-version-row', { hasText: `Version ${n}` });
  await row(2).getByText('A new title').waitFor();
  await row(2).getByRole('button', { name: 'Rename the counter' }).waitFor();
  await row(1).getByRole('button', { name: 'Go back' }).click();
  const dialog = page.getByRole('dialog');
  assert.ok(await dialog.getByLabel(/Keep today’s data/).isChecked(), 'today’s data is kept unless chosen otherwise');
  await dialog.getByLabel(/Use the data from/).check();
  await dialog.getByText('Everything the app saved since then is replaced').waitFor();
  await page.screenshot({ path: `${process.env.SHOTS || '/tmp'}/app-go-back.png` });
  await dialog.getByRole('button', { name: 'Run version 1' }).click();
  await row(1).getByText('running').waitFor();
  await page.setViewportSize({ width: 390, height: 780 });
  await page.reload(); // the phone's frame, from a fresh start
  await tab('Versions');
  await row(2).getByRole('button', { name: 'Use this' }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll on a phone');
  await page.screenshot({ path: `${process.env.SHOTS || '/tmp'}/app-versions-phone.png` });
  await page.setViewportSize({ width: 1400, height: 860 });
});
await check('pausing shows as paused; the Versions tab shows the program; deleting returns to the list', async () => {
  await page.locator('.app-row', { hasText: 'Morning weather' }).click();
  await page.waitForURL(/app=weather/);
  await tab('Settings');
  await page.getByRole('switch', { name: 'Enabled' }).click();
  await page.waitForFunction(() => document.querySelector('.app-status-title')?.innerText.trim() === 'Paused', null, { timeout: 12000 });
  await tab('Versions');
  const version = page.locator('.app-version-row', { hasText: 'Version 1' });
  await version.getByText('running').waitFor();
  await version.getByText('Created').waitFor();
  await page.locator('.app-code').getByText('def run').first().waitFor();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Delete app' }).click();
  await page.getByRole('alertdialog', { name: 'Delete Morning weather?' }).getByRole('button', { name: 'Delete app' }).click();
  await page.locator('.app-row', { hasText: 'Morning weather' }).waitFor({ state: 'detached' });
});
await page.screenshot({ path: `${process.env.SHOTS || '/tmp'}/apps.png` });
assert.deepEqual(errors, []);
await browser.close();
if (failed.length) { console.log('FAILED:', failed.join('; ')); process.exit(1); }
