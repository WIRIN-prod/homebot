// The phone layout at 390x844 against the staging stack (test/stage.sh up): five tabs, swipes, pushed screens and Back.
// Failures are collected, so one run shows all of them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;
const DOCS = `${STAGE}/docs`;
const PHONE = { ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' };
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];

const ctx = await browser.newContext(PHONE);
const page = await ctx.newPage();
page.setDefaultTimeout(5000);
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(BASE);
assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
const post = (path, body, method = 'POST') => page.evaluate(([p, b, m]) => fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json().catch(() => ({}))), [path, body, method]);
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 4).join(' | ')); }
};
// a fresh phone, as when a notification or a shared link opens the app cold
const cold = async (options = {}) => {
  const c = await browser.newContext({ ...PHONE, ...options, storageState: await ctx.storageState() });
  const p = await c.newPage(); p.setDefaultTimeout(5000); p.on('pageerror', (e) => errors.push(e.message));
  return [c, p];
};
// a group's heading ends with how many it holds
const headings = async (tab) => (await tab.locator('h2').allTextContents()).map((h) => h.replace(/\d+$/, ''));
// a real finger: a horizontal touch drag across the element (synthesizeScrollGesture's touch source does not scroll here)
const swipe = async (p, selector, dx) => {
  const box = await p.locator(selector).first().boundingBox();
  const cdp = await p.context().newCDPSession(p);
  // starts inside the element, however narrow it is
  const x = Math.round(Math.min(Math.max(box.x + box.width / 2 - dx / 2, box.x + 20), box.x + box.width - 20)), y = Math.round(box.y + Math.min(box.height / 2, 300));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 10, y }] }); await p.waitForTimeout(16); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await p.waitForTimeout(800);
};

// a favourite, five idle projects with a chat each (opened in this order), one with no chats, one with a finished chat, one hidden
const IDLE = ['alpha', 'bravo', 'charlie', 'delta', 'echo'];
const cap = (id) => id[0].toUpperCase() + id.slice(1);
await post('/agents/api/projects', { projects: [{ id: 'pocket', label: 'Pocket', cwd: DOCS, fav: true }, ...[...IDLE, 'zulu', 'busy'].map((id) => ({ id, label: cap(id), cwd: DOCS })), { id: 'ghost', label: 'Ghost', cwd: DOCS, hidden: true }] });
const chatIn = async (project, name) => { const { session: s } = await post('/agents/api/sessions', { provider: 'claude', cwd: DOCS, project }); await post(`/agents/api/sessions/${s.id}`, { name }); return s; };
const session = await chatIn('pocket', 'pocket chat');
for (const id of IDLE) { await chatIn(id, `${id} chat`); await new Promise((r) => setTimeout(r, 20)); }
const busy = await chatIn('busy', 'busy chat');
await post(`/agents/api/sessions/${busy.id}/send`, { text: 'many' }); // the stand-in answers at once: done, not yet opened
await post('/tmux/api/sessions/phterm', null, 'DELETE');
await post('/tmux/api/sessions', { name: 'phterm', cwd: DOCS, project: 'pocket' });

const bar = (p) => p.getByRole('navigation', { name: 'Tabs' });

await check('phone shows five tabs and starts on Projects', async () => {
  await page.goto(BASE); await page.waitForTimeout(700);
  const names = await bar(page).getByRole('button').evaluateAll((els) => els.map((e) => e.textContent.trim()));
  assert.deepEqual(names, ['Home', 'Chats', 'Board', 'Apps', 'More']);
  assert.equal(await bar(page).getByRole('button', { name: 'Chats', exact: true }).getAttribute('aria-current'), 'page');
  assert.equal(await page.locator('.status-bar').count(), 0, 'no status bar');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, 'no sideways page scroll');
  await page.screenshot({ path: `${SHOTS}/phone-projects.png` });
});

await check('swiping right from Projects moves to Overview and the URL says tab=overview with no new history entry', async () => {
  await page.goto(BASE); await page.waitForTimeout(700);
  const before = await page.evaluate(() => history.length);
  await swipe(page, '.phone-pager', 300);
  await page.waitForURL(/tab=overview/);
  assert.equal(await page.evaluate(() => history.length), before, 'replaced, not pushed');
  assert.equal(await bar(page).getByRole('button', { name: 'Home', exact: true }).getAttribute('aria-current'), 'page');
  // a tap on a tab goes there too, and a reload stays on it
  await bar(page).getByRole('button', { name: 'Apps', exact: true }).tap();
  await page.waitForURL(/tab=apps/);
  await page.reload(); await page.waitForTimeout(900);
  assert.equal(await bar(page).getByRole('button', { name: 'Apps', exact: true }).getAttribute('aria-current'), 'page');
  assert.ok(await page.evaluate(() => { const el = document.querySelector('.phone-pager'); return Math.abs(el.scrollLeft - 3 * el.clientWidth) < 2; }), 'the pager shows Apps');
  assert.equal(await page.evaluate(() => history.length), before);
});

