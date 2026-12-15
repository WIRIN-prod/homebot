// The workbench against the staging stack (test/stage.sh up): tabs in both groups, the status bar and the palette's commands.
// Failures are collected, so one run shows all of them.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const DOCS = `${STAGE}/docs`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];

const page = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })).newPage();
page.setDefaultTimeout(5000);
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(BASE);
assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
const post = (path, body, method = 'POST') => page.evaluate(([p, b, m]) => fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json().catch(() => ({}))), [path, body, method]);
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 4).join(' | ')); await page.keyboard.press('Escape').catch(() => {}); }
};

await post('/agents/api/projects', { projects: [{ id: 'bench', label: 'Bench', cwd: DOCS }] });
const { session } = await post('/agents/api/sessions', { provider: 'claude', cwd: DOCS, project: 'bench' });
await post(`/agents/api/sessions/${session.id}`, { name: 'bench chat' });
await post('/tmux/api/sessions/wbterm', null, 'DELETE');
await post('/tmux/api/sessions', { name: 'wbterm', cwd: DOCS, project: 'bench' });
await page.evaluate(() => localStorage.removeItem('homebot-tabs'));

const strip = (group) => page.locator(`[role=tablist][aria-label="${group} tabs"]`);
const tab = (group, name) => strip(group).getByRole('tab', { name, exact: true });
const go = async (query) => { await page.goto(`${BASE}/${query}`); await page.waitForTimeout(700); };

await check('a chat in the address bar is the selected tab, named after it', async () => {
  await go(`?s=${session.id}`);
  await tab('Side', 'bench chat').waitFor();
  assert.equal(await tab('Side', 'bench chat').getAttribute('aria-selected'), 'true');
});
await check('opening a file adds a tab in the files group; the chat tab stays', async () => {
  await go(`?s=${session.id}&file=README.md`);
  await tab('Files', 'README.md').waitFor();
  assert.equal(await tab('Files', 'README.md').getAttribute('aria-selected'), 'true');
  await tab('Side', 'bench chat').waitFor();
  await page.screenshot({ path: `${process.env.SHOTS || STAGE}/workbench-chat-file.png` });
});
await check('tabs are remembered across a reload', async () => {
  await page.reload();
  await tab('Files', 'README.md').waitFor();
  await tab('Side', 'bench chat').waitFor();
});
await check('closing a chat tab does not close the session', async () => {
  await strip('Side').getByRole('button', { name: 'Close tab bench chat' }).click();
  await tab('Side', 'bench chat').waitFor({ state: 'detached' });
  assert.doesNotMatch(page.url(), /s=/);
  const { sessions } = await post('/agents/api/workspace', undefined, 'GET');
  assert.ok(sessions.some((s) => s.id === session.id), 'still open');
});
// opening ?term= itself starts the session again (the terminal server makes it), so it is ended while another tab is shown
await check('a terminal ended elsewhere leaves no tab after a reload', async () => {
  await go('?term=wbterm');
  await tab('Side', 'wbterm').waitFor();
  await go(`?s=${session.id}`);
  await tab('Side', 'wbterm').waitFor();
  await post('/tmux/api/sessions/wbterm', null, 'DELETE');
  await page.reload();
  await page.waitForTimeout(2500);
  assert.equal(await tab('Side', 'wbterm').count(), 0);
  assert.ok(!(await page.evaluate(() => localStorage.getItem('homebot-tabs'))).includes('wbterm'));
});
await check('the status bar says connected and how much usage is left', async () => {
  await go(`?s=${session.id}`);
  const bar = page.locator('footer[aria-label="Status"]');
  await bar.getByText('Connected').waitFor();
  await bar.getByText(/5h 32%/).waitFor({ timeout: 8000 });
  await bar.getByRole('button', { name: /usage/i }).click();
  await page.getByText(/resets in/).first().waitFor();
  await page.keyboard.press('Escape');
});
await check('Ctrl+K opens the palette, and "theme" then Enter toggles the theme', async () => {
  const dark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
  const before = await dark();
  await page.locator('body').click({ position: { x: 700, y: 500 } }).catch(() => {});
  await page.keyboard.press('Control+k');
  await page.locator('[role=dialog] input').waitFor();
  await page.screenshot({ path: `${process.env.SHOTS || STAGE}/workbench-palette.png` });
  await page.keyboard.type('theme');
  await page.locator('[role=option]', { hasText: 'Toggle theme' }).waitFor();
  await page.keyboard.press('Enter');
  await page.waitForFunction((was) => document.documentElement.classList.contains('dark') !== was, before);
  if (!(await dark())) { await page.keyboard.press('Control+k'); await page.keyboard.type('theme'); await page.locator('[role=option]', { hasText: 'Toggle theme' }).waitFor(); await page.keyboard.press('Enter'); }
});
await check('the title bar search opens the palette', async () => {
  await page.getByRole('button', { name: /Search files, chats, commands/ }).click();
  await page.locator('[role=dialog] input').waitFor();
  await page.keyboard.press('Escape');
});
await check('Alt+[ typed in the message box stays there and does not switch tabs', async () => {
  await go('?new=1');
  await go(`?s=${session.id}`);
  assert.ok((await strip('Side').getByRole('tab').count()) >= 2);
  const box = page.locator('.chat-pane').getByRole('textbox', { name: 'Message' });
  await box.click();
  const url = page.url();
  await page.keyboard.press('Alt+BracketLeft');
  await page.waitForTimeout(500);
  assert.equal(page.url(), url);
  await box.fill('');
});
await check('phone: the terminal header switches between open terminals', async () => {
  for (const name of ['wbphone1', 'wbphone2']) { await post(`/tmux/api/sessions/${name}`, null, 'DELETE'); await post('/tmux/api/sessions', { name, cwd: DOCS }); }
  const phone = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  const p = await phone.newPage();
  p.setDefaultTimeout(5000);
  p.on('pageerror', (e) => errors.push(e.message));
  try {
    await p.goto(`${BASE}/?term=wbphone1`); await p.locator('.xterm').waitFor();
    await p.goto(`${BASE}/?term=wbphone2`); await p.locator('.xterm').waitFor();
    const tabs = p.locator('.term-tabs [role=tab]');
    await tabs.filter({ hasText: 'wbphone1' }).waitFor();
    await tabs.filter({ hasText: 'wbphone2' }).waitFor();
    assert.equal(await p.locator('[role=tablist][aria-label$=" tabs"]').count(), 0, 'no workbench strip on a phone');
    await tabs.filter({ hasText: 'wbphone1' }).tap();
    await p.waitForURL(/term=wbphone1/);
  } finally {
    await phone.close();
    for (const name of ['wbphone1', 'wbphone2']) await post(`/tmux/api/sessions/${name}`, null, 'DELETE');
  }
});
await check('below 1000px there are no tab strips', async () => {
  await page.setViewportSize({ width: 900, height: 800 });
  await go(`?s=${session.id}`);
  await page.locator('.chat-pane').waitFor();
  assert.equal(await page.locator('[role=tablist][aria-label$=" tabs"]').count(), 0);
  await page.setViewportSize({ width: 1440, height: 900 });
});

await post(`/agents/api/sessions/${session.id}/close`, {});
await browser.close();
if (errors.length) failed.push(`page errors: ${errors.join('; ')}`);
if (failed.length) { console.log(`${failed.length} failed`); process.exit(1); }
console.log('all workbench checks passed');
