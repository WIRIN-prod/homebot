// The live graph on the staging stack (test/stage.sh up): wheel, drag, height, full view and readable text on a desktop; a finger
// that scrolls the page until you zoom in on a phone. Its 17 nodes are a pipeline run of 16 steps.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const REPO = `${STAGE}/docs/graph-repo`;
const SHOTS = process.env.SHOTS || STAGE;
// a run fetches main first, so the project is a clone
const clean = () => { for (const dir of [REPO, `${REPO}.git`, `${REPO}-worktrees`]) rmSync(dir, { recursive: true, force: true }); };
clean();
mkdirSync(REPO, { recursive: true });
writeFileSync(`${REPO}/README.md`, '# Graph repo\n');
for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start']]) execFileSync('git', args, { cwd: REPO });
execFileSync('git', ['clone', '-q', '--bare', REPO, `${REPO}.git`]);
execFileSync('git', ['remote', 'add', 'origin', `${REPO}.git`], { cwd: REPO });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];
const open = async (options) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, colorScheme: 'dark', ...options });
  const p = await context.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(BASE);
  assert.equal(await p.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
  return p;
};
const page = await open({ viewport: { width: 1440, height: 900 } });
const post = (path, body) => page.evaluate(([p, b]) => fetch(p, { method: b ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) })), [path, body]);
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.message); console.log(e.stack.split('\n').filter((l) => l.startsWith('    at ')).slice(0, 3).join('\n')); }
};

await post('/agents/api/projects', { projects: [{ id: 'graph', label: 'Graph repo', cwd: REPO }] });
const steps = Array.from({ length: 16 }, (_, i) => ({ id: `s${i}`, name: i === 8 ? 'The long one that is still at work' : `Step ${i + 1}`, command: i === 8 ? 'sleep 600' : 'true', group: 'check' }));
assert.equal((await post('/agents/api/pipelines', { project: 'graph', steps })).status, 200);
const { run } = await post('/agents/api/pipelines/start', { project: 'graph' });

const graph = (p) => p.getByRole('group', { name: 'Pipeline run' }).first();
const view = (g) => g.locator('.react-flow__viewport').evaluate((v) => { const m = new DOMMatrix(getComputedStyle(v).transform); return { zoom: m.a, x: m.e, y: m.f }; });
const inside = async (g, node) => { const a = await g.boundingBox(), b = await node.boundingBox(); return b.x >= a.x - 1 && b.y >= a.y - 1 && b.x + b.width <= a.x + a.width + 1 && b.y + b.height <= a.y + a.height + 1; };
const load = async (p, path) => {
  await p.goto(`${BASE}/${path}`);
  await graph(p).locator('.live-node[aria-label*="still at work, Working"]').waitFor({ timeout: 30_000 });
  await p.waitForTimeout(800); // the pane fades in
  await graph(p).scrollIntoViewIfNeeded();
};

await load(page, `?s=${run.id}`);
const g = graph(page), working = g.locator('.live-node[aria-label*="still at work"]');
const centre = async () => { const b = await g.boundingBox(); return [b.x + b.width / 2, b.y + 20]; };

await check('too big to read whole, it starts readable on the node at work, and Fit shows everything', async () => {
  assert.equal(await g.locator('.live-node').count(), 17);
  assert.ok(Math.abs((await view(g)).zoom - 0.85) < 0.001, `zoom ${(await view(g)).zoom}`);
  assert.ok(await inside(g, working), 'the working node is in sight');
  assert.ok((await g.boundingBox()).height <= 358);
  await page.screenshot({ path: `${SHOTS}/graph.png` });
  await g.getByRole('button', { name: 'Fit' }).click();
  assert.ok((await view(g)).zoom < 0.5);
  for (const node of await g.locator('.live-node').all()) assert.ok(await inside(g, node));
});

await check('the wheel zooms the graph and not the page, dragging moves it, and a refresh leaves that alone', async () => {
  const top = (await g.boundingBox()).y, before = await view(g);
  await page.mouse.move(...await centre());
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(200);
  const zoomed = await view(g);
  assert.ok(zoomed.zoom > before.zoom, `${before.zoom} to ${zoomed.zoom}`);
  assert.equal((await g.boundingBox()).y, top, 'the page did not scroll');
  const [x, y] = await centre();
  await page.mouse.down();
  await page.mouse.move(x - 120, y, { steps: 5 });
  await page.mouse.up();
  const dragged = await view(g);
  assert.ok(Math.abs(dragged.x - (zoomed.x - 120)) < 5, `${zoomed.x} to ${dragged.x}`);
  await page.waitForTimeout(6000);
  assert.deepEqual(await view(g), dragged);
});