await check('a deep link opens a pushed screen and Back returns to the tab', async () => {
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?s=${session.id}`);
    await p.locator('.phone-stack .chat-pane').waitFor();
    assert.equal(await bar(p).isVisible(), false, 'the pushed screen covers the tab bar');
    await p.screenshot({ path: `${SHOTS}/phone-chat.png` });
    await p.goBack();
    await p.locator('.phone-stack .chat-pane').waitFor({ state: 'detached' });
    assert.doesNotMatch(p.url(), /s=/);
    assert.equal(await bar(p).getByRole('button', { name: 'Chats', exact: true }).getAttribute('aria-current'), 'page');
    // the header's back arrow pops a screen pushed from the tab
    await p.locator('.phone-pager .project-row[data-project=pocket]').tap();
    await p.locator('.phone-stack .project-screen .chat-row', { hasText: 'pocket chat' }).locator('.session-open').first().tap();
    await p.locator('.phone-stack .chat-pane').waitFor();
    await p.locator('.phone-stack').getByRole('button', { name: 'Back', exact: true }).first().tap();
    await p.locator('.phone-stack .chat-pane').waitFor({ state: 'detached' });
    await p.locator('.phone-stack .project-screen').getByRole('button', { name: 'Back', exact: true }).tap();
    await p.locator('.phone-stack .project-screen').waitFor({ state: 'detached' });
    await bar(p).waitFor();
  } finally { await c.close(); }
});

await check('a sideways swipe in a terminal does not change tab', async () => {
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?term=phterm`);
    await p.locator('.phone-stack .xterm').waitFor();
    await p.waitForTimeout(800);
    await swipe(p, '.xterm', -300);
    await swipe(p, '.term-keys', -300);
    assert.doesNotMatch(p.url(), /tab=/);
    assert.ok(await p.locator('.phone-stack .xterm').isVisible(), 'the terminal is still open');
  } finally { await c.close(); }
});

await check('reduced motion makes push instant', async () => {
  const [c, p] = await cold({ reducedMotion: 'reduce' });
  try {
    await p.goto(BASE); await p.waitForTimeout(700);
    await p.locator('.phone-pager .project-row[data-project=pocket]').tap();
    const ms = await p.locator('.phone-stack .push-in').evaluate((e) => parseFloat(getComputedStyle(e).animationDuration) * 1000);
    assert.ok(ms <= 0.01, `duration ${ms}ms`);
  } finally { await c.close(); }
});

await check('Projects groups favourite and active projects on top, 3 recent, the rest folded', async () => {
  await page.goto(BASE);
  const tab = page.locator('.phone-pager section[aria-label=Chats]');
  const rows = (name) => tab.getByRole('list', { name, exact: true }).locator('.project-row').evaluateAll((els) => els.map((e) => e.dataset.project));
  await tab.locator('.project-row[data-project=busy]').waitFor();
  assert.deepEqual(await rows('Active'), ['pocket', 'busy'], 'the favourite, then the project with a finished chat not yet opened');
  assert.deepEqual(await rows('Recent'), ['echo', 'delta', 'charlie']);
  const all = tab.getByRole('button', { name: /^Other projects \(\d+\)$/ });
  assert.equal(await all.getAttribute('aria-expanded'), 'false');
  assert.equal(await tab.locator('.project-row[data-project=alpha]').count(), 0, 'the rest is folded');
  await all.tap();
  assert.deepEqual(await rows('Other projects'), ['alpha', 'bravo', 'zulu']);
  assert.deepEqual(await rows('Hidden'), ['ghost']);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, 'no sideways page scroll');
  // opening the finished chat on this phone counts as seen: Busy leaves the top
  await tab.locator('.project-row[data-project=busy]').tap();
  await page.locator('.phone-stack .project-screen .chat-row', { hasText: 'busy chat' }).locator('.session-open').tap();
  await page.locator('.phone-stack .chat-pane').waitFor();
  await page.goBack(); await page.locator('.phone-stack .project-screen').waitFor();
  await page.goBack(); await page.locator('.phone-stack .project-screen').waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  assert.deepEqual(await rows('Active'), ['pocket']);
});

