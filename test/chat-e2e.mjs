// Browser checks of the chats against the staging stack (test/stage.sh up), with stand-in agents.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// Past chats is a folding section at the end of the chat list; it stays as it was left
const openPast = async (side) => { const head = side.getByRole('button', { name: 'Past chats' }); if (await head.getAttribute('aria-expanded') !== 'true') await head.click(); };
const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const FOLDER = `${STAGE}/docs/a b/it's ü`;
const SHOTS = process.env.SHOTS || STAGE;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], outside = [];
const check = async (name, fn) => { await fn(); console.log('ok -', name); };

async function open(options) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => { if (!r.url().startsWith(BASE) && !r.url().startsWith('data:')) outside.push(r.url()); });
  await page.goto(BASE);
  return page;
}
const api = (page, path, body) => page.evaluate(async ([path, body]) => {
  const r = await fetch(path, { method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  return r.status;
}, [path, body]);
const login = async (page) => { assert.equal(await api(page, '/api/auth/login', { email: 'stage@example.test', password: 'stage-passphrase-0123' }), 200); await page.reload(); };
const pane = (page) => page.locator('.chat-pane');
const side = (page) => page.locator('[data-sidebar="sidebar"]');
const dialog = (page) => page.locator('[data-slot=dialog-content], [data-slot=alert-dialog-content]');
const pick = (page, name) => page.getByRole('menuitem', { name }).click();
const act = async (page, name, what) => { await side(page).getByRole('button', { name: `Actions for ${name}` }).click(); await pick(page, what); };
// agent, permissions, own branch and git details are folded under the message box
const options = async (p) => { const t = p.locator('.chat-options').getByRole('button').first(); await t.waitFor(); if (await t.getAttribute('aria-expanded') !== 'true') await t.click(); };
// the New chat page: the agent is chosen there, and the first message opens the chat
const begin = async (page, agent, text) => {
  const screen = page.getByRole('region', { name: 'New chat' });
  await options(screen);
  await screen.getByRole('group', { name: 'Agent' }).getByRole('button', { name: agent }).click();
  await screen.getByRole('textbox').fill(text);
  await screen.getByRole('textbox').press('Enter');
  await page.waitForURL(/s=s_/);
};
const unfold = async (page) => { const more = side(page).locator('.more-projects[aria-expanded="false"]'); if (await more.count()) await more.click(); };
const tab = (page, name) => side(page).getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: new RegExp(`^${name}`) }).click(); // its count may follow
const row = (page, text) => side(page).locator('.chat-row', { hasText: text });
const project = (page, name) => side(page).locator('.project', { has: page.locator('.project-name', { hasText: new RegExp(`^${name}`) }) });
const said = (page, text) => pane(page).locator('.msg-agent', { hasText: text }).last().waitFor({ timeout: 8000 });
// the turn's steps fold closes when the turn ends; open it again
const unfoldSteps = async (page) => {
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-pane .msg-steps > div:first-child > button[aria-expanded]')].at(-1)?.getAttribute('aria-expanded') === 'false', null, { timeout: 8000 });
  await pane(page).locator('.msg-steps > div:first-child > button[aria-expanded]').last().click();
};
// unsent text stays when you leave the chat and come back, and after a reload; sending clears it
const draftStays = async (page, leave) => {
  const box = pane(page).getByRole('textbox', { name: 'Message' });
  const kept = () => page.waitForFunction(() => document.querySelector('.chat-pane textarea')?.value === 'half a thought', null, { timeout: 8000 });
  await box.fill('half a thought');
  await leave();
  await kept();
  await page.reload();
  await kept();
  await pane(page).getByLabel('Send', { exact: true }).click();
  await said(page, 'You said: half a thought');
  assert.equal(await box.inputValue(), '');
  await page.reload();
  await box.waitFor({ timeout: 8000 });
  assert.equal(await box.inputValue(), '');
};
const send = async (page, text) => { await pane(page).getByRole('textbox', { name: 'Message' }).fill(text); await pane(page).getByLabel('Send', { exact: true }).click(); };

