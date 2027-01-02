// OpenCode wherever an agent is chosen, on a computer and a phone, against the staging stack (test/stage.sh up) with stand-in agents.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// Past chats is a folding section at the end of the chat list; it stays as it was left
const unfold = async (side) => { const head = side.getByRole('button', { name: 'Past chats' }); if (await head.getAttribute('aria-expanded') !== 'true') await head.click(); };
const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 6).join(' | ')); }
};
async function open(options) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
  return page;
}
const post = (page, path, body) => page.evaluate(([p, b]) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json()), [path, body]);
const pane = (page) => page.locator('.chat-pane, .new-chat').first();
const said = (page, text) => page.locator('.chat-pane .msg-agent', { hasText: text }).last().waitFor();
const confirm = (page) => page.locator('.auto-confirm');
const permissions = (scope) => scope.getByRole('combobox', { name: 'Permissions' });
const chooseMode = async (page, scope, name) => { await permissions(scope).click(); await page.getByRole('option', { name, exact: true }).click(); };

// agent, permissions, own branch and git details are folded under the message box
const options = async (p) => { const t = p.locator('.chat-options').getByRole('button').first(); await t.waitFor(); if (await t.getAttribute('aria-expanded') !== 'true') await t.click(); };
async function confirmAuto(page, scope) {
  assert.match(await permissions(scope).innerText(), /Ask before acting/, 'a new chat starts on Ask');
  await chooseMode(page, scope, 'Auto (no safety check)');
  await confirm(page).getByRole('button', { name: 'Cancel' }).click();
  await confirm(page).waitFor({ state: 'detached' });
  assert.match(await permissions(scope).innerText(), /Ask before acting/, 'Cancel keeps the mode');
  await chooseMode(page, scope, 'Auto (no safety check)');
  await confirm(page).getByRole('button', { name: 'Use Auto' }).click();
  await confirm(page).waitFor({ state: 'detached' });
  assert.match(await permissions(scope).innerText(), /Auto \(no safety check\)/);
  await chooseMode(page, scope, 'Ask before acting');
  await chooseMode(page, scope, 'Auto (no safety check)'); // confirmed once, not asked again
  assert.equal(await confirm(page).count(), 0);
}