await check("tapping a project opens its chats with a new-chat box; Files shows the folder", async () => {
  await page.goto(BASE);
  await page.locator('.phone-pager .project-row[data-project=pocket]').tap();
  const screen = page.locator('.phone-stack .project-screen');
  await screen.waitFor();
  assert.match(page.url(), /project=pocket/);
  assert.equal(await screen.locator('header h1').textContent(), 'Pocket');
  assert.deepEqual(await screen.getByRole('group', { name: 'View' }).getByRole('button').allTextContents(), ['Chats', 'Files']);
  await screen.locator('.chat-row', { hasText: 'pocket chat' }).waitFor();
  await screen.locator('.session-row', { hasText: 'phterm' }).waitFor(); // its terminal is a row too
  await screen.getByRole('button', { name: 'Options for Pocket' }).waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/phone-project.png` });
  const view = screen.getByRole('group', { name: 'View' });
  await view.getByRole('button', { name: 'Files' }).tap();
  await screen.getByText('README.md').first().waitFor();
  assert.equal(await view.getByRole('button', { name: 'Files' }).getAttribute('aria-pressed'), 'true');
  await page.screenshot({ path: `${SHOTS}/phone-project-files.png` });
  await view.getByRole('button', { name: 'Chats' }).tap();
  await screen.getByRole('textbox', { name: 'New chat in Pocket' }).fill('hello from the box');
  await screen.getByRole('button', { name: 'Send', exact: true }).tap();
  await page.locator('.phone-stack .chat-pane').waitFor();
  await page.waitForURL(/s=/);
  assert.match(page.url(), /project=pocket/, 'pushed over the project');
  await page.goBack();
  await screen.locator('.chat-row', { hasText: 'hello from the box' }).first().waitFor(); // listed in the project
});

const openSessions = async () => (await post('/agents/api/workspace', undefined, 'GET')).sessions;

await check('the project box chooses agent, model, effort and permissions before the first message', async () => {
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?project=pocket`);
    const screen = p.locator('.phone-stack .project-screen');
    const box = screen.getByRole('textbox', { name: 'New chat in Pocket' });
    await box.fill('chosen settings');
    const agent = screen.getByRole('button', { name: /^Agent:/ });
    await agent.tap();
    assert.deepEqual((await p.getByRole('menu').locator('[role^=menuitem]').allTextContents()).map((t) => t.trim()), ['Claude', 'Codex', 'OpenCode', 'Terminal']);
    await p.getByRole('menuitemradio', { name: 'Codex' }).tap();
    await p.getByRole('menu').waitFor({ state: 'detached' });
    assert.equal(await agent.getAttribute('aria-label'), 'Agent: Codex');
    assert.equal(await box.inputValue(), 'chosen settings', 'typed text survives changing the agent');
    await screen.getByRole('button', { name: 'Model and effort' }).tap();
    const picker = p.locator('.model-picker');
    await picker.getByRole('option', { name: 'Fake Large' }).tap(); // it has effort levels, so the sheet stays for them
    await picker.getByRole('button', { name: 'high' }).tap();
    await picker.getByRole('button', { name: 'Done' }).tap();
    await picker.waitFor({ state: 'detached' });
    await screen.getByRole('combobox', { name: 'Permissions' }).tap();
    await p.getByRole('option', { name: 'Allow edits' }).tap();
    await p.getByRole('listbox').waitFor({ state: 'detached' });
    await p.setViewportSize({ width: 360, height: 780 });
    for (const control of [agent, screen.getByRole('combobox', { name: 'Permissions' }), screen.getByRole('button', { name: 'Model and effort' }), screen.getByRole('button', { name: 'Send', exact: true })]) {
      const at = await control.boundingBox();
      assert.ok(at.x >= 0 && at.x + at.width <= 360, `off screen at ${at.x}+${at.width}`);
      assert.ok(at.height >= 44, `a ${at.height}px target: ${await control.getAttribute('aria-label')}`);
    }
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth) <= 360, 'no sideways page scroll');
    await p.screenshot({ path: `${SHOTS}/phone-project-settings.png` });
    await screen.getByRole('button', { name: 'Send', exact: true }).tap();
    await p.waitForURL(/s=/);
    const id = new URL(p.url()).searchParams.get('s');
    const { provider, mode, effort, project } = (await openSessions()).find((s) => s.id === id);
    assert.deepEqual({ provider, mode, effort, project }, { provider: 'codex', mode: 'edits', effort: 'high', project: 'pocket' });
  } finally { await c.close(); }
});

await check("Terminal in the agent list opens one in the project's folder, without a dialog", async () => {
  const [c, p] = await cold();
  const terminals = async () => (await post('/tmux/api/sessions', undefined, 'GET')).filter((s) => s.project === 'bravo');
  try {
    await p.goto(`${BASE}/?project=bravo`);
    const agent = p.locator('.phone-stack .project-screen').getByRole('button', { name: /^Agent:/ });
    const before = await agent.getAttribute('aria-label');
    await agent.tap();
    await p.getByRole('menuitem', { name: 'Terminal' }).dblclick();
    await p.waitForURL(/term=/);
    await p.locator('.phone-stack .xterm').waitFor();
    const made = await terminals();
    assert.equal(made.length, 1, 'two quick taps start one');
    assert.equal(made[0].windows[0].cwd, DOCS);
    await p.goBack();
    await p.locator('.phone-stack .xterm').waitFor({ state: 'detached' });
    assert.equal(await agent.getAttribute('aria-label'), before, 'Terminal does not become the last used agent');
  } finally {
    for (const s of await terminals()) await post(`/tmux/api/sessions/${s.name}`, null, 'DELETE');
    await c.close();
  }
});

