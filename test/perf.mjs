// Performance budgets against the staging stack (test/stage.sh up): a long chat, CPU slowed 4x to stand in for a phone.
// Limits for what a person feels are the Core Web Vitals "good" ones: LCP 2.5 s, INP 200 ms, CLS 0.1.
import { chromium } from 'playwright-core';
const BASE = 'https://localhost:18444', STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage', TURNS = Number(process.env.TURNS || 60);
const over = [];
const budget = (name, value, limit, unit = 'ms') => { const ok = value <= limit; if (!ok) over.push(name); console.log(ok ? 'ok -' : 'NOT OK -', `${name}: ${value}${unit} (budget ${limit}${unit})`); };
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1400, height: 860 } });
const page = await context.newPage();
await page.goto(BASE);
await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
await page.reload();
const post = (path, body) => page.evaluate(([p, b]) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json()), [path, body]);
const { session } = await post('/agents/api/sessions', { provider: 'claude', cwd: `${STAGE}/docs` });
for (let n = 0; n < TURNS; n++) { await post(`/agents/api/sessions/${session.id}/send`, { text: 'many things' }); await page.waitForTimeout(250); }
await page.waitForTimeout(2000);

const cdp = await context.newCDPSession(page);
await cdp.send('Performance.enable');
await cdp.send('Network.enable');
await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
const bytes = { script: 0, font: 0, css: 0, other: 0 }, kinds = new Map();
cdp.on('Network.responseReceived', (e) => kinds.set(e.requestId, e.type === 'Script' ? 'script' : e.type === 'Font' ? 'font' : e.type === 'Stylesheet' ? 'css' : 'other'));
cdp.on('Network.loadingFinished', (e) => { if (kinds.has(e.requestId)) bytes[kinds.get(e.requestId)] += e.encodedDataLength; });
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
await page.addInitScript(() => {
  window.__perf = { lcp: 0, cls: 0, long: [] };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__perf.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.long.push(e.duration); }).observe({ type: 'longtask', buffered: true });
});
const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
let t = Date.now();
await page.goto(`${BASE}/?s=${session.id}`);
await page.locator('.chat-pane .msg-agent').first().waitFor({ timeout: 60000 });
const opened = Date.now() - t;
await page.waitForTimeout(4000);
const load = await page.evaluate(() => ({ lcp: Math.round(window.__perf.lcp), cls: +window.__perf.cls.toFixed(3), long: window.__perf.long.length, blocked: Math.round(window.__perf.long.reduce((a, d) => a + Math.max(0, d - 50), 0)) }));
const nodes = (await metrics()).Nodes;
console.log(`long chat: ${TURNS} replies, ${nodes} DOM nodes, opened in ${opened} ms, ${load.blocked} ms blocked while loading`);
budget('largest paint (LCP)', load.lcp, 2500);
budget('layout shift (CLS)', load.cls, 0.1, '');
// 493 kB today (React, the components, Markdown and the common highlighters), down from 743: this stops it growing back
// 500 until the git bar, Home, the new chat screen and Homebot's own /plugin and /mcp added 8 kB
budget('script downloaded to open a chat', Math.round(bytes.script / 1024), 515, ' kB');

// doing nothing for 15 s
let a = await metrics(); await page.evaluate(() => { window.__perf.long = []; });
await page.waitForTimeout(15000);
let b = await metrics();
const longest = () => page.evaluate(() => Math.round(Math.max(0, ...window.__perf.long)));
budget('busy while doing nothing for 15 s', Math.round((b.TaskDuration - a.TaskDuration) * 1000), 750);
budget('longest freeze while idle', await longest(), 200);

// typing
const box = page.locator('.chat-pane textarea');
await box.click();
await page.evaluate(() => { window.__perf.long = []; window.__perf.keys = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'keydown') window.__perf.keys.push(e.duration); }).observe({ type: 'event', durationThreshold: 16 }); });
a = await metrics();
await box.pressSequentially('the quick brown fox jumps over', { delay: 60 });
b = await metrics();
budget('slowest keypress (INP)', await page.evaluate(() => Math.round(Math.max(0, ...window.__perf.keys))), 200);
await box.fill('');

// one reply arriving
a = await metrics(); await page.evaluate(() => { window.__perf.long = []; });
await box.fill('many things'); await page.getByLabel('Send', { exact: true }).click();
await page.waitForTimeout(4000);
b = await metrics();
budget('longest freeze while a reply arrives', await longest(), 200);
await post(`/agents/api/sessions/${session.id}/close`, {});
await browser.close();
if (over.length) { console.log(`${over.length} over budget`); process.exit(1); }
console.log('all performance budgets met');