try {
  const page = await open({ viewport: { width: 1400, height: 860 } });
  await check('signed out: nothing from the agent service', async () => {
    assert.equal(await api(page, '/agents/api/workspace'), 401);
    assert.equal(await api(page, '/agents/api/sessions', { provider: 'claude', cwd: '/tmp' }), 401);
  });
  await login(page);
  await check('a page from elsewhere cannot start a session', async () => {
    const r = await page.request.post(`${BASE}/agents/api/sessions`, { headers: { origin: 'https://evil.example' }, data: { provider: 'claude', cwd: '/tmp' } });
    assert.equal(r.status(), 403);
  });
  await check('make the folder you are browsing a project', async () => {
    await page.goto(`${BASE}/?path=${encodeURIComponent("a b/it's ü")}`);
    await page.getByRole('button', { name: 'Add project from this folder' }).click();
    assert.equal(await dialog(page).getByLabel('Folder', { exact: true }).inputValue(), FOLDER);
    assert.equal(await dialog(page).getByLabel('Name').inputValue(), "it's ü");
    await dialog(page).getByLabel('Name').fill('Notes');
    await dialog(page).getByRole('button', { name: 'Create project' }).click();
    await side(page).getByRole('button', { name: 'Notes', exact: true }).waitFor({ timeout: 8000 });
    await page.getByRole('button', { name: 'Add project from this folder' }).waitFor({ state: 'detached' });
  });
  await check('make a project by browsing to a folder', async () => {
    await page.goto(`${BASE}/?new=1`); // New project is in the Chats list
    await side(page).getByRole('button', { name: 'New project' }).first().click();
    const browser_ = dialog(page).getByRole('group', { name: 'Folders' });
    await browser_.getByRole('button', { name: 'a b', exact: true }).click();
    assert.equal(await dialog(page).getByLabel('Folder', { exact: true }).inputValue(), `${STAGE}/docs/a b`);
    await dialog(page).getByRole('button', { name: 'Create project' }).click();
    await side(page).getByRole('button', { name: 'a b', exact: true }).first().waitFor({ timeout: 8000 });
    await page.waitForURL(/path=a\+b/);
  });
  await check('a project opens as its files; open Claude there and approve with a button', async () => {
    await page.goto(`${BASE}/?new=1`);
    await project(page, 'a b').or(side(page).locator('.more-projects')).first().waitFor({ timeout: 8000 });
    await unfold(page);
    await project(page, 'Notes').locator('.project-name').click();
    await page.locator('.file-card', { hasText: 'note.md' }).waitFor({ timeout: 8000 });
    await page.getByRole('button', { name: 'New chat here' }).click();
    await begin(page, 'Claude', 'please run the tests');
    await tab(page, 'Chats'); // the files stay beside it, and with them the Files list: Chats puts them away
    await side(page).locator('.chat-row', { hasText: 'please run the tests' }).waitFor({ timeout: 8000 });
    await pane(page).getByRole('button', { name: 'Allow', exact: true }).waitFor({ timeout: 8000 });
    await side(page).locator('.chat-row em.blocked').waitFor({ timeout: 8000 });
    await page.screenshot({ path: `${SHOTS}/chat-ask.png` });
    await pane(page).getByRole('button', { name: 'Allow', exact: true }).click();
    await said(page, 'All done.');
    await unfoldSteps(page);
    await pane(page).locator('.msg-tool [data-slot=trace-collapsible-trigger]').click();
    assert.match(await pane(page).locator('.msg-tool pre').innerText(), /8 passed/);
  });
  await check('answer a question', async () => {
    await send(page, 'which colour');
    await pane(page).getByRole('button', { name: /Blue/ }).click();
    await pane(page).getByRole('button', { name: 'Send answer' }).click();
    await said(page, 'You chose Blue.');
  });
  await check('Enter sends, Stop stops', async () => {
    // the message is slow to arrive: a Stop pressed meanwhile must not get there first and stop nothing
    await page.route('**/agents/api/sessions/*/send', async (route) => { await new Promise((ok) => setTimeout(ok, 700)); await route.continue(); }, { times: 1 });
    await pane(page).getByRole('textbox', { name: 'Message' }).fill('wait here');
    await page.keyboard.press('Enter');
    await pane(page).getByRole('button', { name: 'Stop', exact: true }).click();
    await pane(page).locator('.msg-note', { hasText: 'Stopped' }).waitFor({ timeout: 8000 });
    await pane(page).getByLabel('Send', { exact: true }).waitFor();
  });
  await check('a new message is added at the bottom, even if you had scrolled up', async () => {
    const view = pane(page).locator('[data-slot=message-scroller-viewport]');
    const fromEnd = () => view.evaluate((v) => Math.round(v.scrollHeight - v.scrollTop - v.clientHeight));
    const gapBelow = async (text) => {
      const [frame, bubble] = await Promise.all([view.boundingBox(), pane(page).locator('.msg-user', { hasText: text }).last().boundingBox()]);
      return Math.round(frame.y + frame.height - bubble.y - bubble.height);
    };
    for (let n = 1; n <= 6; n++) { await send(page, `filler ${n}\nline\nline\nline`); await said(page, `You said: filler ${n}`); }
    await view.evaluate((v) => { v.scrollTop = 0; v.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true })); });
    await page.waitForTimeout(500);
    await send(page, 'newest wait');
    await pane(page).locator('.msg-user', { hasText: 'newest wait' }).waitFor();
    await page.waitForTimeout(1500);
    const below = await gapBelow('newest wait'), end = await fromEnd();
    assert.ok(end < 40 && below < 160, `${end}px short of the end, ${below}px under the new message`);
    await pane(page).getByRole('button', { name: 'Stop', exact: true }).click();
  });
  await check('agent text cannot run script or load things; its files open in a drawer', async () => {
    await send(page, 'edit the note');
    await said(page, 'edited');
    await page.waitForFunction(() => !/working|needs you/.test(document.querySelector('[data-sidebar="sidebar"] .chat-row')?.innerText || ''), null, { timeout: 700 });
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
    assert.equal(await pane(page).locator('.msg-agent img').count(), 0);
    await pane(page).locator('.msg-link', { hasText: 'the note' }).click();
    const drawer = page.locator('.file-drawer');
    await drawer.locator('.markdown-body', { hasText: 'A file to read' }).waitFor({ timeout: 8000 });
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${SHOTS}/chat-file.png` });
    assert.equal((await drawer.boundingBox()).x, 0);
    const [download] = await Promise.all([page.waitForEvent('download'), drawer.getByRole('button', { name: 'Download this file' }).click()]);
    assert.equal(download.suggestedFilename(), 'note.md');
    await drawer.getByRole('button', { name: 'Close the file' }).click();
    await drawer.waitFor({ state: 'detached' });
    assert.ok(await pane(page).isVisible());
  });
  await check('paths and addresses in a reply are links: a folder, a missing file, a new tab', async () => {
    const folder = new URL(page.url()); // the chat's own folder
    await send(page, 'links please');
    await said(page, 'Done linking');
    const reply = pane(page).locator('.msg-agent', { hasText: 'Done linking' }).last();
    const drawer = page.locator('.file-drawer');
    await reply.locator('.msg-link', { hasText: 'nowhere.md' }).click();
    await drawer.getByText('This file is not here any more.').waitFor({ timeout: 8000 });
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
    await reply.locator('.msg-link', { hasText: /\/$/ }).click(); // the folder
    await drawer.locator('.file-grid').waitFor({ timeout: 8000 });
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
    const web = reply.getByRole('link', { name: 'https://example.com/docs' });
    assert.equal(await web.getAttribute('target'), '_blank');
    assert.equal(page.url(), folder.href);
  });
  await check('usage: what is left of the 5 hours and the week, and when each resets', async () => {
    const line = page.locator('footer[aria-label="Status"]').getByRole('button', { name: /^Claude:/ });
    await line.getByText('15% left this week').waitFor({ timeout: 8000 });
    assert.equal(await pane(page).locator('.usage').count(), 0, 'not in the chat header any more');
    await line.click();
    const usage = page.locator('[role=menu] .usage');
    await usage.locator('.usage-window', { hasText: '5 hours' }).getByText('32% left').waitFor();
    const week = usage.locator('.usage-window', { hasText: 'Week' });
    await week.getByText('15% left').waitFor();
    assert.match(await week.innerText(), /resets in (2d 23h|3d 0h)/);
    assert.match(await week.getAttribute('title'), /^Resets in /);
    await page.keyboard.press('Escape');
    await usage.waitFor({ state: 'detached' });
  });
  await check('a usage limit: the chat says when it will continue, and does when asked', async () => {
    await send(page, 'exhaust');
    const banner = pane(page).locator('.chat-resume');
    await banner.getByText(/continues by itself in (59m|1h)/).waitFor({ timeout: 8000 });
    await banner.getByRole('button', { name: 'Continue now' }).click();
    await said(page, 'You said: The usage limit has reset');
    await banner.waitFor({ state: 'detached' });
  });
  await check('open Codex and a terminal from the project; all stay after a reload', async () => {
    await project(page, 'Notes').getByRole('button', { name: 'New in Notes' }).click();
    await pick(page, 'New chat');
    await begin(page, 'Codex', 'hello codex');
    await said(page, 'You said: hello codex');
    await project(page, 'Notes').getByRole('button', { name: 'New in Notes' }).click();
    await pick(page, 'Terminal');
    await page.waitForFunction(() => document.querySelector('#term-folder')?.value);
    await dialog(page).getByLabel('Name').fill('shell');
    await dialog(page).getByRole('button', { name: 'Start session' }).click();
    await page.waitForURL(/term=shell/);
    await page.reload();
    await side(page).locator('.chat-row', { hasText: 'hello codex' }).waitFor({ timeout: 8000 });
    await side(page).locator('.chat-row', { hasText: 'please run the tests' }).waitFor();
    await side(page).locator('.session-row', { hasText: 'shell' }).waitFor({ timeout: 8000 });
    await page.screenshot({ path: `${SHOTS}/projects.png` });
    await page.evaluate(() => fetch('/tmux/api/sessions/shell', { method: 'DELETE' }));
  });
  await check('rename, close, find it in Past chats and reopen it', async () => {
    await act(page, 'hello codex', 'Rename');
    await dialog(page).getByLabel('Name').fill('second opinion');
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    await act(page, 'second opinion', 'Close');
    assert.match(await dialog(page).innerText(), /stays in Past chats/);
    await dialog(page).getByRole('button', { name: 'Close session' }).click();
    await side(page).locator('.chat-row', { hasText: 'second opinion' }).waitFor({ state: 'detached' });
    await openPast(side(page));
    await side(page).locator('.past-row', { hasText: 'hello codex' }).click(); // a past chat is a chat: its list comes with it
    await said(page, 'You said: hello codex');
    assert.equal(await pane(page).getByRole('textbox', { name: 'Message' }).count(), 0);
    await pane(page).getByRole('button', { name: 'Reopen as session' }).click();
    await page.waitForURL(/s=s_/);
    await send(page, 'and again');
    await said(page, 'You said: and again');
    await side(page).locator('.chat-row', { hasText: 'hello codex' }).waitFor();
  });
  const menu = async (name) => { await pane(page).getByRole('button', { name: 'Chat options' }).click(); await page.getByRole('menuitem', { name }).click(); };
  const box = () => pane(page).getByRole('textbox', { name: 'Message' });
  const mine = (text) => pane(page).locator('.msg-user', { hasText: text });
  const start = async (hello = 'good morning') => {
    await project(page, 'Notes').getByRole('button', { name: 'New in Notes' }).click();
    await pick(page, 'New chat');
    await begin(page, 'Claude', hello);
    await said(page, `You said: ${hello}`);
  };
  await check('! runs a command; its output shows in the chat and the agent gets it with the next message', async () => {
    await start();
    await box().fill('echo plain words');
    assert.equal(await pane(page).locator('[data-shell]').count(), 0);
    await box().fill('!');
    await pane(page).locator('[data-shell]').waitFor(); // red from the first character, as in Claude Code
    await box().focus(); // while typing, the red border must beat the blue focus ring
    await page.waitForTimeout(200);
    const [r, , b] = (await pane(page).locator('[data-shell]').evaluate((el) => getComputedStyle(el).borderTopColor)).match(/[\d.]+/g).map(Number);
    assert.ok(r > b, `shell border should be red, got rgb ${r},?,${b}`);
    await box().fill('!echo from-bang');
    await pane(page).getByLabel('Send', { exact: true }).click();
    await pane(page).locator('.msg-shell', { hasText: 'from-bang' }).waitFor({ timeout: 8000 });
    await send(page, 'what was that');
    await said(page, 'from-bang');
    await mine('what was that').locator('.msg-shell', { hasText: '! echo from-bang' }).waitFor();
    assert.doesNotMatch(await mine('what was that').innerText(), /bash-input/);
  });
  await check('pick model, effort and permissions', async () => {
    await start();
    await pane(page).getByRole('button', { name: 'Model and effort' }).click();
    await page.getByRole('menuitemradio', { name: 'high' }).click();
    await page.keyboard.press('Escape');
    await pane(page).locator('.model-menu', { hasText: 'Fake Large · high' }).waitFor({ timeout: 8000 });
    await pane(page).getByLabel('Permissions').click();
    await page.getByRole('option', { name: 'Auto' }).click();
    await pane(page).getByLabel('Permissions').filter({ hasText: 'Auto' }).waitFor();
    await pane(page).getByRole('button', { name: 'Model and effort' }).click();
    await page.getByRole('menuitemradio', { name: 'Fake Small' }).click();
    await page.keyboard.press('Escape');
    await pane(page).locator('.model-menu', { hasText: /^Fake Small$/ }).waitFor({ timeout: 8000 });
  });
  await check('/ commands and @ files complete as you type', async () => {
    await box().pressSequentially('/sh');
    await pane(page).getByRole('option', { name: /\/shout/ }).waitFor();
    await page.keyboard.press('Enter');
    assert.equal(await box().inputValue(), '/shout ');
    await box().pressSequentially('read @not');
    await pane(page).getByRole('option', { name: 'note.md' }).waitFor({ timeout: 8000 });
    await page.keyboard.press('Tab');
    assert.equal(await box().inputValue(), '/shout read @note.md ');
    await box().fill('');
  });
  await check('attach a file; it is sent and shown', async () => {
    await pane(page).locator('input[type=file]').setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('the plan') });
    await pane(page).locator('[data-slot=attachment][data-state=done]', { hasText: 'plan.txt' }).waitFor({ timeout: 8000 });
    await send(page, 'first question');
    await said(page, 'You said: first question');
    await mine('first question').locator('[data-slot=attachment]', { hasText: 'plan.txt' }).waitFor();
  });
  await check('a message typed while it works goes into the running reply, as in Claude Code', async () => {
    await send(page, 'wait please');
    await pane(page).getByRole('button', { name: 'Stop', exact: true }).waitFor();
    await box().fill('more words');
    await pane(page).getByLabel('Send into this reply').click();
    await mine('more words').waitFor({ timeout: 8000 });
    assert.equal(await pane(page).locator('.queued').count(), 0);
    await said(page, 'You said: more words');
    await pane(page).getByRole('button', { name: 'Stop', exact: true }).click();
    await pane(page).getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached', timeout: 8000 });
  });
  await check('switching to Auto answers the question that is waiting, without a new message', async () => {
    await pane(page).getByLabel('Permissions').click();
    await page.getByRole('option', { name: 'Ask before acting' }).click(); // an earlier check left it on Auto
    await send(page, 'run the checks');
    await pane(page).getByRole('button', { name: 'Allow', exact: true }).waitFor({ timeout: 8000 });
    await pane(page).getByLabel('Permissions').click();
    await page.getByRole('option', { name: 'Auto' }).click();
    await said(page, 'All done.');
    await pane(page).getByLabel('Permissions').click();
    await page.getByRole('option', { name: 'Ask before acting' }).click();
  });
  await check('a message typed while a question waits is queued; Stop hands it back', async () => {
    await send(page, 'run it now');
    await pane(page).getByRole('button', { name: 'Allow', exact: true }).waitFor({ timeout: 8000 });
    await box().fill('queued words');
    await pane(page).getByLabel('Queue message').click();
    await pane(page).locator('.queued', { hasText: 'queued words' }).waitFor({ timeout: 8000 });
    await pane(page).getByRole('button', { name: 'Stop', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.chat-pane textarea')?.value === 'queued words', null, { timeout: 8000 });
    await pane(page).locator('.queued').waitFor({ state: 'detached' });
    await box().fill('');
  });
  await check('thinking, tasks and diffs; context meter', async () => {
    await send(page, 'think about it');
    await said(page, 'Thought about it.');
    await unfoldSteps(page);
    await pane(page).locator('.msg-thinking').waitFor();
    await pane(page).locator('.msg-task').getByRole('button', { name: 'Stop task' }).click();
    await pane(page).locator('.msg-task', { hasText: 'stopped' }).waitFor({ timeout: 8000 });
    await send(page, 'edit the note again');
    await said(page, 'edited');
    await unfoldSteps(page);
    await pane(page).locator('.msg-tool [data-slot=trace-collapsible-trigger]').last().click();
    await pane(page).locator('.diff', { hasText: '+ new line' }).waitFor();
    await pane(page).locator('.context-meter', { hasText: '20%' }).click();
    await dialog(page).locator('.context-use', { hasText: 'Messages' }).waitFor({ timeout: 8000 });
    await page.screenshot({ path: `${SHOTS}/controls-context.png` });
    await dialog(page).getByRole('button', { name: 'Compact now' }).click();
    await pane(page).locator('.msg-note', { hasText: 'Conversation compacted' }).waitFor({ timeout: 8000 });
  });
  await check('a run of steps folds into one line; code can be copied; the header says where', async () => {
    await send(page, 'many things');
    await said(page, 'Found it');
    const steps = pane(page).locator('.msg-steps').last();
    const toggle = steps.locator('button[aria-expanded]').first();
    await page.waitForFunction(() => [...document.querySelectorAll('.msg-steps button[aria-expanded]')].at(-1)?.getAttribute('aria-expanded') === 'false', null, { timeout: 8000 });
    await toggle.scrollIntoViewIfNeeded();
    assert.match(await toggle.innerText(), /Read a file, searched, ran a command, edited a file/);
    assert.equal(await steps.locator('.steps-failed').innerText(), '1 failed');
    assert.equal(await steps.locator('.msg-tool').count(), 0);
    await toggle.click();
    assert.equal(await steps.locator('.msg-tool').count(), 4);
    assert.match(await steps.locator('.msg-tool').first().innerText(), /Read README\.md/);
    await pane(page).locator('.code-block', { hasText: 'js' }).getByRole('button', { name: 'Copy code' }).waitFor();
    await pane(page).getByLabel('Send', { exact: true }).waitFor({ timeout: 8000 });
    assert.ok(await pane(page).locator('.chat-head [title^="/"]').count());
  });
  await check('a subagent shows what it is doing, in the chat and in the session panel', async () => {
    await send(page, 'use a subagent');
    const card = pane(page).locator('.msg-agentcall').last();
    await card.filter({ hasText: 'Reading a.txt' }).waitFor({ timeout: 8000 });
    await said(page, 'The subagent finished.');
    assert.match(await card.innerText(), /general-purpose Read two files[\s\S]*2 tools · 3s/);
    await card.locator('[data-slot=trace-collapsible-trigger]').first().click();
    await card.locator('.agent-prompt', { hasText: 'Read a.txt and b.txt' }).waitFor();
    await card.locator('.msg-tool', { hasText: 'a.txt' }).waitFor();
    await card.locator('.markdown-body', { hasText: 'Both read: alpha and beta.' }).waitFor();
    await page.getByRole('button', { name: 'Session panel' }).click();
    const panel = page.locator('.session-panel');
    await panel.locator('.panel-task', { hasText: 'Read two files' }).waitFor();
    await panel.locator('.panel-step', { hasText: 'Report back' }).waitFor();
    await panel.getByText('20%', { exact: true }).waitFor({ timeout: 8000 });
    await page.screenshot({ path: `${SHOTS}/agents-panel.png` });
    await page.reload();
    await pane(page).locator('.msg-agentcall', { hasText: 'Read two files' }).first().waitFor({ timeout: 15000 }); // the panel holds a second one
    await panel.locator('.panel-task').first().waitFor();
    // after a reload the card's contents are only fetched when it is opened
    const again = pane(page).locator('.msg-agentcall', { hasText: 'Read two files' }).first();
    assert.equal(await again.locator('.msg-tool').count(), 0);
    await again.locator('[data-slot=trace-collapsible-trigger]').first().click();
    await again.locator('.msg-tool', { hasText: 'a.txt' }).waitFor({ timeout: 8000 });
    await again.locator('.markdown-body', { hasText: 'Both read: alpha and beta.' }).waitFor();
    assert.match(await again.innerText(), /2 tools/);
    await page.getByRole('button', { name: 'Session panel' }).click();
    await panel.waitFor({ state: 'detached' });
  });
  await check('a long chat opens at its newest messages and fetches older ones when you scroll up', async () => {
    await send(page, 'flood');
    await said(page, 'flood line 150.');
    await page.reload();
    await said(page, 'flood line 150.');
    const first = pane(page).locator('.msg-agent', { hasText: /flood line 1\./ });
    assert.equal(await first.count(), 0, 'not sent at first');
    await pane(page).locator('.older-messages').waitFor();
    for (let turn = 0; turn < 8 && !(await first.count()); turn++) {
      await pane(page).locator('[data-slot=message-scroller-viewport]').evaluate((el) => el.scrollTo({ top: 0 }));
      await page.waitForTimeout(900);
    }
    await first.waitFor();
    // what you were reading stays put: the view did not jump back to the top of what arrived
    assert.equal(await pane(page).locator('.older-messages').count(), 0);
    await pane(page).locator('[data-slot=message-scroller-viewport]').evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  });
  await check('the chat name is whole in its header, and messages are evenly spaced', async () => {
    const name = pane(page).locator('.chat-head h1');
    assert.ok(await name.evaluate((el) => el.scrollWidth <= el.clientWidth), 'name not cut short');
    const gaps = await pane(page).locator('[data-slot=message-scroller-viewport]').evaluate(() => {
      const items = [...document.querySelectorAll('.chat-pane [data-slot=message-scroller-item]')].slice(-12);
      // from what you see of one message to the next, leaving out buttons that only show on hover
      return items.slice(1).map((next, i) => { const seen = items[i].querySelector('.msg-actions')?.previousElementSibling || items[i]; return Math.round(next.getBoundingClientRect().top - seen.getBoundingClientRect().bottom); });
    });
    assert.ok(Math.max(...gaps) <= 32 && Math.min(...gaps) >= 20, `gaps: ${gaps}`);
  });
  await check('Connectors: add, search, filter and remove an MCP server without showing its secret; plugins and skills', async () => {
    const chatAt = page.url();
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Connectors', exact: true }).click();
    const custom = page.locator('.settings-screen'), screen = (name) => page.locator('[data-sidebar="sidebar"]').getByRole('button', { name, exact: true }).click();
    await screen('MCP servers');
    await custom.getByRole('button', { name: 'Add server' }).click();
    await custom.getByLabel('Name').fill('notes');
    await custom.getByLabel('Command', { exact: true }).fill('npx -y notes-server --api-key hunter2secret');
    await custom.getByLabel('Variables').fill('TOKEN=topsecret');
    await custom.getByRole('switch', { name: 'Add for Codex' }).click();
    await custom.getByRole('button', { name: 'Add', exact: true }).click();
    await custom.locator('.config-server').nth(1).waitFor({ timeout: 8000 });
    const shown = await custom.innerText();
    assert.match(shown, /notes[\s\S]*TOKEN set/);
    assert.doesNotMatch(shown, /hunter2secret|topsecret/);
    await custom.getByRole('button', { name: 'Check connections' }).click();
    await custom.getByText('Connected', { exact: true }).first().waitFor({ timeout: 8000 });
    await custom.getByText('No check for Codex').waitFor();
    // the search and the filter by agent
    await custom.getByRole('group', { name: 'Agent' }).getByRole('button', { name: 'Codex' }).click();
    await custom.getByText('1 of 2 match').waitFor();
    await custom.getByLabel('Search MCP servers').fill('no-such-server');
    await custom.getByText('Nothing matches.').waitFor();
    await custom.getByRole('button', { name: 'Clear' }).click();
    assert.equal(await custom.locator('.config-server').count(), 2);
    // typed text in the form is not lost without asking
    await custom.getByRole('button', { name: 'Add server' }).click();
    await custom.getByLabel('Name').fill('half');
    await screen('Skills');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Stay' }).click();
    assert.equal(await custom.getByLabel('Name').inputValue(), 'half');
    await custom.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Add server');
    await page.screenshot({ path: `${SHOTS}/connectors-mcp.png` });
    for (let left = await custom.locator('.config-server').count(); left > 0; left--) {
      await custom.getByRole('button', { name: 'Remove notes' }).first().click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
      await page.waitForFunction((n) => document.querySelectorAll('.config-server').length < n, left, { timeout: 8000 });
    }
    await screen('Plugins');
    await custom.getByRole('switch', { name: 'Use sample@market' }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Use sample@market"]')?.getAttribute('aria-checked') === 'false', null, { timeout: 8000 });
    await custom.getByLabel('Find a plugin').fill('chart');
    await custom.getByRole('button', { name: 'Search' }).click();
    await custom.locator('.config-found').getByRole('button', { name: 'Install' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Install' }).click();
    await custom.locator('.config-plugin', { hasText: 'charts@market' }).waitFor({ timeout: 8000 });
    await screen('Skills');
    await custom.getByLabel('Search skills').waitFor();
    await custom.getByRole('button', { name: 'Reload in open chats' }).click();
    await custom.getByText(/Reloaded in|No chat is running/).waitFor({ timeout: 8000 });
    // Back through the four screens to the chat it was opened from: each has its address, and reload keeps it
    await page.reload();
    await custom.getByRole('heading', { name: 'Skills', exact: true }).waitFor();
    for (let i = 0; i < 4; i++) await page.goBack();
    await custom.waitFor({ state: 'detached' });
    assert.equal(page.url(), chatAt);
    // opened again, a long chat starts at its end: the checks below want all of it
    await pane(page).locator('.older-messages').or(pane(page).locator('.msg-user')).first().waitFor({ state: 'attached' });
    for (const older = pane(page).locator('.older-messages'); await older.count();) { await older.click().catch(() => {}); await page.waitForTimeout(300); }
    await menu('Reload skills and plugins');
    await pane(page).getByText('Skills and plugins reloaded.').waitFor({ timeout: 8000 });
  });
  await check('Connectors: an OpenCode server is edited, switched off, signed in to and removed under its row', async () => {
    const tab = await page.context().newPage(), loaded = /\/api\/config\/opencode\/loaded/; // the chat under test is left as it is
    await tab.route(loaded, (route) => route.fulfill({ json: { mcp: [{ name: 'oc-notes', status: 'needs_auth', integrationID: 'oc-notes', methods: [{ id: 'oauth', type: 'external', label: 'Browser', fields: [] }] }] } }));
    await tab.goto(`${BASE}/?set=connectors`);
    const custom = tab.locator('.settings-screen'), mine = custom.locator('.config-server', { hasText: 'oc-notes' });
    const focused = () => tab.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent.trim());
    await custom.getByRole('button', { name: 'Add server' }).click();
    await custom.getByLabel('Name').fill('oc-notes');
    await custom.getByLabel('Command', { exact: true }).fill('npx -y notes-server');
    await custom.getByLabel('Variables').fill('TOKEN=topsecret');
    await custom.getByRole('switch', { name: 'Add for OpenCode' }).click();
    await custom.getByRole('switch', { name: 'Add for Claude' }).click();
    await custom.getByRole('button', { name: 'Add', exact: true }).click();
    await mine.waitFor({ timeout: 8000 });
    await custom.getByRole('button', { name: 'Edit oc-notes' }).click();
    assert.equal(await custom.getByLabel('Variables').inputValue(), 'TOKEN=', 'a saved value is not shown');
    await custom.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await focused(), 'Edit oc-notes');
    await custom.getByRole('button', { name: 'Edit oc-notes' }).click();
    await custom.getByLabel('Command', { exact: true }).fill('npx -y other-server');
    await custom.getByLabel('Variables').fill('TOKEN=again'); // a changed command takes its secrets anew
    await custom.getByRole('button', { name: 'Save' }).click();
    await mine.getByText('npx -y other-server').waitFor({ timeout: 8000 });
    await custom.getByRole('button', { name: 'Check connections' }).click();
    await mine.getByText('Sign-in needed').waitFor({ timeout: 8000 });
    await mine.getByRole('button', { name: 'Sign in' }).click();
    await custom.getByRole('button', { name: 'Connect', exact: true }).waitFor();
    await custom.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await focused(), 'Sign in');
    await custom.getByRole('switch', { name: 'Use oc-notes' }).click();
    await tab.waitForFunction(() => document.querySelector('[aria-label="Use oc-notes"]')?.getAttribute('aria-checked') === 'false', null, { timeout: 8000 });
    await custom.getByRole('button', { name: 'Remove oc-notes' }).click();
    await tab.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
    await mine.waitFor({ state: 'detached', timeout: 8000 });
    await tab.close();
  });
  await check('MCP servers, restart, changes', async () => {
    await menu('MCP servers');
    await dialog(page).getByRole('switch', { name: 'Use notes' }).click();
    await dialog(page).locator('.mcp-server', { hasText: 'disabled' }).waitFor({ timeout: 8000 });
    await dialog(page).getByRole('button', { name: 'Restart agent' }).click();
    await pane(page).locator('.msg-note', { hasText: 'Agent restarted' }).waitFor({ timeout: 8000 });
    await menu('Changes in this folder');
    await page.locator('.changes', { hasText: /not a git repository|Uncommitted/ }).waitFor({ timeout: 8000 });
    await page.keyboard.press('Escape');
    await page.locator('.changes').waitFor({ state: 'detached' });
  });
  await check('restore files, edit and resend, fork, side chat', async () => {
    // the chat is long by now: let the scroll to the button finish before clicking where it is
    await mine('edit the note again').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1000);
    await mine('edit the note again').getByRole('button', { name: /Restore files/ }).click({ force: true });
    await dialog(page).getByText('note.md').waitFor({ timeout: 8000 });
    await dialog(page).getByRole('button', { name: 'Restore files' }).click();
    await dialog(page).waitFor({ state: 'detached' });
    const original = page.url();
    await mine('think about it').getByRole('button', { name: /Edit and resend/ }).click({ force: true });
    await page.waitForURL((url) => url.href !== original);
    await page.waitForFunction(() => document.querySelector('.chat-pane textarea')?.value === 'think about it', null, { timeout: 8000 });
    await said(page, 'You said: first question');
    assert.equal(await mine('edit the note again').count(), 0);
    await menu('Side chat');
    const sheet = page.locator('.side-chat');
    await sheet.getByRole('textbox', { name: 'Message' }).fill('quick aside');
    await sheet.getByLabel('Send', { exact: true }).click();
    await sheet.locator('.msg-agent', { hasText: 'You said: quick aside' }).waitFor({ timeout: 8000 });
    await page.screenshot({ path: `${SHOTS}/controls-side.png` });
    assert.equal(await side(page).locator('.chat-row', { hasText: 'side chat' }).count(), 0);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    assert.equal(await mine('quick aside').count(), 0);
    await page.screenshot({ path: `${SHOTS}/controls.png` });
  });
  await check('a waiting chat can be allowed from the list without opening it', async () => {
    await start('a chat for the list');
    await send(page, 'run it from the list');
    const card = side(page).locator('.waiting-card', { hasText: 'wants to run a command' });
    await card.getByText('npm test').waitFor({ timeout: 8000 });
    await page.goto(`${BASE}/?new=1`); // away from that chat
    await card.getByRole('button', { name: 'Allow', exact: true }).click();
    await card.waitFor({ state: 'detached', timeout: 8000 });
    await side(page).locator('.chat-row', { hasText: 'a chat for the list' }).locator('.session-open').click();
    await said(page, 'All done.');
  });
  await check('unsent text stays when you go to another page and come back', async () => {
    await draftStays(page, async () => {
      await unfold(page);
      await project(page, 'Notes').locator('.project-name').click();
      await page.locator('.file-card', { hasText: 'note.md' }).waitFor({ timeout: 8000 });
      await page.goBack();
    });
  });
  await check('another agent takes the chat over: a new chat with what was said, and your unsent text', async () => {
    await start('remember the blue door');
    await box().fill('not sent yet');
    const was = page.url();
    await pane(page).getByRole('button', { name: 'Agent: Claude' }).click();
    await page.getByRole('menuitemradio', { name: 'Codex' }).click();
    await page.waitForURL((url) => url.href !== was);
    await pane(page).getByRole('button', { name: 'Agent: Codex' }).waitFor({ timeout: 8000 });
    await mine('Continue this conversation as Codex').filter({ hasText: 'remember the blue door' }).waitFor({ timeout: 8000 });
    assert.equal(await box().inputValue(), 'not sent yet');
    await send(page, 'and on we go');
    await said(page, 'You said: and on we go');
  });
  await check('deleting a project keeps its sessions', async () => {
    await unfold(page);
    await project(page, 'a b').getByRole('button', { name: 'Options for a b' }).click();
    await page.getByRole('menuitem', { name: 'Edit project…' }).click();
    await dialog(page).getByRole('button', { name: 'Delete project' }).click();
    await dialog(page).getByRole('button', { name: /Its sessions stay open/ }).click();
    await project(page, 'a b').waitFor({ state: 'detached' });
  });
  const phone = await open({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  await login(phone);
  await check('phone: open a session from its project, nothing spills sideways', async () => {
    // a phone starts on the Projects tab; the project's screen lists its chats
    const tab = phone.locator('.phone-pager section[aria-label=Chats]');
    await tab.locator('.project-row').first().waitFor({ timeout: 8000 });
    const notes = tab.locator('.project-row', { hasText: 'Notes' });
    if (!await notes.count()) await tab.getByRole('button', { name: /^(All|Other) projects/ }).click();
    await phone.screenshot({ path: `${SHOTS}/projects-phone.png` });
    await notes.first().click();
    await phone.locator('.phone-stack .chat-row', { hasText: 'please run the tests' }).locator('.session-open').first().click();
    await said(phone, 'You chose Blue.');
    await phone.screenshot({ path: `${SHOTS}/controls-phone.png` });
    const middle = async (locator) => { const b = await locator.boundingBox(); return b.y + b.height / 2; };
    assert.ok(await middle(pane(phone).getByLabel('Send', { exact: true })) - await middle(pane(phone).getByLabel('Attach files')) < 56, 'composer controls take two rows at most');
    await send(phone, 'run once more');
    await pane(phone).getByRole('button', { name: 'Deny' }).waitFor({ timeout: 8000 });
    await phone.screenshot({ path: `${SHOTS}/chat-phone.png` });
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const box = await pane(phone).getByRole('button', { name: 'Stop', exact: true }).boundingBox();
    assert.ok(box.y + box.height <= 780 && box.x + box.width <= 390, 'composer is on screen');
    assert.ok((await pane(phone).locator('header').first().boundingBox()).height <= 56, 'the header stays on one line');
    await pane(phone).getByRole('button', { name: 'Deny' }).click();
    await said(phone, 'did not run it');
  });
  await check('phone: unsent text stays when you go back and open the chat again', async () => {
    await draftStays(phone, async () => {
      await phone.locator('.phone-stack').getByRole('button', { name: 'Back', exact: true }).first().tap();
      await phone.locator('.phone-stack .chat-row', { hasText: 'please run the tests' }).locator('.session-open').first().click();
    });
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  console.log('all chat checks passed');
} finally {
  await browser.close();
}