const AHEAD = `${STAGE}/docs/AHEAD`;
fs.rmSync(AHEAD, { recursive: true, force: true });
fs.mkdirSync(AHEAD, { recursive: true });
for (const args of [['init', '-q', '-b', 'main'], ['commit', '-qm', 'First', '--allow-empty'], ['switch', '-qc', 'feature'], ['commit', '-qm', 'Second', '--allow-empty'],
  ['remote', 'add', 'origin', 'https://github.com/example/board-repo.git']]) execFileSync('git', ['-C', AHEAD, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { stdio: 'pipe' });
fs.writeFileSync(`${AHEAD}/new.txt`, 'x');

await check("a git project's page says where it stands and lists open pull requests; a folder without git shows nothing", async () => {
  const before = (await post('/agents/api/workspace', undefined, 'GET')).projects;
  await post('/agents/api/projects', { projects: [...before, { id: 'ahead', label: 'Ahead', cwd: AHEAD }] });
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?project=ahead`);
    const bar = p.locator('.phone-stack .project-screen .git-bar');
    await bar.getByRole('button', { name: /^feature, branch/ }).waitFor();
    for (const text of ['main branch: main', '1 ahead, 0 behind main', '1 uncommitted']) await bar.getByText(text).waitFor();
    const link = bar.getByRole('list', { name: 'Open pull requests' }).getByRole('link', { name: /A coloured banner/ });
    await link.waitFor();
    assert.match(await link.getAttribute('href'), /github\.com\/example\/board-repo\/pull\/\d+$/);
    assert.match(await link.textContent(), /Draft/);
    assert.ok((await link.boundingBox()).height >= 44, 'a touch target');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth) <= 390, 'no sideways page scroll');
    await p.screenshot({ path: `${SHOTS}/phone-project-git.png` });
    await p.goto(`${BASE}/?project=pocket`);
    await p.locator('.phone-stack .project-screen .chat-row').first().waitFor();
    await p.waitForTimeout(500);
    assert.equal(await p.locator('.phone-stack .project-screen .git-bar').count(), 0);
  } finally { await c.close(); await post('/agents/api/projects', { projects: before }); }
});

await check('a gone project says so', async () => {
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?project=nope`);
    await p.locator('.phone-stack').getByText('That project is gone.').waitFor();
    await p.locator('.phone-stack').getByRole('button', { name: 'Back', exact: true }).first().tap();
    await p.locator('.phone-stack').waitFor({ state: 'detached' });
    assert.equal(await bar(p).getByRole('button', { name: 'Chats', exact: true }).getAttribute('aria-current'), 'page');
  } finally { await c.close(); }
});

await check('a row tapped right after a swipe keeps that tab under the screen, so Back returns to it', async () => {
  // a chat waiting for an answer: the Overview tab always lists those
  const asker = await chatIn('', 'asker chat');
  await post(`/agents/api/sessions/${asker.id}/send`, { text: 'run' });
  const [c, p] = await cold();
  try {
    await p.goto(BASE);
    await p.locator('.phone-pager section[aria-label=Home] .session-open', { hasText: 'asker chat' }).first().waitFor({ state: 'attached', timeout: 10000 });
    // the swipe lands and the row is tapped in the same moment, before the pager's settle (120ms) writes tab=
    await p.evaluate(() => {
      const el = document.querySelector('.phone-pager');
      el.scrollTo({ left: 0, behavior: 'instant' });
      [...el.querySelectorAll('section[aria-label=Home] .session-open')].find((b) => b.textContent.includes('asker chat')).click();
    });
    await p.locator('.phone-stack .chat-pane').waitFor();
    await p.goBack();
    await p.locator('.phone-stack .chat-pane').waitFor({ state: 'detached' });
    assert.match(p.url(), /tab=overview/);
    assert.equal(await bar(p).getByRole('button', { name: 'Home', exact: true }).getAttribute('aria-current'), 'page');
  } finally { await c.close(); }
});

await check('a chat shows the red 5-hour bar at the share left, with its label', async () => {
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?s=${session.id}`);
    const fiveBar = p.locator('.phone-stack .five-hour-bar');
    await fiveBar.waitFor();
    const got = await p.evaluate(() => fetch('/agents/api/usage?provider=claude').then((r) => r.json()));
    const left = 100 - got.windows.find((w) => w.label === '5 hours').used;
    const ratio = await fiveBar.evaluate((el) => el.querySelector('.five-hour-fill').getBoundingClientRect().width / el.querySelector('.five-hour-track').getBoundingClientRect().width);
    assert.ok(Math.abs(ratio - left / 100) <= 0.02, `fill ${ratio} for ${left}% left`);
    assert.match((await fiveBar.locator('.five-hour-label').textContent()).trim(), new RegExp(`^Claude: ${left}% left these 5 hours, resets `));
    // directly under the chat's header
    const [head, top] = await Promise.all([p.locator('.phone-stack .chat-pane header').first().boundingBox(), fiveBar.boundingBox()]);
    assert.ok(Math.abs(top.y - (head.y + head.height)) <= 1, 'under the header');
    await p.screenshot({ path: `${SHOTS}/phone-chat-bar.png` });
  } finally { await c.close(); }
});

await check('⋯ → Usage opens the meters', async () => {
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?s=${session.id}`);
    await p.locator('.phone-stack .chat-pane').waitFor();
    await p.locator('.phone-stack').getByRole('button', { name: 'Chat options' }).tap();
    await p.getByRole('menuitem', { name: 'Usage' }).tap();
    const sheet = p.getByRole('dialog', { name: 'Usage' });
    await sheet.locator('.usage-window', { hasText: '5 hours' }).waitFor();
    await sheet.locator('.usage-window', { hasText: 'Week' }).waitFor();
    assert.match(await sheet.textContent(), /resets in/);
    await sheet.getByRole('button', { name: 'Token history' }).waitFor();
    await p.waitForTimeout(400); // the menu has faded and the sheet has slid up
    await p.screenshot({ path: `${SHOTS}/phone-usage-sheet.png` });
  } finally { await c.close(); }
});

