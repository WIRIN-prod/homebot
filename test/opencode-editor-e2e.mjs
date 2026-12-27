// The full config editor on a computer and a phone, against the staging stack (test/stage.sh up) with stand-in agents.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;
const FILE = path.join(STAGE, 'home/.config/opencode/opencode.jsonc'); // the stand-in agents' home
const START = '{\n  // mine\n  "model": "acme/bolt",\n  "providers": { "acme": { "settings": { "apiKey": "hunter2-editor" } } }\n}\n';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 6).join(' | ')); }
};
const now = () => fs.readFileSync(FILE, 'utf8');
const until = async (fn) => { for (let i = 0; i < 80 && !fn(); i++) await new Promise((r) => setTimeout(r, 100)); assert.ok(fn(), String(fn)); };

async function open(options) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
  return page;
}

// the same checks at both sizes; `enter` opens the OpenCode settings, `leave` is how a person goes away from them
async function run(size, page, enter, leave, gone) {
  const box = page.locator('.opencode-editor'), text = box.getByRole('textbox', { name: 'Config file' });
  const save = box.getByRole('button', { name: 'Save', exact: true });
  const enabled = () => save.isEnabled();
  const ready = async () => { for (let i = 0; i < 80 && !(await enabled()); i++) await page.waitForTimeout(100); assert.ok(await enabled(), 'Save is on'); };
  const confirm = (name) => page.locator('.auto-confirm, [data-slot="alert-dialog-content"]').getByRole('button', { name, exact: true }).click();
  const type = async (from, to) => text.fill((await text.inputValue()).replace(from, to));
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, START);
  await enter();
  await page.getByRole('button', { name: 'Config file' }).click();

  await check(`${size}: the key is a mask, and stays in the file through a save`, async () => {
    await box.getByText(FILE.replace(/^\/home\/[^/]+/, '~')).waitFor();
    assert.ok(!(await text.inputValue()).includes('hunter2'));
    assert.match(await text.inputValue(), /••••••••/);
    assert.equal(await save.isEnabled(), false, 'nothing to save yet');
    await type('acme/bolt', 'acme/nut');
    await ready();
    await save.click();
    await box.getByText('Saved. Open chats use it at your next message.').waitFor();
    assert.equal(now(), START.replace('acme/bolt', 'acme/nut'));
  });
  await check(`${size}: broken text lists the mistake with its line, and Save stays off`, async () => {
    const good = await text.inputValue();
    await type('"model": "acme/nut",', '"model": 5,');
    await box.locator('.config-problems').getByText(/^Line 3: model:/).waitFor();
    assert.equal(await save.isEnabled(), false);
    await text.fill('{ "model": ');
    await box.locator('.config-problems').getByText(/not valid JSONC/).waitFor();
    assert.equal(await save.isEnabled(), false);
    await text.fill(good);
    await box.locator('.config-problems').waitFor({ state: 'detached' });
  });
  await check(`${size}: a file changed elsewhere is shown, and the text is kept`, async () => {
    await type('acme/nut', 'acme/mine');
    fs.writeFileSync(FILE, START.replace('acme/bolt', 'acme/theirs'));
    await box.getByText('This file was changed elsewhere').waitFor({ timeout: 12_000 });
    assert.match(await text.inputValue(), /acme\/mine/);
    assert.equal(await save.isEnabled(), false);
    await box.getByRole('button', { name: 'Keep my text' }).click();
    await ready();
    await save.click();
    await until(() => now().includes('acme/mine'));
    assert.ok(now().includes('hunter2-editor'));
  });
  await check(`${size}: undo puts the last save back`, async () => {
    await box.getByRole('button', { name: 'Undo last save' }).click();
    await confirm('Undo');
    await until(() => now().includes('acme/theirs'));
  });
  await check(`${size}: the list of settings adds one and jumps to one`, async () => {
    await box.getByText('All settings').click();
    await box.locator('.all-settings button', { hasText: 'snapshots' }).first().click();
    await until(() => true);
    await box.getByText('Not saved yet').waitFor();
    assert.match(await text.inputValue(), /"snapshots": true/);
    await box.locator('.all-settings button', { has: page.locator('code', { hasText: /^model$/ }) }).click();
    for (let i = 0; i < 40; i++) if (await text.evaluate((el) => el.value.slice(el.selectionStart).startsWith('"model"'))) break; else await page.waitForTimeout(100);
    assert.ok(await text.evaluate((el) => el.value.slice(el.selectionStart).startsWith('"model"')));
    await page.screenshot({ path: `${SHOTS}/opencode-editor-${size}.png` });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'nothing sticks out sideways');
  });
  await check(`${size}: leaving with unsaved text asks first`, async () => {
    const ask = page.getByRole('alertdialog', { name: 'Leave without saving?' });
    const answer = async (name) => { await ask.getByRole('button', { name }).click(); await ask.waitFor({ state: 'detached' }); };
    await page.getByRole('button', { name: 'Forms', exact: true }).click();
    await answer('Stay');
    await leave();
    await answer('Stay');
    assert.match(await text.inputValue(), /"snapshots": true/, 'declined: still here with the text');
    await leave();
    await answer('Leave without saving');
    await gone();
  });
}

try {
  const desk = await open({ viewport: { width: 1400, height: 860 } });
  await desk.goto(BASE);
  await run('computer', desk,
    async () => {
      await desk.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Settings', exact: true }).click();
      await desk.locator('[data-sidebar="sidebar"]').getByRole('button', { name: 'OpenCode settings', exact: true }).click();
    },
    () => desk.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Home', exact: true }).click(), // the rail asks too
    () => desk.locator('.opencode-editor').waitFor({ state: 'detached' }));
  const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await run('phone', phone,
    () => phone.goto(`${BASE}/?set=opencode`),
    () => phone.evaluate(() => history.back()),
    () => phone.locator('.opencode-editor').waitFor({ state: 'detached' }));
} finally {
  if (errors.length) console.log('page errors:', errors);
  await browser.close();
}
if (failed.length || errors.length) process.exit(1);
