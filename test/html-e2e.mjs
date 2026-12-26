// HTML files against the staging stack (test/stage.sh up): they render, and stay walled off from Homebot.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SITE = `${STAGE}/docs/site`;
fs.mkdirSync(`${SITE}/css`, { recursive: true });
fs.writeFileSync(`${SITE}/css/a.css`, 'h1 { color: rgb(1, 2, 3) }');
fs.writeFileSync(`${SITE}/app.js`, "document.querySelector('#ran').textContent = 'script ran';");
fs.writeFileSync(`${SITE}/index.html`, `<!doctype html><link rel="stylesheet" href="css/a.css"><h1>Hello page</h1><p id="ran">not yet</p><p id="reach">unknown</p>
<script src="app.js"></script>
<script>
  const tried = (fn) => { try { return String(fn()); } catch { return 'no'; } };
  fetch('${BASE}/api/files?path=', { credentials: 'include' }).then((r) => 'read ' + r.status, () => 'no')
    .then((fetched) => { document.querySelector('#reach').textContent = [tried(() => parent.document.title), tried(() => document.cookie), fetched].join(','); });
</script>`);

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const page = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1200, height: 800 } })).newPage();
const check = async (name, fn) => { await fn(); console.log('ok -', name); };
try {
  await page.goto(BASE);
  await check('signed out: no pages', async () => assert.equal(await page.evaluate(() => fetch('/api/page?path=site%2Findex.html').then((r) => r.status)), 401));
  await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
  await page.goto(`${BASE}/?file=site%2Findex.html`);
  const frame = page.frameLocator('.page-frame');
  await check('the page renders with its own style and script', async () => {
    await frame.getByText('script ran').waitFor({ timeout: 8000 });
    assert.equal(await frame.locator('h1').evaluate((h) => getComputedStyle(h).color), 'rgb(1, 2, 3)');
    await page.screenshot({ path: `${process.env.SHOTS || STAGE}/html-page.png` });
  });
  await check('it cannot reach Homebot, the sign-in or your files', async () => {
    await frame.locator('#reach', { hasText: 'no,no,no' }).waitFor({ timeout: 8000 });
  });
  await check('the internet is off until you turn it on', async () => {
    await page.getByRole('button', { name: 'Load from the internet' }).click();
    await page.locator('.page-frame[src$="online=1"]').waitFor();
    await frame.getByText('script ran').waitFor({ timeout: 8000 });
    await frame.locator('#reach', { hasText: /no,no,no/ }).waitFor({ timeout: 8000 });
  });
  await check('even with the internet on, it cannot change anything in Homebot', async () => {
    const projects = () => page.evaluate(() => fetch('/agents/api/workspace').then((r) => r.json()).then((w) => JSON.stringify(w.projects)));
    const before = await projects();
    const handle = await page.locator('.page-frame').elementHandle();
    await (await handle.contentFrame()).evaluate((base) => fetch(`${base}/agents/api/projects`, { method: 'POST', mode: 'no-cors', credentials: 'include', body: JSON.stringify({ projects: [{ id: 'sneaked', label: 'sneaked', cwd: '' }] }) }).catch(() => {}), BASE);
    await page.waitForTimeout(1500);
    assert.equal(await projects(), before);
  });
  await check('a page cannot send you, or what it holds, to another address', async () => {
    fs.writeFileSync(`${SITE}/away.html`, "<p>leaving</p><script>setTimeout(() => { location.href = 'https://example.com/?taken=1'; }, 300)</script>");
    const outside = [];
    page.on('request', (r) => { if (!r.url().startsWith(BASE) && !r.url().startsWith('data:')) outside.push(r.url()); });
    await page.goto(`${BASE}/?file=site%2Faway.html`);
    await page.waitForTimeout(2500);
    assert.deepEqual(outside, []);
    assert.ok(page.url().startsWith(BASE));
  });
  console.log('all page checks passed');
} finally {
  fs.rmSync(SITE, { recursive: true, force: true });
  await browser.close();
}