await check('no bar when usage is unknown', async () => {
  const [c, p] = await cold();
  try {
    await c.route('**/usage*', (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"Not found."}' }));
    await p.goto(`${BASE}/?s=${session.id}`);
    await p.locator('.phone-stack .chat-pane').waitFor();
    await p.waitForTimeout(1500);
    assert.equal(await p.locator('.five-hour-bar').count(), 0);
    assert.doesNotMatch(await p.locator('.phone-stack').textContent(), /NaN/);
  } finally { await c.close(); }
});

await check('Overview shows usage, a waiting request with Allow, and a finished chat under Finished', async () => {
  const asker = await chatIn('pocket', 'overview asker');
  await post(`/agents/api/sessions/${asker.id}/send`, { text: 'run' });
  const finished = await chatIn('pocket', 'overview finished');
  await post(`/agents/api/sessions/${finished.id}/send`, { text: 'many' });
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?tab=overview`);
    const tab = p.locator('.phone-pager section[aria-label=Home]');
    const row = tab.locator('.waiting-card', { hasText: 'overview asker' });
    await row.getByRole('button', { name: 'Allow', exact: true }).waitFor({ timeout: 10000 });
    await tab.locator('.chat-row', { hasText: 'overview finished' }).waitFor();
    await tab.locator('.usage-window', { hasText: '5 hours' }).waitFor();
    assert.deepEqual(await headings(tab), ['Needs you', 'Finished', 'Idle', 'Scheduled', 'Usage']);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth) <= 390, 'no sideways page scroll');
    await p.waitForTimeout(300);
    // a finger finds 44px on every control, and the card's menu does not lie over its Allow
    assert.deepEqual(await tab.evaluate((t) => [...t.querySelectorAll('.session-row button:not(.session-open)')].filter((b) => {
      b.scrollIntoView({ block: 'center' });
      const r = b.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      return ![-21, 0, 21].every((d) => b.contains(document.elementFromPoint(x, y + d)));
    }).map((b) => b.getAttribute('aria-label') || b.textContent)), []);
    await tab.evaluate((t) => t.querySelectorAll('*').forEach((e) => { e.scrollTop = 0; }));
    await p.screenshot({ path: `${SHOTS}/phone-overview.png` });
    // a sideways drag that starts in the request text stays on this tab, either way
    await swipe(p, '.phone-pager section[aria-label=Home] .ask-detail', -300);
    await swipe(p, '.phone-pager section[aria-label=Home] .ask-detail', 300);
    assert.match(p.url(), /tab=overview/);
    assert.ok(await p.evaluate(() => { const el = document.querySelector('.phone-pager'); return Math.abs(el.scrollLeft) < 2; }), 'the pager still shows Overview');
    // not held for good, and a tab a little too wide (large font) still swipes: a plain spot moves on to Projects
    await p.evaluate(() => { const d = document.createElement('div'); d.className = 'too-wide'; d.style.cssText = 'width:420px;height:1px'; document.querySelector('.phone-pager section[aria-label=Home] h2').after(d); });
    await swipe(p, '.phone-pager section[aria-label=Home] h2', -300);
    await p.waitForFunction(() => !/tab=/.test(location.search), null, { timeout: 5000 });
    await p.evaluate(() => document.querySelector('.too-wide').remove());
    await p.getByRole('button', { name: 'Home', exact: true }).tap();
    await p.waitForFunction(() => /tab=overview/.test(location.search), null, { timeout: 5000 });
    // tapping the usage opens the sheet
    await tab.getByRole('button', { name: 'Usage', exact: true }).tap();
    await p.getByRole('dialog', { name: 'Usage' }).locator('.usage-window', { hasText: 'Week' }).waitFor();
    await p.keyboard.press('Escape');
    await p.getByRole('dialog', { name: 'Usage' }).waitFor({ state: 'detached' });
    // Allow answers from the list; the finished chat opens when tapped
    await row.getByRole('button', { name: 'Allow', exact: true }).tap();
    await row.waitFor({ state: 'detached', timeout: 10000 }); // answered: it leaves Needs you
    await tab.locator('.chat-row', { hasText: 'overview finished' }).locator('.session-open').tap();
    await p.locator('.phone-stack .chat-pane').waitFor();
    assert.match(p.url(), new RegExp(`s=${finished.id}`));
  } finally { await c.close(); }
});

await check('Overview lists working chats and terminals too, needs you first, and a tap opens each kind', async () => {
  const worker = await chatIn('pocket', 'overview worker');
  await post(`/agents/api/sessions/${worker.id}/send`, { text: 'wait' }); // the stand-in keeps working
  const asker = await chatIn('pocket', 'overview second asker');
  await post(`/agents/api/sessions/${asker.id}/send`, { text: 'run' });
  const [c, p] = await cold();
  try {
    // a ticket's chats and a waiting ticket, added to what the service says: running a real one is board-e2e's job
    await c.route('**/agents/api/workspace', async (route) => {
      const res = await route.fetch(), w = await res.json();
      const step = (id, name, state) => ({ id, name, state, ticket: 't_x', provider: 'claude', cwd: DOCS, line: '' });
      await route.fulfill({ response: res, json: { ...w, steps: [step('s_live', '#7 Banner · Build', 'working'), step('s_old', '#7 Banner · Plan', 'done')], tickets: [{ id: 't_y', name: '#8 Questions', line: 'Which colour?', state: 'needs' }] } });
    });
    await p.goto(`${BASE}/?tab=overview`);
    const tab = p.locator('.phone-pager section[aria-label=Home]');
    const group = (name) => tab.locator('section', { has: p.locator('h2', { hasText: name }) });
    await group('Running').locator('.chat-row', { hasText: 'overview worker' }).waitFor({ timeout: 10000 });
    assert.match(await group('Running').locator('.chat-row', { hasText: 'overview worker' }).textContent(), /Claude working:/);
    await group('Needs you').locator('.waiting-card', { hasText: 'overview second asker' }).waitFor();
    await group('Idle').locator('.session-row', { hasText: 'phterm' }).waitFor();
    assert.deepEqual((await headings(tab)).filter((h) => h !== 'Usage'), ['Needs you', 'Finished', 'Running', 'Idle', 'Scheduled']);
    assert.equal(await tab.getByText('#7 Banner · Plan').count(), 0, 'a finished step stays out');
    assert.equal(await tab.getByRole('button', { name: 'Actions for #7 Banner · Build' }).count(), 0, "a ticket's chat is not closed from here");
    for (const [row, url] of [['overview worker', `s=${worker.id}`], ['#7 Banner · Build', 's=s_live'], ['phterm', 'term=phterm'], ['#8 Questions', 'ticket=t_y']]) {
      await tab.locator('.session-row', { hasText: row }).locator('.session-open').tap();
      await p.waitForFunction((u) => location.search.includes(u), url, { timeout: 5000 });
      await p.goBack();
      await p.waitForFunction((u) => !location.search.includes(u), url, { timeout: 5000 });
    }
  } finally { await c.close(); }
});

await check('every Settings row opens its screen and Back returns', async () => {
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?tab=settings`);
    const tab = p.locator('.phone-pager section[aria-label=More]');
    await tab.locator('.settings-row').first().waitFor();
    const rows = [['Connectors', 'connectors', (s) => s.getByRole('button', { name: 'Add server' })],
      ['OpenCode providers', 'providers', (s) => s.locator('.providers')],
      ['OpenCode settings', 'opencode', (s) => s.locator('.opencode-settings, .opencode-setup').or(s.getByRole('button', { name: 'Forms' }))],
      ['Shared with agents', 'shared', (s) => s.locator('.shared-defaults')],
      ['Account', 'security', (s) => s.getByRole('button', { name: 'Change password' })],
      ['Notifications', 'notifications', (s) => s.getByRole('switch', { name: 'Notifications' })],
      ['Appearance', 'appearance', (s) => s.getByRole('button', { name: 'Light', exact: true }).or(s.getByRole('radio', { name: 'Light', exact: true }))],
      ['People', 'people', (s) => s.getByRole('button', { name: 'Invite' })],
      ['Secrets', 'secrets', (s) => s.getByRole('button', { name: 'Save secret' })],
      ['Audit log', 'audit', (s) => s.locator('.audit')],
      ['Data', 'data', (s) => s.getByRole('button', { name: /Export/ })],
      ['Status', 'status', (s) => s.locator('.status-check')],
      ['Usage and costs', 'costs', (s) => s.locator('.costs').getByRole('tab', { name: 'Budgets' })],
      ['About', 'about', (s) => s.getByText('Homebot', { exact: true })]];
    assert.deepEqual(await tab.locator('.settings-row').evaluateAll((els) => els.map((e) => e.textContent.trim())), rows.map(([label]) => label));
    await tab.getByRole('button', { name: 'Lock', exact: true }).waitFor(); // signs out: not pressed here
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth) <= 390, 'no sideways page scroll');
    await p.screenshot({ path: `${SHOTS}/phone-settings.png` });
    for (const [label, key, inside] of rows) {
      await tab.locator('.settings-row', { hasText: label }).tap();
      await p.waitForFunction((k) => new URLSearchParams(location.search).get('set') === k, key, { timeout: 5000 });
      const screen = p.locator('.phone-stack .phone-screen').last();
      assert.equal((await screen.locator('header h1').innerText()).trim(), label);
      await inside(screen).first().waitFor({ timeout: 8000 });
      assert.equal(await bar(p).isVisible(), false, `${label} covers the tab bar`);
      await p.goBack();
      await p.waitForFunction(() => !/set=/.test(location.search), null, { timeout: 5000 });
      await p.locator('.phone-stack .phone-screen').waitFor({ state: 'detached' });
      assert.equal(await bar(p).getByRole('button', { name: 'More', exact: true }).getAttribute('aria-current'), 'page');
    }
    // Appearance switches the theme
    await tab.locator('.settings-row', { hasText: 'Appearance' }).tap();
    const pick = (name) => p.locator('.phone-stack').getByRole('button', { name, exact: true }).or(p.locator('.phone-stack').getByRole('radio', { name, exact: true })).first().tap();
    await p.locator('.phone-pager').and(p.locator('[inert]')).waitFor();
    await p.waitForTimeout(400); // the screen has slid in
    await pick('Light');
    await p.waitForFunction(() => !document.documentElement.classList.contains('dark'));
    await pick('Dark');
    await p.waitForFunction(() => document.documentElement.classList.contains('dark'));
  } finally { await c.close(); }
});

