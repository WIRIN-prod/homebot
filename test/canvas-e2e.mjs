// The canvas of an app against a fresh staging stack (stand-in app platform, made-up apps): test/stage.sh up, then
// CHROME_PATH=… node test/canvas-e2e.mjs. SHOTS=<folder> for the screenshots, both sizes and both themes.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { CARD } from '../lib/canvas.js';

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
  await page.goto(BASE);
  await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
  const pane = page.locator('.app-pane'), canvas = page.locator('.app-canvas');
  const step = (name) => canvas.locator('.canvas-step', { hasText: name });
  const stateOf = (name) => step(name).getAttribute('data-state');
  const open = async (id) => { await page.goto(`${BASE}/?app=${id}`); await canvas.waitFor(); };
  const post = (parameters) => page.evaluate((p) => fetch('/agents/api/apps/weather/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parameters: p }) }).then((r) => r.json()), parameters);
  // every card, with its name, clear of every other
  const overlaps = () => canvas.evaluate((root) => {
    const boxes = [...root.querySelectorAll('.canvas-node')].map((n) => {
      const all = [n, ...n.querySelectorAll('.canvas-name, .canvas-note')].map((e) => e.getBoundingClientRect());
      return { name: n.textContent, left: Math.min(...all.map((r) => r.left)), right: Math.max(...all.map((r) => r.right)), top: Math.min(...all.map((r) => r.top)), bottom: Math.max(...all.map((r) => r.bottom)) };
    });
    return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1).map((b) => `${a.name} / ${b.name}`));
  });
  const shot = async (name) => {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => localStorage.setItem('homebot-theme', t), theme);
      await page.reload();
      await canvas.locator('.react-flow__node, .canvas-empty').first().waitFor();
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${SHOTS}/canvas-${name}-${size}-${theme}.png` });
    }
  };
  // the demo apps are made one after another when the stand-in starts; the last is the 20-step one
  await check(`${size}: the demo apps are there`, () => page.waitForFunction(async () => (await (await fetch('/agents/api/apps')).json()).apps?.some((a) => a.id === 'newsroom'), null, { timeout: 30_000, polling: 1000 }));

  await check(`${size}: an app opens on its canvas, with every trigger and step, and nothing overlapping`, async () => {
    await open('weather');
    assert.equal(await pane.getByRole('tab', { selected: true }).innerText(), 'Canvas');
    assert.deepEqual(await pane.getByRole('tab').allInnerTexts(), ['Canvas', 'Runs', 'Settings', 'Versions']);
    await canvas.locator('.canvas-trigger').first().waitFor();
    assert.deepEqual(await canvas.locator('.canvas-trigger .canvas-name').allInnerTexts(), ['GET /api/forecast', 'Schedule', 'Webhook', 'By hand']);
    assert.deepEqual(await canvas.locator('.canvas-step .canvas-name').allInnerTexts(), ['fetch forecast', 'summarise', 'fetch forecast', 'warn of rain', 'summarise', 'save']);
    assert.match(await canvas.locator('.canvas-branch').allInnerTexts().then((t) => t.join(' ')), /rain[\s\S]*else|else[\s\S]*rain/);
    assert.deepEqual(await overlaps(), []);
    assert.equal(await canvas.locator('.react-flow__edge').count(), 9);
  });
  await check(`${size}: it has zoom and fit controls, a dotted background, and names for a keyboard and a screen reader`, async () => {
    assert.deepEqual(await canvas.locator('.react-flow__controls button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label'))), ['Zoom In', 'Zoom Out', 'Fit', 'Full view']);
    await canvas.locator('.react-flow__background circle').first().waitFor({ state: 'attached' });
    const node = canvas.locator('.react-flow__node[aria-label^="Trigger Schedule"]');
    assert.match(await node.getAttribute('aria-label'), /Every day at 07:00.*Then fetch forecast/);
    await node.focus();
    await page.keyboard.press('Tab');
    assert.match(await page.evaluate(() => document.activeElement.getAttribute('aria-label') || ''), /^Trigger|^Step/);
    const before = await canvas.locator('.react-flow__viewport').getAttribute('style');
    await canvas.getByRole('button', { name: 'Zoom In' }).press('Enter');
    await page.waitForFunction((b) => document.querySelector('.react-flow__viewport').getAttribute('style') !== b, before);
  });
  await check(`${size}: full view takes the whole window, and choosing a step there leaves it for the panel`, async () => {
    await open('weather');
    await step('save').waitFor();
    const button = canvas.getByRole('button', { name: 'Full view' }), full = page.getByRole('dialog', { name: 'Canvas of Morning weather' });
    await button.press('Enter');
    await full.locator('.canvas-step').first().waitFor();
    const b = await full.boundingBox(), v = page.viewportSize();
    assert.deepEqual([Math.round(b.width), Math.round(b.height)], [v.width, v.height]);
    assert.equal(await full.getByRole('button', { name: 'Full view' }).count(), 0);
    await page.screenshot({ path: `${SHOTS}/canvas-full-${size}.png` });
    await page.keyboard.press('Escape');
    await full.waitFor({ state: 'detached' });
    await button.press('Enter');
    await full.locator('.react-flow__node[aria-label^="Trigger Schedule"]').press('Enter');
    await full.waitFor({ state: 'detached' });
    await page.locator('.app-panel').waitFor();
  });
  await check(`${size}: a run is seen moving from step to step`, async () => {
    await open('weather');
    await step('save').waitFor();
    await post({ slow: 2500 });
    const flow = (name) => step(name).last();
    for (const name of ['fetch forecast', 'summarise', 'save']) await page.waitForFunction((n) => [...document.querySelectorAll('.canvas-step[data-state=running] .canvas-name')].some((e) => e.textContent === n), name, { timeout: 10_000 });
    await page.waitForFunction(() => !document.querySelector('.canvas-step[data-state=running]'), null, { timeout: 10_000 });
    assert.equal(await flow('save').getAttribute('data-state'), 'ok');
    assert.match(await flow('save').locator('.canvas-note').innerText(), /\d (ms|s)$/);
    assert.equal(await canvas.locator('.canvas-trigger[data-state=ok] .canvas-name').innerText(), 'By hand');
    assert.equal(await step('fetch forecast').first().getAttribute('data-state'), 'idle', 'the page’s lane did not run');
  });
  await check(`${size}: Run in the header shows on the canvas`, async () => {
    const need = pane.getByLabel('Value for weather-key');
    if (await need.count()) { await need.fill('abc'); await pane.locator('.app-need').getByRole('button', { name: 'Save' }).click(); await need.waitFor({ state: 'detached' }); }
    const status = canvas.locator('.canvas-run'), before = await canvas.getByLabel('Run shown on the canvas').innerText();
    await pane.getByRole('button', { name: 'Run', exact: true }).click();
    await status.filter({ hasText: 'run: succeeded' }).waitFor();
    assert.equal(await canvas.getByLabel('Run shown on the canvas').innerText(), before, 'it still follows the newest');
  });
  await check(`${size}: a failed step is marked, and an earlier run can be put back on the canvas`, async () => {
    await post({ fail: true });
    await canvas.locator('.canvas-step[data-state=failed]').waitFor();
    assert.equal(await canvas.locator('.canvas-step[data-state=failed] .canvas-name').innerText(), 'save');
    assert.match(await canvas.locator('.canvas-error').innerText(), /RuntimeError: boom/);
    await canvas.getByLabel('Run shown on the canvas').click();
    await page.getByRole('option', { name: /succeeded/ }).first().click();
    await canvas.locator('.canvas-run', { hasText: 'run: succeeded' }).waitFor();
    assert.equal(await canvas.locator('.canvas-step[data-state=failed]').count(), 0);
    assert.equal(await stateOf('warn of rain'), 'ok');
  });
  await check(`${size}: from the history, a run opens on the canvas`, async () => {
    await pane.getByRole('tab', { name: 'Runs' }).click();
    await pane.locator('.app-run:has(.session-dot.failed)').first().locator('button').first().click(); // the list is a few seconds behind
    await pane.getByRole('button', { name: 'Show on canvas' }).click();
    await canvas.locator('.canvas-run', { hasText: 'run: failed' }).waitFor();
  });
  await check(`${size}: an app with no steps says so; one with a step shows it`, async () => {
    await open('tally');
    await canvas.locator('.canvas-empty', { hasText: 'No steps to show' }).waitFor();
    await shot('empty');
    await open('reading');
    await step('list books').waitFor();
    assert.equal(await canvas.locator('.canvas-node').count(), 2);
    await shot('1-step');
  });
  await check(`${size}: 20 steps are laid out left to right without overlaps, and can be panned`, async () => {
    await open('newsroom');
    await step('report problem').waitFor();
    assert.equal(await canvas.locator('.canvas-step').count(), 20);
    assert.deepEqual(await overlaps(), []);
    const xs = await canvas.locator('.react-flow__node').evaluateAll((all) => all.map((n) => new DOMMatrix(n.style.transform).m41));
    assert.ok(Math.max(...xs) > 10 * CARD);
    const viewport = canvas.locator('.react-flow__viewport'), at = () => viewport.getAttribute('style');
    const changed = (b) => page.waitForFunction((b) => document.querySelector('.app-canvas .react-flow__viewport').getAttribute('style') !== b, b);
    const box = await canvas.locator('.react-flow__pane').boundingBox(), x = box.x + box.width / 2, y = box.y + box.height - 40;
    const before = await at();
    if (size === 'phone') { // a finger, through the browser itself: it is the page's until you zoom in
      const cdp = await context.newCDPSession(page);
      const swipe = async () => { for (const [type, to] of [['touchStart', x], ['touchMove', x - 60], ['touchMove', x - 140], ['touchEnd']]) await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: to ? [{ x: to, y }] : [] }); };
      await swipe();
      await page.waitForTimeout(400);
      assert.equal(await at(), before, 'one finger does not move it yet');
      await canvas.getByRole('button', { name: 'Zoom In' }).tap();
      await changed(before);
      await page.waitForTimeout(300);
      const zoomed = await at();
      await swipe();
      await changed(zoomed);
    } else {
      await page.mouse.move(x, y); await page.mouse.wheel(0, -200);
      await changed(before);
      const zoomed = await at();
      await page.mouse.down(); await page.mouse.move(x - 140, y, { steps: 4 }); await page.mouse.up();
      await changed(zoomed);
    }
    await shot('20-steps');
    await canvas.getByRole('button', { name: 'Fit', exact: true }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/canvas-20-steps-fit-${size}.png` });
    await open('weather');
    await step('save').waitFor();
    await shot('triggers');
  });
  await context.close();
}
assert.deepEqual(errors, []);
await browser.close();
if (failed.length) { console.log('FAILED:', failed.join('; ')); process.exit(1); }
