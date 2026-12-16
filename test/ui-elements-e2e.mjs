// The UI elements the model fills in (show_* tools), against the staging stack (test/stage.sh up), with stand-in agents.
// Failures are collected, so one run shows all of them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;
const FOLDER = `${STAGE}/docs/a b`;
const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
// a picture in the chat folder (served by /api/raw) and one in uploads (outside the library on the stage)
fs.writeFileSync(`${FOLDER}/dot.png`, DOT); fs.chmodSync(`${FOLDER}/dot.png`, 0o644);
fs.mkdirSync(`${STAGE}/uploads`, { recursive: true }); fs.writeFileSync(`${STAGE}/uploads/up.png`, DOT);

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], outside = [], failed = [];
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 4).join(' | ')); }
};

await check('the app page has a security policy that keeps pictures, fonts and requests on the site', async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const policy = (await page.goto(BASE)).headers()['content-security-policy'] || '';
  for (const part of ["img-src 'self' data: blob:", "font-src 'self' data:", "connect-src 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'self'"]) assert.ok(policy.includes(part), `${part} in: ${policy}`);
  // the browser itself refuses an outside picture, whatever drew it
  const refused = await page.evaluate(() => new Promise((done) => {
    document.addEventListener('securitypolicyviolation', (e) => done(`${e.effectiveDirective} ${e.blockedURI}`));
    new Image().src = 'https://attacker.invalid/csp.png';
    setTimeout(() => done('not refused'), 2000);
  }));
  assert.equal(refused, 'img-src https://attacker.invalid/csp.png');
  await context.close();
});

for (const [label, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' }]]) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('request', (r) => { if (!r.url().startsWith(BASE) && !r.url().startsWith('data:')) outside.push(r.url()); });
  await page.goto(BASE);
  const post = (path, body) => page.evaluate(([p, b]) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json().catch(() => ({}))), [path, body]);
  await post('/api/auth/login', { password: 'stage-passphrase-0123' });
  const { session } = await post('/agents/api/sessions', { provider: 'claude', cwd: FOLDER });
  await page.goto(`${BASE}/?s=${session.id}`);
  const pane = page.locator('.chat-pane');
  const send = async (text, reply) => {
    await pane.getByRole('textbox', { name: 'Message' }).fill(text);
    await pane.getByLabel('Send', { exact: true }).click();
    await pane.locator('.msg-agent', { hasText: reply }).waitFor();
  };

  await check(`${label}: show all draws each element`, async () => {
    await send('show all', 'Here it all is.');
    await pane.locator('.ui-diagram svg').waitFor();
    assert.equal(await pane.locator('.ui-table tbody tr').count(), 3);
    await pane.locator('.ui-chart svg').waitFor();
    await pane.locator('.ui-card', { hasText: 'Build finished' }).waitFor();
    assert.equal(await pane.locator('.ui-image').count(), 2);
    await pane.locator('.ui-image').first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/ui-elements-${label}.png` });
    await pane.locator('.ui-card').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/ui-elements-card-${label}.png` });
    await pane.locator('.ui-image').first().click();
    const shown = page.locator('[data-slot=dialog-content] img');
    await shown.waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/ui-elements-dialog-${label}.png` });
    assert.ok(await shown.evaluate((i) => i.complete && i.naturalWidth > 0), 'the picture loaded full screen');
    await page.keyboard.press('Escape');
    await shown.waitFor({ state: 'detached' });
  });
  await check(`${label}: a refused picture shows the error in its step and no image`, async () => {
    await send('show bad', 'That picture could not be shown.');
    assert.equal(await pane.locator('.ui-image').count(), 2);
    await pane.locator('.msg-tool.error [data-slot=trace-collapsible-trigger]').last().click();
    assert.match(await pane.locator('.msg-tool.error pre').last().innerText(), /Image not found/);
  });
  await check(`${label}: files, uploads, uneven data and odd items`, async () => {
    await send('show odd', 'Odd ones shown.');
    const file = pane.locator('.ui-image img[src^="/api/raw"]');
    await file.waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('.ui-image img[src^="/api/raw"]')].every((i) => i.complete && i.naturalWidth > 0));
    await pane.locator('.ui-image-off', { hasText: 'From uploads' }).waitFor();
    assert.equal(await pane.locator('.ui-error', { hasText: 'This element couldn’t be shown' }).count(), 2);
    assert.equal(await pane.locator('.ui-chart svg').count(), 3);
    assert.ok(!(await pane.locator('.ui-chart svg').nth(2).innerHTML()).includes('NaN'), 'huge values still draw');
    assert.equal(await pane.locator('.ui-table').last().locator('tbody tr').count(), 2);
    assert.equal(await pane.locator('.ui-card', { hasText: 'Extra links' }).locator('a[href^="https://example.invalid"]').count(), 1, 'a web link the user may open');
  });
  await check(`${label}: extra keys and outside pictures in diagrams load nothing from elsewhere`, async () => {
    await pane.locator('.ui-card', { hasText: 'Extra links' }).waitFor();
    await page.waitForTimeout(1500); // diagrams draw after a moment
    assert.deepEqual(outside.filter((u) => u.includes('attacker')), [], `fetched from elsewhere: ${JSON.stringify(outside)}`);
    const bad = await page.evaluate(() => [...document.querySelectorAll('img, image, a, link, use, source, [style*="url("]')].flatMap((el) =>
      ['src', 'href', 'xlink:href', 'srcset', 'style'].map((a) => el.getAttribute(a)).filter(Boolean).map((v) => `${el.tagName} ${v}`))
      .filter((v) => /attacker|javascript:/i.test(v) || (/^(IMG|image|LINK|SOURCE|use) /.test(v) && /\/\//.test(v) && !v.includes(location.host))));
    assert.deepEqual(bad, []);
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
    assert.equal(await pane.locator('.ui-diagram .mermaid-wrap', { hasText: 'outside' }).count(), 4, 'every such diagram shown as source');
  });
  await check(`${label}: a wide table scrolls inside itself, the page does not`, async () => {
    const box = pane.locator('.ui-table').last().locator('[data-slot=table-container]');
    if (label === 'phone') assert.ok(await box.evaluate((b) => b.scrollWidth > b.clientWidth + 50), 'the table scrolls sideways');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways page scroll');
    assert.ok(await pane.locator('[data-slot=message-scroller-viewport]').evaluate((v) => v.scrollWidth <= v.clientWidth), 'no sideways chat scroll');
    await page.screenshot({ path: `${SHOTS}/ui-elements-odd-${label}.png` });
  });
  await context.close();
}
await check('no page errors and nothing loaded from elsewhere', async () => {
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
});
await browser.close();
if (failed.length) { console.log(`${failed.length} failed`); process.exit(1); }
