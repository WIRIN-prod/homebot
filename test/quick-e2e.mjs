// Quick commands on both sizes: saved on the desktop, one tap on the phone, typed and not run. Needs test/stage.sh up.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;
const DOCS = `${STAGE}/docs`, RAN = `${DOCS}/quick-ran`;
fs.rmSync(RAN, { force: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [];
async function open(extra) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...extra });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  assert.equal(await post(page, '/api/auth/login', { email: 'stage@example.test', password: 'stage-passphrase-0123' }), 200);
  await page.reload();
  return page;
}
const post = (page, path, body, method = 'POST') => page.evaluate(([p, b, m]) => fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.status), [path, body, method]);
const check = async (name, fn) => { await fn(); console.log('ok -', name); };
const screen = (page) => page.locator('.xterm-rows').innerText();
const typed = (page) => page.waitForFunction(() => document.querySelector('.xterm-rows')?.innerText.replace(/\n/g, '').includes('touch quick-ran'));
const add = async (page, label, text, kind) => {
  const dialog = page.getByRole('dialog', { name: 'Quick commands' });
  await dialog.getByRole('button', { name: 'Add command' }).click();
  await dialog.getByLabel('Label').fill(label);
  if (kind) await dialog.getByRole('button', { name: kind }).click();
  await dialog.getByLabel('Text').fill(text);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await dialog.getByRole('button', { name: `Edit ${label}` }).waitFor();
};

try {
  const desk = await open({ viewport: { width: 1400, height: 860 } });
  assert.equal(await post(desk, '/agents/api/projects', { projects: [{ id: 'docs', label: 'Docs', cwd: DOCS }] }), 200);
  await post(desk, '/tmux/api/sessions/quick', null, 'DELETE');
  assert.equal(await post(desk, '/tmux/api/sessions', { name: 'quick', cwd: DOCS }), 200);

  await check('desktop: a command is saved from the pane header, and a tap types it without running it', async () => {
    await desk.goto(`${BASE}/?term=quick`); await desk.locator('.xterm').waitFor();
    await desk.getByRole('button', { name: 'Commands', exact: true }).click();
    await add(desk, 'Mark', 'touch quick-ran');
    await add(desk, 'Ask', 'Summarise what changed', 'Chat message');
    await desk.screenshot({ path: `${SHOTS}/quick-desktop.png` });
    await desk.getByRole('dialog').getByRole('button', { name: /^Mark/ }).click();
    await typed(desk);
    await desk.waitForTimeout(700);
    assert.equal(fs.existsSync(RAN), false, 'typed, not run');
    assert.ok(await desk.evaluate(() => document.activeElement.closest('.term-host') !== null), 'Enter goes to the terminal');
    await desk.keyboard.press('Control+c');
  });

  const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await check('phone: the same command is one tap away behind ⚡, typed and not run, with the keyboard left alone', async () => {
    await phone.goto(`${BASE}/?term=quick`); await phone.locator('.xterm').waitFor();
    await phone.waitForTimeout(1000);
    await desk.keyboard.press('Control+l');
    await phone.waitForFunction(() => !document.querySelector('.xterm-rows').innerText.replace(/\n/g, '').includes('touch quick-ran'));
    assert.equal(await phone.getByRole('button', { name: 'Commands', exact: true }).isVisible(), false, 'no second button on a phone');
    assert.equal(await phone.locator('.term-keys button').first().getAttribute('aria-label'), 'Quick commands');
    await phone.locator('.term-host').tap();
    const focused = () => phone.evaluate(() => `${document.activeElement.tagName} ${document.activeElement.className}`);
    const before = await focused();
    await phone.getByRole('button', { name: 'Quick commands', exact: true }).tap();
    await phone.getByRole('dialog').getByRole('button', { name: /^Mark/ }).waitFor();
    await phone.screenshot({ path: `${SHOTS}/quick-phone.png` });
    assert.equal(await focused(), before, 'opening the list moved focus');
    await phone.getByRole('dialog').getByRole('button', { name: /^Mark/ }).tap();
    await typed(phone);
    assert.equal(await focused(), before, 'the tap moved focus');
    await phone.waitForTimeout(700);
    assert.equal(fs.existsSync(RAN), false, 'typed, not run');
  });

  await check('chat: a saved message is among the / suggestions and goes into the box unsent', async () => {
    for (const page of [desk, phone]) {
      await page.goto(`${BASE}/?new=1`);
      const box = page.getByRole('textbox', { name: 'Message' });
      await box.fill('/Ask');
      await page.getByRole('option', { name: /Ask/ }).click();
      assert.equal(await box.inputValue(), 'Summarise what changed');
    }
  });

  await check('edit and remove from the same list', async () => {
    await desk.goto(`${BASE}/?term=quick`); await desk.locator('.xterm').waitFor();
    await desk.getByRole('button', { name: 'Commands', exact: true }).click();
    const dialog = desk.getByRole('dialog', { name: 'Quick commands' });
    await dialog.getByRole('button', { name: 'Edit Mark' }).click();
    await dialog.getByLabel('Label').fill('Marker');
    await dialog.getByRole('button', { name: 'Save' }).click();
    for (const label of ['Marker', 'Ask']) {
      await dialog.getByRole('button', { name: `Remove ${label}` }).click();
      await dialog.getByRole('button', { name: `Remove ${label}` }).click();
    }
    await dialog.getByText('Nothing saved yet.').waitFor();
  });
  assert.deepEqual(errors, []);
} finally {
  await post(await browser.contexts()[0].pages()[0], '/tmux/api/sessions/quick', null, 'DELETE').catch(() => {});
  await browser.close();
}