await check('Notifications: a switch per kind, kept after a reload; a kind that is off shows nothing', async () => {
  const [c, p] = await cold();
  const failRun = () => post('/agents/api/apps/weather/run', { parameters: { fail: true } });
  const toast = p.locator('.notice', { hasText: 'App failed: weather' });
  try {
    await p.goto(`${BASE}/?set=notifications`);
    const flip = (name) => p.locator('.phone-stack').getByRole('switch', { name, exact: true });
    const states = async () => Object.fromEntries(await p.locator('.phone-stack').getByRole('switch').evaluateAll((els) => els.map((e) => [e.getAttribute('aria-label'), e.getAttribute('aria-checked')])));
    await flip('Apps').waitFor({ timeout: 8000 });
    assert.deepEqual(await states(), { Notifications: 'true', Finished: 'true', 'Needs you': 'true', 'Usage restored': 'true', 'Ticket done': 'true', Apps: 'true' });
    await p.waitForFunction(() => localStorage.getItem('homebot-notice') !== null);
    await flip('Apps').tap();
    await p.reload();
    await flip('Apps').waitFor({ timeout: 8000 });
    await p.waitForFunction(() => document.querySelector('.phone-stack [role=switch][aria-label=Apps]').getAttribute('aria-checked') === 'false');
    assert.equal((await states()).Finished, 'true');
    await p.screenshot({ path: `${SHOTS}/phone-notifications.png` });
    const before = await p.evaluate(() => localStorage.getItem('homebot-notice'));
    await failRun();
    await p.waitForFunction((b) => localStorage.getItem('homebot-notice') !== b, before, { timeout: 15000 }); // it arrived
    await p.waitForTimeout(500);
    assert.equal(await toast.count(), 0);
    await flip('Apps').tap();
    await failRun();
    await toast.waitFor({ timeout: 15000 }); // only the new one
    assert.equal(await toast.count(), 1);
    await flip('Notifications').tap(); // the main switch: everything off, the choices stay
    assert.equal(await toast.count(), 0);
    assert.equal(await flip('Finished').getAttribute('aria-disabled'), 'true');
    assert.equal(await p.evaluate(() => localStorage.getItem('homebot-notify')), 'off');
  } finally { await c.close(); }
});

