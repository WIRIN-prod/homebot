// Unsaved text and the deletes ask in Homebot's own dialog, on a computer and a phone, against the staging stack
// (test/stage.sh up) with stand-in agents.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const DIR = `${STAGE}/docs/leave`;
const SHOTS = process.env.SHOTS || STAGE;
rmSync(DIR, { recursive: true, force: true }); mkdirSync(DIR, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 6).join(' | ')); }
};

async function open(options) {
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true, ...options })).newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  // closing or reloading the tab keeps the browser's warning; any other dialog of the browser's is a mistake
  page.on('dialog', (d) => { if (d.type() !== 'beforeunload') errors.push(`the browser's own dialog: ${d.message()}`); d.accept(); });
  await page.goto(BASE);
  assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
  return page;
}
const post = (page, path, body) => page.evaluate(([p, b]) => fetch(`/agents/api/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json()), [path, body]);

function helpers(page) {
  const dialog = page.getByRole('alertdialog', { name: 'Leave without saving?' });
  const go = (by) => page.evaluate((n) => history.go(n), by);
  const gone = () => dialog.waitFor({ state: 'detached' });
  // leaving by `leave` asks; Stay (by its button, or Esc) keeps the address, the history and, checked by `kept`, the text
  const stays = async (leave, kept, esc) => {
    const url = page.url(), length = await page.evaluate(() => history.length);
    await leave();
    await dialog.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === 'Stay'); // the safe button has the focus
    assert.equal(page.url(), url, 'the address is kept while asking');
    if (esc) await page.keyboard.press('Escape'); else await dialog.getByRole('button', { name: 'Stay' }).click();
    await gone();
    await page.waitForTimeout(300);
    assert.equal(await dialog.count(), 0, 'not asked again');
    assert.equal(page.url(), url);
    assert.equal(await page.evaluate(() => history.length), length, 'no extra entry');
    await kept();
  };
  const leaves = async (leave) => { await leave(); await dialog.getByRole('button', { name: 'Leave without saving' }).click(); await gone(); };
  return { dialog, go, stays, leaves };
}

async function run(size, page) {
  const phone = size === 'phone';
  const { dialog, go, stays, leaves } = helpers(page);
  const at = (query) => page.waitForFunction((q) => location.search === q, query);
  const rail = (name) => page.locator('[data-sidebar="sidebar"]').getByRole('button', { name, exact: true }).first().click();
  const tab = (name) => page.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name }).click();

  await post(page, 'projects', { projects: [{ id: 'leave', label: 'Leave', cwd: DIR }] });
  await post(page, 'pipelines', { project: 'leave', steps: [] });
  const { session } = await post(page, 'sessions', { provider: 'claude', cwd: DIR, project: 'leave' });

  const steps = page.locator('.pipeline-step');
  const edit = async () => {
    const menu = page.getByRole('button', { name: 'Board menu' });
    await menu.or(page.getByRole('button', { name: 'Pipelines' })).first().waitFor();
    if (await menu.count()) { await menu.click(); await page.getByRole('menuitem', { name: 'Pipelines' }).click(); } else await page.getByRole('button', { name: 'Pipelines' }).click();
    await page.getByRole('button', { name: 'Add a build or test step' }).click();
    await steps.getByLabel('Name').fill('Unsaved');
  };
  const kept = async () => assert.equal(await steps.getByLabel('Name').inputValue(), 'Unsaved');

  await check(`${size}: unsaved pipeline steps ask; Stay keeps them, Leave goes`, async () => {
    await page.goto(BASE);
    if (phone) await tab('Board'); else await rail('Board');
    await edit();
    // a link inside the page
    await stays(async () => { if (phone) { await page.getByRole('button', { name: 'Board menu' }).click(); await page.getByRole('menuitem', { name: 'Workflows' }).click(); } else await page.getByRole('button', { name: 'Workflows' }).click(); }, kept);
    await stays(() => page.getByRole('button', { name: 'Back to the board' }).click(), kept, true);
    // the rail, or a phone's tab
    await stays(() => (phone ? tab('Apps') : rail('Apps')), kept);
    await page.screenshot({ path: `${SHOTS}/leave-${size}.png` });
    await leaves(() => (phone ? tab('Apps') : rail('Apps')));
    await at(phone ? '?tab=apps' : '?app=_apps');
  });

  await check(`${size}: Back and Forward ask and leave history as it was`, async () => {
    // a chat, its memory, the chat again: the memory editor in the middle has a step both ways
    await page.goto(`${BASE}/?s=${session.id}`);
    await page.locator('.chat-pane').waitFor();
    await page.keyboard.press('Control+k');
    await page.getByRole('option', { name: 'Show memory' }).click();
    const pane = page.getByRole('region', { name: 'Memory' });
    await pane.waitFor();
    const memory = new URL(page.url()).search;
    await page.getByRole('dialog').waitFor({ state: 'detached' }); // the search box is still fading out
    await page.keyboard.press('Control+k');
    await page.getByRole('option', { name: 'Toggle theme' }).waitFor();
    await page.getByRole('option', { name: 'Home' }).click();
    await at('');
    await go(-1);
    await pane.waitFor();
    await pane.getByRole('button', { name: /^Project CLAUDE\.md/ }).click();
    await pane.getByRole('button', { name: /^(Edit|Create)$/ }).click();
    const box = pane.getByRole('textbox', { name: /^Edit / });
    await box.fill(`remember this (${size})`);
    const text = async () => assert.equal(await box.inputValue(), `remember this (${size})`);
    await stays(() => go(-1), text);
    await stays(() => go(1), text, true);
    // another file in the same list would drop the text too
    await stays(() => pane.getByRole('button', { name: /^Your CLAUDE\.md/ }).click(), text);
    if (phone) await stays(() => page.getByRole('button', { name: 'Back', exact: true }).click(), text);
    else await stays(() => rail('Board'), text);
    await leaves(() => go(1));
    await at('');
    await go(-1);
    await at(memory);
    await pane.waitFor();
    await go(-1);
    await at(`?s=${session.id}`);
    assert.equal(await dialog.count(), 0, 'nothing unsaved, nothing asked');
  });

  await check(`${size}: unsaved OpenCode config asks`, async () => {
    const editor = page.locator('.opencode-editor'), box = editor.getByRole('textbox', { name: 'Config file' });
    if (phone) {
      await page.goto(`${BASE}/?set=opencode`);
    } else {
      await page.goto(BASE);
      await rail('Settings');
      await rail('OpenCode settings');
    }
    await page.getByRole('button', { name: 'Config file' }).click();
    await editor.waitFor();
    await box.fill('{ "model": "acme/unsaved" }');
    const text = async () => assert.match(await box.inputValue(), /acme\/unsaved/);
    await stays(() => page.getByRole('button', { name: 'Forms', exact: true }).click(), text);
    if (phone) {
      await stays(() => page.getByRole('button', { name: 'Back', exact: true }).click(), text);
      await stays(() => go(-1), text, true);
      await leaves(() => go(-1));
    } else {
      // another screen in the list, then Back
      await stays(() => rail('Appearance'), text);
      await stays(() => go(-1), text, true);
      await leaves(() => rail('Home'));
    }
    await editor.waitFor({ state: 'detached' });
  });

  await check(`${size}: removing a memory asks by name`, async () => {
    await page.goto(`${BASE}/?memory=${encodeURIComponent(DIR)}`);
    const pane = page.getByRole('region', { name: 'Memory' });
    await pane.getByRole('button', { name: 'New project rule file' }).click();
    await pane.getByRole('textbox', { name: 'File name' }).fill(`gone-${size}`);
    await pane.getByRole('button', { name: 'Create', exact: true }).click();
    await pane.getByRole('textbox', { name: /^Edit / }).waitFor();
    await pane.getByRole('button', { name: 'Cancel' }).click();
    await pane.getByRole('button', { name: 'Remove', exact: true }).click();
    const sure = page.getByRole('alertdialog', { name: `Remove gone-${size}.md?` });
    await sure.getByRole('button', { name: 'Remove', exact: true }).click();
    await pane.getByRole('button', { name: new RegExp(`gone-${size}`) }).waitFor({ state: 'detached' });
  });
}

try {
  await run('computer', await open({ viewport: { width: 1400, height: 860 } }));
  await run('phone', await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }));
} finally {
  if (errors.length) console.log('page errors:', errors);
  await browser.close();
}
if (failed.length || errors.length) process.exit(1);