try {
  const desk = await open({ viewport: { width: 1400, height: 860 } });
  await post(desk, '/agents/api/projects', { projects: [{ id: 'oc', label: 'Open project', cwd: `${STAGE}/docs` }] });

  await check('computer: start an OpenCode chat, with Auto confirmed and a searched model', async () => {
    await desk.goto(`${BASE}/?new=oc`);
    await options(desk); await desk.getByRole('group', { name: 'Agent' }).getByRole('button', { name: 'OpenCode' }).click();
    await confirmAuto(desk, pane(desk));
    await pane(desk).getByRole('button', { name: 'Model and effort' }).click();
    const picker = desk.locator('.model-picker');
    await picker.getByText('Acme', { exact: true }).waitFor();
    await picker.getByLabel('Search models').fill('Bolt Model 147');
    assert.equal(await picker.getByRole('option').count() < 10, true, 'the search narrows hundreds down');
    await picker.getByRole('option', { name: 'Bolt Model 147' }).click();
    await picker.waitFor({ state: 'detached' });
    assert.match(await pane(desk).getByRole('button', { name: 'Model and effort' }).innerText(), /Bolt Model 147/);
    await desk.screenshot({ path: `${SHOTS}/opencode-new.png` });
    await pane(desk).getByRole('textbox', { name: 'Message' }).fill('hello from the computer');
    await pane(desk).getByLabel('Send', { exact: true }).click();
    await said(desk, 'You said: hello from the computer');
    await desk.locator('.chat-head [aria-label="OpenCode"]').waitFor();
    assert.equal(await desk.locator('.status-bar [aria-label$="usage"]').count(), 0, 'no usage meters for OpenCode');
  });
  await check('computer: the chat is there after a reload, restarts as OpenCode, and is in Past chats once closed', async () => {
    await desk.reload();
    await said(desk, 'You said: hello from the computer');
    await desk.getByRole('button', { name: 'Chat options' }).click();
    await desk.getByText('OpenCode reads changed settings and skills by itself.').waitFor();
    await desk.keyboard.press('Escape');
    const id = new URL(desk.url()).searchParams.get('s');
    await post(desk, `/agents/api/sessions/${id}/close`, {});
    await desk.goto(`${BASE}/?new=1`);
    await unfold(desk.locator('[data-sidebar="sidebar"]'));
    await desk.locator('.past-row', { hasText: 'hello from the computer' }).locator('[aria-label="OpenCode"]').waitFor();
  });
  await check('computer: schedule an OpenCode chat', async () => {
    await desk.goto(BASE);
    await desk.getByRole('button', { name: 'Options for Open project' }).click(); await desk.getByRole('menuitem', { name: 'Schedule a message' }).click();
    const later = desk.getByRole('dialog', { name: 'Schedule a message' });
    const newChat = later.getByRole('button', { name: 'A new chat' });
    await newChat.click();
    await later.getByRole('combobox', { name: 'Agent' }).click();
    await desk.getByRole('option', { name: 'OpenCode' }).click();
    await later.getByLabel('Message').fill('tidy up later');
    await later.getByRole('button', { name: 'Schedule' }).click();
    await desk.locator('.home-scheduled', { hasText: 'New OpenCode chat in Open project' }).waitFor();
  });
  await check('computer: OpenCode that is not installed offers to set it up, and one without a provider says so', async () => {
    let state = { state: 'missing', message: 'OpenCode is not installed yet.' };
    await desk.route('**/agents/api/opencode/status', (r) => r.fulfill({ json: state }));
    await desk.route('**/agents/api/opencode/install', (r) => r.fulfill({ json: (state = { state: 'installing', progress: 40, message: 'Downloading OpenCode 2.6.6: 40%' }) }));
    await desk.route('**/agents/api/catalog?provider=opencode*', (r) => r.fulfill({ json: { models: [{ value: '', label: 'Default', efforts: [] }], commands: [] } }));
    await desk.goto(`${BASE}/?new=oc`);
    await options(desk); await desk.getByRole('group', { name: 'Agent' }).getByRole('button', { name: 'OpenCode' }).click();
    const card = desk.locator('.opencode-setup');
    await card.getByText('about 270 MB').waitFor();
    await card.getByText('~/.local/share/homebot/opencode').waitFor();
    await desk.setViewportSize({ width: 390, height: 844 });
    assert.equal(await card.evaluate((c) => [c, ...c.querySelectorAll('*')].every((e) => e.getBoundingClientRect().right <= innerWidth)), true, 'the folder wraps on a narrow screen');
    await desk.screenshot({ path: `${SHOTS}/opencode-setup-narrow.png` });
    await desk.setViewportSize({ width: 1400, height: 860 });
    await card.getByRole('button', { name: 'Set up OpenCode' }).click();
    await card.getByRole('progressbar', { name: 'Download' }).waitFor();
    await card.getByText('Downloading OpenCode 2.6.6: 40%').waitFor();
    state = { state: 'stopped', message: 'installed' };
    await card.getByText('No model provider yet').waitFor();
    await card.getByRole('button', { name: 'Provider settings' }).waitFor();
    await desk.unrouteAll();
  });

  const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await check('phone: start an OpenCode chat, with Auto confirmed', async () => {
    await phone.goto(`${BASE}/?new=oc`);
    await options(phone); await phone.getByRole('group', { name: 'Agent' }).getByRole('button', { name: 'OpenCode' }).click();
    await confirmAuto(phone, pane(phone));
    await phone.screenshot({ path: `${SHOTS}/opencode-phone.png` });
    await pane(phone).getByRole('textbox', { name: 'Message' }).fill('hello from the phone');
    await pane(phone).getByLabel('Send', { exact: true }).click();
    await said(phone, 'You said: hello from the phone');
    await phone.reload();
    await said(phone, 'You said: hello from the phone');
    assert.equal(await phone.locator('.five-hour-bar').count(), 0);
  });
  await check('phone: the project screen starts OpenCode chats too', async () => {
    await phone.goto(`${BASE}/?project=oc`);
    const box = phone.locator('.project-screen');
    await box.getByRole('button', { name: /^Agent:/ }).click();
    await phone.getByRole('menuitemradio', { name: 'OpenCode' }).click();
    await box.getByRole('textbox', { name: 'New chat in Open project' }).fill('from the project');
    await box.getByRole('button', { name: 'Send' }).click();
    await said(phone, 'You said: from the project');
    await phone.locator('.chat-pane textarea[placeholder^="Message OpenCode"]').waitFor();
  });
} finally {
  if (errors.length) console.log('page errors:', errors);
  await browser.close();
}
if (failed.length || errors.length) process.exit(1);