await check('the height is changed with the keys and the mouse, and kept after a reload', async () => {
  const handle = page.getByRole('separator', { name: 'Graph height' }).first();
  const high = async () => Math.round((await g.boundingBox()).height);
  const start = await high();
  await handle.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.equal(await high(), start + 80);
  assert.equal(await handle.getAttribute('aria-valuenow'), String(start + 80));
  await handle.scrollIntoViewIfNeeded();
  const b = await handle.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + 60, { steps: 4 });
  await page.mouse.up();
  assert.equal(await high(), start + 140);
  await load(page, `?s=${run.id}`);
  assert.equal(await high(), start + 140);
  await handle.focus();
  await page.keyboard.press('Home');
  assert.equal(await high(), 120);
});

await check('full view opens and closes by keyboard, and opening a node there closes it first', async () => {
  const button = g.getByRole('button', { name: 'Full view' }), full = page.getByRole('dialog', { name: 'Pipeline run' });
  await button.focus();
  await page.keyboard.press('Enter');
  await full.locator('.live-node').first().waitFor();
  const box = await full.boundingBox();
  assert.deepEqual([Math.round(box.width), Math.round(box.height)], [1440, 900]);
  await page.screenshot({ path: `${SHOTS}/graph-full.png` });
  await page.keyboard.press('Escape');
  await full.waitFor({ state: 'detached' });
  await button.press('Enter');
  await full.getByRole('button', { name: 'Close' }).press('Enter');
  await full.waitFor({ state: 'detached' });
  await button.press('Enter');
  await full.locator('.live-node[aria-label*="still at work"]').press('Enter');
  await full.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Close log' }).waitFor();
});

const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const touch = await phone.context().newCDPSession(phone);
const swipe = async (x, y, by) => {
  const at = (type, dy) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: dy === undefined ? [] : [{ x, y: y + dy }] });
  await at('touchStart', 0);
  for (let i = 1; i <= 8; i++) { await at('touchMove', (by * i) / 8); await phone.waitForTimeout(16); }
  await at('touchEnd');
  await phone.waitForTimeout(800); // the fling comes to rest
};

await check('phone: the graph stays under 60% of the screen, and one finger scrolls the page until you zoom in', async () => {
  await load(phone, `?tab=board&ticket=${run.id}`);
  const p = graph(phone);
  assert.ok((await p.boundingBox()).height <= 844 * 0.6 + 2, `${(await p.boundingBox()).height} high`);
  assert.equal(await phone.getByRole('separator', { name: 'Graph height' }).count(), 0);
  await phone.screenshot({ path: `${SHOTS}/graph-phone.png` });
  const before = await view(p), box = await p.boundingBox();
  await swipe(box.x + 30, box.y + box.height / 2, -150);
  assert.ok((await p.boundingBox()).y < box.y - 50, 'the page scrolled');
  assert.deepEqual(await view(p), before);
  await p.scrollIntoViewIfNeeded();
  await p.getByRole('button', { name: 'Zoom In' }).tap();
  const zoomed = await view(p), here = await p.boundingBox();
  await swipe(here.x + 30, here.y + here.height / 2, -100);
  assert.equal(Math.round((await p.boundingBox()).y), Math.round(here.y), 'the page stayed');
  assert.ok((await view(p)).y < zoomed.y - 50, 'the graph moved');
  await p.getByRole('button', { name: 'Full view' }).tap();
  const full = phone.getByRole('dialog', { name: 'Pipeline run' });
  await full.locator('.live-node').first().waitFor();
  await full.getByRole('button', { name: 'Close' }).tap();
  await full.waitFor({ state: 'detached' });
});

await post(`/agents/api/pipelines/${run.id}/stop`, {});
await post('/agents/api/pipelines', { project: 'graph', steps: [] });
clean();
await browser.close();
if (errors.length) console.log('page errors:', errors);
assert.deepEqual([failed, errors], [[], []]);
