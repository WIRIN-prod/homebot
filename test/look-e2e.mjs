// The Graphite look on both sizes: chosen in Settings, kept over a reload, and back to today's colours. Needs test/stage.sh up.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [];
const check = async (name, fn) => { await fn(); console.log('ok -', name); };
async function open(extra) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...extra });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && /hydrat/i.test(m.text()) && errors.push(m.text()));
  await page.goto(BASE);
  assert.equal(await post(page, '/api/auth/login', { email: 'stage@example.test', password: 'stage-passphrase-0123' }), 200);
  await page.reload();
  return page;
}
const post = (page, path, body, method = 'POST') => page.evaluate(([p, b, m]) => fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.status), [path, body, method]);
// what is on the screen: the page, the phone browser's bar, and an open terminal and the pane round it
const colours = (page) => page.evaluate(() => {
  const paint = (selector) => { const el = document.querySelector(selector); return el && getComputedStyle(el).backgroundColor; };
  return { look: document.documentElement.dataset.look || '', dark: document.documentElement.classList.contains('dark'),
    page: getComputedStyle(document.body).backgroundColor, bar: document.querySelector('meta[name="theme-color"]')?.content,
    terminal: paint('.xterm-scrollable-element'), pane: paint('.term-pane') };
});
const hex = (value) => (value?.length === 4 ? `#${[...value.slice(1)].map((c) => c + c).join('')}` : value); // the build shortens #ffffff
const settled = async (page, want) => {
  await page.waitForFunction((look) => (document.documentElement.dataset.look || '') === look, want);
  await page.waitForTimeout(500);
  const got = await colours(page);
  return { ...got, bar: hex(got.bar) };
};

const SIZES = {
  desktop: [{ viewport: { width: 1400, height: 860 } }, async (page, name) => {
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^(More|Settings)/ }).click();
    await page.locator('[data-sidebar="sidebar"]').getByRole('button', { name: 'Appearance', exact: true }).click();
    await page.getByRole('group', { name: 'Look' }).getByRole('button', { name }).click();
  }],
  phone: [{ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, async (page, name) => {
    await page.goto(`${BASE}/?set=appearance`);
    await page.getByRole('group', { name: 'Look' }).getByRole('button', { name }).click();
  }],
};

try {
  for (const [size, [extra, choose]] of Object.entries(SIZES)) {
    const page = await open(extra);
    await post(page, '/tmux/api/sessions/look', null, 'DELETE');
    assert.equal(await post(page, '/tmux/api/sessions', { name: 'look', cwd: `${STAGE}/docs` }), 200);
    const term = async () => { await page.goto(`${BASE}/?term=look`); await page.locator('.xterm-scrollable-element').waitFor(); };
    for (const mode of ['dark', 'light']) {
      await page.evaluate((m) => { localStorage.setItem('homebot-theme', m); localStorage.removeItem('homebot-look'); }, mode);
      await term();
      await settled(page, 'obsidian'); // what a browser with no stored look gets
      await page.evaluate(() => localStorage.setItem('homebot-look', 'classic'));
      await term();
      const today = await settled(page, '');
      await check(`${size} ${mode}: the VS Code look keeps its colours`, async () => {
        assert.equal(today.page, mode === 'dark' ? 'rgb(31, 31, 31)' : 'rgb(255, 255, 255)');
        assert.equal(today.terminal, 'rgb(30, 30, 30)', 'dark in light too');
        assert.equal(today.bar, mode === 'dark' ? '#1f1f1f' : '#ffffff', 'the bar follows the choice, not the device');
      });
      let graphite;
      await check(`${size} ${mode}: Graphite is chosen in Settings and is still there after a reload`, async () => {
        await choose(page, 'Graphite');
        await settled(page, 'graphite');
        await page.reload();
        await term();
        graphite = await settled(page, 'graphite');
        assert.equal(graphite.dark, mode === 'dark', 'light and dark is a choice of its own');
        assert.equal(graphite.page, mode === 'dark' ? 'rgb(10, 10, 10)' : 'rgb(255, 255, 255)');
        assert.equal(graphite.terminal, mode === 'dark' ? 'rgb(40, 44, 52)' : 'rgb(255, 255, 255)');
        assert.equal(graphite.pane, graphite.terminal);
        assert.equal(graphite.bar, mode === 'dark' ? '#0a0a0a' : '#ffffff');
        await page.screenshot({ path: `${SHOTS}/look-${size}-${mode}.png` });
      });
      await check(`${size} ${mode}: back to VS Code, the colours are today's again`, async () => {
        await choose(page, 'VS Code');
        await settled(page, '');
        await page.reload();
        await term();
        assert.deepEqual(await settled(page, ''), today);
      });
    }
    if (size === 'desktop') await check('an open terminal changes at once, on the same connection', async () => {
      // Settings is a page of its own, so the terminal that stays on show is the one in the bottom panel
      await page.evaluate(() => localStorage.setItem('homebot-panel', 'look'));
      await page.goto(BASE);
      await page.locator('.xterm-scrollable-element').waitFor();
      await page.waitForTimeout(800);
      let sockets = 0;
      page.on('websocket', () => sockets++);
      await page.locator('.xterm-scrollable-element').evaluate((el) => { el.dataset.same = '1'; });
      await choose(page, 'Graphite');
      const now = await settled(page, 'graphite');
      assert.equal(now.terminal, 'rgb(255, 255, 255)');
      assert.equal(sockets, 0);
      assert.equal(await page.locator('.xterm-scrollable-element[data-same]').count(), 1);
    });
    await post(page, '/tmux/api/sessions/look', null, 'DELETE');
    if (size === 'desktop') await check('a diagram on the screen is drawn again in the chosen look', async () => {
      fs.writeFileSync(`${STAGE}/docs/look-diagram.md`, '```mermaid\nflowchart LR\n  A[Seed] --> B[Plant]\n```\n', { mode: 0o644 });
      await page.evaluate(() => localStorage.removeItem('homebot-look'));
      await page.goto(`${BASE}/?file=look-diagram.md`);
      const box = page.locator('.mermaid-diagram svg .node rect').first();
      const fill = () => box.evaluate((el) => getComputedStyle(el).fill);
      await box.waitFor();
      const before = await fill();
      await page.evaluate(() => { document.documentElement.dataset.look = 'graphite'; });
      await page.waitForFunction((was) => { const el = document.querySelector('.mermaid-diagram svg .node rect'); return el && getComputedStyle(el).fill !== was; }, before);
      const secondary = await page.evaluate(() => { const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--secondary)'; const c = getComputedStyle(probe).color; probe.remove(); return c; });
      assert.equal(await fill(), secondary);
      await page.screenshot({ path: `${SHOTS}/look-diagram.png` });
    });
    await page.context().close();
  }
  assert.deepEqual(errors, []);
  console.log('ok - no page errors');
} finally {
  await browser.close();
}
