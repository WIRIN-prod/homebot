// The panel beside the canvas against a fresh staging stack (stand-in app platform, made-up apps): test/stage.sh up, then
// CHROME_PATH=… node test/panel-e2e.mjs. SHOTS=<folder> for the screenshots. Restart the stage's agents before a second go.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const SHOTS = process.env.SHOTS || '/tmp';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const failed = [], errors = [];
const check = async (name, fn) => { try { await fn(); console.log('ok -', name); } catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 5).join(' | ')); } };

for (const [size, options] of [['desktop', { viewport: { width: 1400, height: 860 } }], ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(`${size}: ${e.message}`));
  page.on('dialog', (d) => d.accept());
  await page.goto(BASE);
  await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
  const pane = page.locator('.app-pane'), canvas = page.locator('.app-canvas'), panel = page.locator('.app-panel');
  const api = (p, body) => page.evaluate(([p, body]) => fetch(`/agents/api/${p}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}).then((r) => r.json()), [p, body]);
  const open = async (id) => { await page.goto(`${BASE}/?app=${id}`); await canvas.locator('.canvas-node').first().waitFor(); };
  const step = (name) => canvas.locator('.canvas-step', { hasText: name }).last();
  const trigger = (name) => canvas.locator('.canvas-trigger', { hasText: name });
  const pick = async (node) => {
    if (await panel.count()) { await panel.getByRole('button', { name: 'Close' }).click(); await panel.waitFor({ state: 'detached' }); }
    await node.click(); await panel.waitFor();
  };
  await check(`${size}: the demo apps are there`, () => page.waitForFunction(async () => (await (await fetch('/agents/api/apps')).json()).apps?.some((a) => a.id === 'newsroom'), null, { timeout: 30_000, polling: 1000 }));
  await api('apps/weather/secrets', { name: 'weather-key', value: 'sunny-secret-value' });
  await api('apps/weather/run', { parameters: {} });

  await check(`${size}: a step opens with its input, output, time and code`, async () => {
    await open('weather');
    await pick(step('fetch forecast'));
    await panel.locator('.panel-run', { hasText: /Ran in/ }).waitFor();
    for (const part of ['.panel-input', '.panel-output', '.panel-code']) await panel.locator(part).waitFor();
    assert.match(await panel.locator('.panel-code').innerText(), /def fetch_forecast\(city\)/);
    await page.screenshot({ path: `${SHOTS}/panel-step-${size}.png` });
  });
  await check(`${size}: a setting is changed, the next run uses it, and input and output hide secrets`, async () => {
    await pick(trigger('By hand'));
    await panel.getByLabel('city').fill(`Pune ${size}`);
    await panel.getByRole('button', { name: 'Save settings' }).click();
    await page.waitForFunction(async (v) => (await (await fetch('/agents/api/apps/weather')).json()).settings.run.city === v, `Pune ${size}`);
    assert.equal(await panel.getByLabel('city').inputValue(), `Pune ${size}`);
    await panel.getByRole('button', { name: 'Close' }).click();
    await pane.getByRole('button', { name: 'Run', exact: true }).click();
    await canvas.locator('.canvas-run', { hasText: 'run: succeeded' }).waitFor();
    await pick(step('fetch forecast'));
    await panel.locator('.panel-input', { hasText: `Pune ${size}` }).waitFor();
    assert.match(await panel.locator('.panel-input').innerText(), /"weather-key": "•••"/);
    assert.match(await panel.locator('.panel-output').innerText(), /fetch_forecast done/);
    assert.doesNotMatch(await panel.innerText(), /sunny-secret-value/);
    await page.screenshot({ path: `${SHOTS}/panel-io-${size}.png` });
  });
  await check(`${size}: Enter on a node opens it too`, async () => {
    if (await panel.count()) await panel.getByRole('button', { name: 'Close' }).click();
    await canvas.locator('.react-flow__node[aria-label^="Trigger Schedule"]').focus();
    await page.keyboard.press('Enter');
    await panel.locator('.app-schedule').waitFor();
  });
  await check(`${size}: the schedule is changed from its node`, async () => {
    await pick(trigger('Schedule'));
    const cron = size === 'phone' ? '30 6 * * *' : '15 8 * * *';
    await panel.getByLabel('Cron').fill(cron);
    await panel.getByRole('button', { name: 'Save schedule' }).click();
    await page.waitForFunction(async (c) => (await (await fetch('/agents/api/apps/weather')).json()).schedules.run.cron === c, cron);
    await trigger(size === 'phone' ? '06:30' : '08:15').waitFor();
  });
  await check(`${size}: the webhook is turned on from its node, and shows its address`, async () => {
    await pick(trigger('Webhook'));
    const on = panel.getByRole('switch', { name: 'Webhook' });
    if (await on.getAttribute('aria-checked') === 'true') await on.click(), await panel.getByLabel('Webhook address').waitFor({ state: 'detached' });
    await on.click();
    assert.match(await panel.getByLabel('Webhook address').inputValue(), /\/hooks\/weather\/.{40}/);
  });
  await check(`${size}: a page call shows its path`, async () => {
    await pick(trigger('GET /api/forecast'));
    assert.match(await panel.innerText(), /GET \/api\/forecast[\s\S]*https:\/\/localhost:\d+\/api\/forecast/);
  });
  await check(`${size}: a wrong value is refused with a clear message; a good one is saved without a new version`, async () => {
    await open('reading');
    await pick(step('list books'));
    const field = panel.getByLabel('limit'), before = (await api('apps/reading')).version;
    await field.fill('ten');
    await panel.getByRole('button', { name: 'Save settings' }).click();
    await panel.getByRole('alert').filter({ hasText: '“limit” of “list_books” must be a number' }).waitFor();
    await field.fill(size === 'phone' ? '4' : '3');
    await panel.getByRole('button', { name: 'Save settings' }).click();
    await page.waitForFunction(async (n) => (await (await fetch('/agents/api/apps/reading')).json()).settings?.list_books?.limit === n, size === 'phone' ? 4 : 3);
    assert.equal((await api('apps/reading')).version, before);
    await page.screenshot({ path: `${SHOTS}/panel-settings-${size}.png` });
  });
  await check(`${size}: Change with agent knows the app and the step`, async () => {
    await open('weather');
    await pick(step('fetch forecast'));
    await panel.getByRole('button', { name: 'Change with agent' }).click();
    await page.waitForURL(/new=/);
    await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((t) => /\(id weather\), the step “fetch forecast” \(function fetch_forecast in main\.py/.test(t.value)));
  });
  await context.close();
}

// the stand-in agent changes the app; a canvas left open in another window draws the new step by itself
await check('a change by the agent changes the app and its open canvas', async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1400, height: 860 } });
  const watching = await context.newPage(), page = await context.newPage();
  await page.goto(BASE);
  await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
  await watching.goto(`${BASE}/?app=weather`);
  await watching.locator('.canvas-step').first().waitFor();
  await page.goto(`${BASE}/?app=weather`);
  await page.getByRole('button', { name: 'Change with agent' }).click();
  await page.waitForURL(/new=/);
  const box = page.locator('textarea').filter({ hasText: /id weather/ });
  await box.waitFor();
  await box.press('End');
  await box.pressSequentially('add a step');
  await box.press('Enter');
  await page.getByRole('button', { name: /^Allow/ }).first().click({ timeout: 20_000 });
  await watching.bringToFront();
  await watching.locator('.canvas-step', { hasText: 'tidy up' }).waitFor({ timeout: 15_000 });
  await watching.screenshot({ path: `${SHOTS}/panel-agent-change.png` });
  await context.close();
});
assert.deepEqual(errors, []);
await browser.close();
if (failed.length) { console.log('FAILED:', failed.join('; ')); process.exit(1); }