await check('Past chats, under Projects, lists them and opens one read-only', async () => {
  const old = await chatIn('pocket', 'history chat');
  await post(`/agents/api/sessions/${old.id}/send`, { text: 'many' });
  await new Promise((r) => setTimeout(r, 1500));
  const chat = (await post('/agents/api/workspace', undefined, 'GET')).sessions.find((s) => s.id === old.id)?.chat;
  await post(`/agents/api/sessions/${old.id}/close`, {});
  const title = (await post('/agents/api/chats', undefined, 'GET')).chats.find((x) => x.id === chat)?.title;
  assert.ok(title, 'the closed chat is a past chat');
  const [c, p] = await cold();
  try {
    await p.goto(BASE);
    const list = p.locator('.phone-pager section[aria-label=Chats]');
    await list.getByRole('button', { name: 'Past chats' }).tap();
    await list.getByRole('textbox', { name: 'Find a past chat' }).fill(title);
    const row = list.locator('.past-row', { hasText: title }).first();
    await row.waitFor({ timeout: 8000 });
    await row.tap();
    await p.waitForFunction((id) => new URLSearchParams(location.search).get('chat') === id, chat, { timeout: 5000 });
    const pane = p.locator('.phone-stack .chat-pane');
    await pane.getByRole('button', { name: 'Reopen as session' }).waitFor({ timeout: 8000 });
    assert.equal(await pane.locator('textarea').count(), 0, 'read-only: no message box');
    await p.goBack();
    await p.waitForFunction(() => !/chat=/.test(location.search), null, { timeout: 5000 });
    await row.waitFor();
    // the address alone: a past chat opened cold sits over Projects, and the old History address opens the section
    await p.evaluate(() => localStorage.removeItem('homebot-past'));
    await p.goto(`${BASE}/?chat=${chat}`);
    await pane.getByRole('button', { name: 'Reopen as session' }).waitFor({ timeout: 8000 });
    await p.goBack();
    await list.locator('.past-row', { hasText: title }).first().waitFor({ timeout: 8000 });
    assert.equal(await bar(p).getByRole('button', { name: 'Chats', exact: true }).getAttribute('aria-current'), 'page');
    await p.evaluate(() => localStorage.removeItem('homebot-past'));
    await p.goto(`${BASE}/?set=history`);
    await list.locator('.past-row', { hasText: title }).first().waitFor({ timeout: 8000 });
    assert.equal(await p.locator('.phone-stack .phone-screen').count(), 0);
  } finally { await c.close(); }
});

await check('Connectors: one row in Settings, the three parts as a switch, each with its address', async () => {
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?tab=settings`);
    await p.locator('.phone-pager section[aria-label=More] .settings-row', { hasText: 'Connectors' }).tap();
    for (const [label, key, box] of [['Skills', 'skills', 'Search skills'], ['Plugins', 'plugins', 'Search installed plugins'], ['MCP servers', 'connectors', 'Search MCP servers']]) {
      await p.locator('.phone-stack').getByRole('group', { name: 'Show' }).getByRole('button', { name: label }).tap();
      await p.waitForFunction((k) => new URLSearchParams(location.search).get('set') === k, key, { timeout: 5000 });
      await p.locator('.phone-stack').getByLabel(box).waitFor({ timeout: 8000 });
    }
    await p.reload();
    await p.locator('.phone-stack').getByRole('heading', { name: 'Connectors', exact: true }).waitFor();
    await p.goBack();
    await p.waitForFunction(() => !/set=/.test(location.search), null, { timeout: 5000 });
  } finally { await c.close(); }
});

await check('Apps tab opens an app as a pushed screen', async () => {
  const [c, p] = await cold();
  try {
    await p.goto(`${BASE}/?tab=apps`);
    const tab = p.locator('.phone-pager section[aria-label=Apps]');
    assert.equal((await tab.locator('header h1').innerText()).trim(), 'Apps');
    await tab.locator('.apps-dash').waitFor();
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth) <= 390, 'no sideways page scroll');
    await p.waitForTimeout(300);
    await p.screenshot({ path: `${SHOTS}/phone-apps.png` });
    await tab.locator('.apps-dash').tap();
    await p.waitForFunction(() => /app=_overview/.test(location.search), null, { timeout: 5000 });
    await p.locator('.phone-stack .phone-screen').waitFor();
    assert.equal(await bar(p).isVisible(), false, 'the app covers the tab bar');
    await p.goBack();
    await p.waitForFunction(() => !/app=/.test(location.search) && /tab=apps/.test(location.search), null, { timeout: 5000 });
    await p.locator('.phone-stack .phone-screen').waitFor({ state: 'detached' });
  } finally { await c.close(); }
});

await check('every Board screen works by link, reload and Back, and Back stays on the Board', async () => {
  const [c, p] = await cold();
  const search = (q) => p.waitForFunction((want) => location.search === want, q);
  const board = p.locator('.phone-pager section[aria-label=Board]').first();
  try {
    for (const [view, shown] of [['workflows', () => board.locator('.workflow-graph').first()], ['pipelines', () => board.locator('.pipelines')], ['settings', () => board.getByText('Story point scale')], ['new', () => board.getByLabel('Title')]]) {
      await p.goto(`${BASE}/?tab=board&view=${view}`);
      await shown().waitFor(); await p.reload(); await shown().waitFor();
      await p.goBack(); await search('?tab=board');
    }
    await p.goto(`${BASE}/?app=_tasks&view=settings`); // the desktop's link
    await search('?tab=board&view=settings');
    await board.getByRole('button', { name: 'Back to the board' }).tap(); await search('?tab=board');
    await board.getByRole('button', { name: 'Board menu' }).tap(); await p.getByRole('menuitem', { name: 'Workflows' }).tap(); await search('?tab=board&view=workflows');
    await p.goBack(); await search('?tab=board');
    await board.getByRole('button', { name: 'Board menu' }).tap(); await p.getByRole('menuitem', { name: 'Filter' }).tap();
    await board.getByRole('combobox', { name: 'Project' }).tap();
    await p.getByRole('option', { name: 'Pocket', exact: true }).tap();
    await search('?tab=board&bproject=pocket');
    await board.getByRole('button', { name: 'New ticket' }).first().tap();
    await board.getByLabel('Title').fill('From the phone');
    await board.getByRole('button', { name: 'Keep for later' }).tap();
    await board.getByRole('heading', { name: 'From the phone' }).waitFor();
    await p.goBack(); await search('?tab=board&bproject=pocket');
    await bar(p).getByRole('button', { name: 'Apps' }).tap(); await search('?tab=apps');
  } finally {
    await c.close();
    for (const t of (await post('/agents/api/tasks', undefined, 'GET')).tasks || []) if (t.title === 'From the phone') await post(`/agents/api/tasks/${t.id}/remove`, {});
  }
});

for (const s of (await post('/agents/api/workspace', undefined, 'GET')).sessions || []) await post(`/agents/api/sessions/${s.id}/close`, {});
await post('/tmux/api/sessions/phterm', null, 'DELETE');
await browser.close();
if (errors.length) failed.push(`page errors: ${errors.join('; ')}`);
if (failed.length) { console.log(`${failed.length} failed`); process.exit(1); }
console.log('all phone checks passed');
