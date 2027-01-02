// Browser checks against the staging stack (test/stage.sh up).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const DOCS = `${process.env.STAGE_DIR || '/tmp/homebot-stage'}/docs`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1400, height: 860 } });
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

const stage = (cmd, env = {}) => execFileSync('test/stage.sh', [cmd], { env: { ...process.env, ...env } });
const side = () => page.locator('[data-sidebar="sidebar"]');
const modal = () => page.locator('[data-slot=dialog-content], [data-slot=alert-dialog-content]');
const pick = (name) => page.getByRole('menuitem', { name }).click();
const act = async (name, what) => { await row(name).getByRole('button', { name: `Actions for ${name}` }).click(); await pick(what); };
const row = (name) => side().locator('.session-row', { hasText: name });
const check = async (name, fn) => { await fn(); console.log('ok -', name); };
const api = (path, method = 'GET', body) => page.evaluate(async ([path, method, body]) => {
  const r = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  return r.status;
}, [path, method, body]);
const opens = () => page.evaluate(() => new Promise((done) => {
  const ws = new WebSocket(`wss://${location.host}/tmux/ws?s=x`);
  ws.onopen = () => { ws.close(); done(true); }; ws.onerror = () => done(false);
}));
const screen = () => page.locator('.xterm-rows').innerText().then((t) => t.replace(/ /g, ' '));
const shows = (re) => page.waitForFunction(([src]) => new RegExp(src).test(document.querySelector('.xterm-rows')?.innerText.replace(/ /g, ' ') || ''), [re.source], { timeout: 8000 });
const run = async (cmd) => { await page.keyboard.type(cmd); await page.keyboard.press('Enter'); };

try {
  await page.goto(BASE);
  await check('signed out: no terminal API, no WebSocket', async () => {
    assert.equal(await api('/tmux/api/sessions'), 401);
    assert.equal(await opens(), false);
  });
  await check('sign in', async () => {
    assert.equal(await api('/api/auth/login', 'POST', { email: 'stage@example.test', password: 'stage-passphrase-0123' }), 200);
    await api('/tmux/api/sessions/e2e', 'DELETE'); // left over from an earlier run
    assert.equal(await api('/tmux/api/sessions', 'POST', { name: 'e2e', cwd: DOCS }), 200);
  });
  await check('type in the terminal', async () => {
    await page.goto(`${BASE}/?term=e2e`);
    await page.locator('.xterm').waitFor({ timeout: 8000 });
    await page.locator('.xterm').click();
    await page.waitForTimeout(800);
    await run('clear; echo hi-$((40+2))');
    await shows(/hi-42/);
  });
  await check('drag selects and copies', async () => {
    const row = page.locator('.xterm-rows > div', { hasText: /^hi-42/ }).first();
    const box = await row.boundingBox();
    const cell = await page.evaluate(() => { const s = document.querySelector('.xterm-screen'); return s.clientWidth; });
    assert.ok(cell > 0);
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 140, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /hi-42/);
  });
  await check('right click pastes when the program takes the mouse', async () => {
    await run("printf '\\033[?1000h'");
    await page.waitForTimeout(500);
    await page.evaluate(() => navigator.clipboard.writeText('echo pasted'));
    await page.locator('.xterm-screen').click({ button: 'right', position: { x: 200, y: 200 } });
    await shows(/echo pasted/);
    await page.keyboard.press('Control+c');
    await run("printf '\\033[?1000l'; clear");
  });
  await check('wheel scrolls history, typing returns', async () => {
    await run('seq 500');
    await shows(/\b500\b/);
    await page.locator('.xterm-screen').hover();
    for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -200); await page.waitForTimeout(40); }
    await page.locator('.term-history').waitFor({ timeout: 5000 });
    await page.waitForTimeout(700); // let the last wheel request land before typing
    assert.doesNotMatch(await screen(), /\b500\b/);
    await page.keyboard.type('x');
    await page.locator('.term-history').waitFor({ state: 'hidden', timeout: 5000 });
    await page.keyboard.press('Control+u');
  });
  await check('sidebar lists sessions beside files', async () => {
    await page.goto(`${BASE}/?path=`);
    await side().getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Files', exact: true }).click();
    await side().locator('.context-list').getByRole('button', { name: 'Files', exact: true }).waitFor();
    await side().getByRole('button', { name: 'Chats', exact: true }).click();
    await side().getByRole('button', { name: 'New project' }).first().waitFor();
    await row('e2e').locator('.session-open').click();
    await page.locator('.xterm').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('term'), 'e2e');
    await page.goBack();
    await page.locator('.file-grid').waitFor();
  });
  await check('new, rename and close a session', async () => {
    await api('/tmux/api/sessions/made', 'DELETE'); await api('/tmux/api/sessions/renamed', 'DELETE');
    await side().getByRole('button', { name: 'Chats', exact: true }).click(); // back from the files, their list is what shows
    await side().getByRole('button', { name: 'New session' }).click();
    await pick('Terminal');
    const dialog = modal();
    await dialog.getByLabel('Name').fill('made');
    await dialog.getByRole('button', { name: 'Start session' }).click();
    await page.waitForURL(/term=made/);
    await page.locator('.xterm').waitFor();
    await act('made', 'Rename');
    await dialog.getByLabel('Name').fill('renamed');
    await dialog.getByRole('button', { name: 'Rename' }).click();
    await row('renamed').waitFor();
    await page.waitForURL(/term=renamed/);
    await act('renamed', 'Close');
    assert.match(await dialog.innerText(), /will stop/);
    await dialog.getByRole('button', { name: 'Close session' }).click();
    await row('renamed').waitFor({ state: 'detached' });
    assert.equal(new URL(page.url()).searchParams.get('term'), null);
  });
  await check('files keep working while the terminal server is down', async () => {
    stage('engine-stop');
    await page.goto(`${BASE}/?path=`);
    await page.locator('.file-grid').waitFor();
    await page.goto(`${BASE}/?new=1`); // the sessions, and what is wrong with them, are in the Chats list
    await side().getByText('Can’t reach the terminal server.').waitFor({ timeout: 8000 });
    stage('engine-start');
    await row('e2e').waitFor({ timeout: 10000 });
  });
  const FOLDER = "a b/it's ü";
  await check('open terminal here starts in that exact folder', async () => {
    await api('/tmux/api/sessions/here', 'DELETE'); // left over from a failed run
    await page.goto(`${BASE}/?path=${encodeURIComponent(FOLDER)}`);
    await page.getByRole('button', { name: 'Open terminal here' }).click();
    const dialog = modal();
    await page.waitForFunction(() => document.querySelector('#term-folder')?.value); // filled just after it opens
    assert.equal(await dialog.getByLabel('Folder').inputValue(), `${DOCS}/${FOLDER}`);
    await dialog.getByLabel('Name').fill('here');
    await dialog.getByRole('button', { name: 'Start session' }).click();
    await page.waitForURL(/term=here/);
    await page.locator('.xterm').click();
    await page.waitForTimeout(800);
    await run('clear; test "$PWD" = "' + DOCS + '/' + FOLDER + '" && echo same-$((1+1))');
    await shows(/same-2/);
    await api('/tmux/api/sessions/here', 'DELETE');
  });
  const note = `${BASE}/?file=${encodeURIComponent(`${FOLDER}/note.md`)}&term=e2e`;
  await check('file and terminal side by side, divider remembered', async () => {
    await page.goto(note);
    await page.locator('.markdown-body').waitFor();
    await page.locator('.xterm').waitFor();
    const width = () => page.locator('.split-files').boundingBox().then((b) => b.width);
    const before = await width();
    const divider = page.getByRole('separator', { name: 'Resize files and terminal' });
    const box = await divider.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 200); await page.mouse.down();
    await page.mouse.move(box.x - 150, box.y + 200, { steps: 6 }); await page.mouse.up();
    const dragged = await width();
    assert.ok(dragged < before - 100, `${before} -> ${dragged}`);
    await divider.focus(); await page.keyboard.press('ArrowRight');
    assert.ok(await width() > dragged);
    const kept = await width();
    await page.reload(); await page.locator('.markdown-body').waitFor();
    assert.ok(Math.abs(await width() - kept) < 2);
  });
  await check('Homebot shortcuts leave terminal keys alone', async () => {
    await page.locator('.xterm').click();
    await page.waitForTimeout(500);
    await run('clear');
    await page.keyboard.type('echo a/b');
    await shows(/echo a\/b/);
    await page.keyboard.press('Control+a'); await page.keyboard.press('Control+k');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-slot=command-input]').count(), 0);
    await page.keyboard.press('Control+b'); // tmux's prefix, not the sidebar's shortcut
    await page.waitForTimeout(400);
    assert.equal(await page.locator('[data-slot=sidebar][data-state]').getAttribute('data-state'), 'expanded');
    await page.keyboard.press('Control+b');
    assert.doesNotMatch(await screen(), /echo a\/b/);
    await page.keyboard.press('Control+Shift+K');
    await page.waitForFunction(() => document.activeElement?.matches('[data-slot=command-input]'));
    await page.keyboard.press('Escape');
  });
  await check('phone: files over the terminal, closed and reopened, no sideways scroll', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(note);
    await page.locator('.markdown-body').waitFor();
    assert.equal(await page.locator('.xterm').count(), 0);
    await page.getByRole('button', { name: 'Close files' }).click();
    await page.locator('.xterm').waitFor();
    await page.locator('.split-files').waitFor({ state: 'detached' }); // once the files have slid away
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390);
    await page.setViewportSize({ width: 1400, height: 860 });
  });
  await check('a session closed elsewhere closes its pane and stays closed', async () => {
    await page.goto(`${BASE}/?term=e2e`);
    await page.locator('.xterm').waitFor();
    await page.waitForTimeout(1000);
    let sockets = 0;
    const count = () => sockets++;
    execFileSync('tmux', ['-L', 'tlstage', 'kill-session', '-t', '=e2e']);
    await page.getByText('Session e2e ended').waitFor({ timeout: 10000 });
    await page.waitForURL(/new=1/); // still in Chats, with its list
    page.on('websocket', count);
    await page.waitForTimeout(5000);
    page.off('websocket', count);
    assert.equal(sockets, 0);
    assert.equal(await page.locator('.xterm').count(), 0);
  });
  await check('phone key bar: keys, sticky Ctrl, history exit; hidden with a mouse', async () => {
    await api('/tmux/api/sessions', 'POST', { name: 'e2e', cwd: DOCS }); // the check above closed it
    await page.goto(`${BASE}/?term=e2e`);
    await page.locator('.xterm').waitFor();
    assert.equal(await page.locator('.term-keys').isVisible(), false);
    const phone = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 740 }, hasTouch: true, isMobile: true, storageState: await context.storageState() });
    await phone.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    const p = await phone.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    const keys = p.locator('.term-keys');
    const tap = (name) => keys.getByRole('button', { name, exact: true }).tap();
    const sees = (re) => p.waitForFunction(([src]) => new RegExp(src).test(document.querySelector('.xterm-rows')?.innerText.replace(/ /g, ' ') || ''), [re.source], { timeout: 8000 });
    const type = async (t) => { await p.keyboard.type(t); };
    await p.goto(`${BASE}/?term=e2e`);
    await p.locator('.term-conn.ok').waitFor();
    const [head, tab] = [await p.locator('.term-head').boundingBox(), await p.locator('.term-tab').boundingBox()];
    assert.ok(tab.y >= head.y && tab.y + tab.height <= head.y + head.height, 'the tab stays inside the header');
    await p.locator('.xterm-screen').tap();
    await p.waitForTimeout(800);
    await tap('^C');
    await type('clear'); await tap('Enter');
    // arrows move the cursor; Up recalls history
    await type('echo ac'); await tap('Left'); await type('b'); await tap('Enter');
    await sees(/(^|\n)abc/);
    // sticky Ctrl applies to the next typed letter only
    await type('sleep 60'); await tap('Enter');
    await tap('Ctrl');
    assert.equal(await keys.getByRole('button', { name: 'Ctrl' }).getAttribute('aria-pressed'), 'true');
    await type('c');
    assert.equal(await keys.getByRole('button', { name: 'Ctrl' }).getAttribute('aria-pressed'), 'false');
    await type('echo after-$((2+3))'); await tap('Enter');
    await sees(/after-5/);
    await p.evaluate(() => navigator.clipboard.writeText('echo p$((3+3))q')); // short: a phone's terminal wraps, and a wrapped word is not found;
    await tap('Paste'); await sees(/echo p\$/); await tap('Enter'); await sees(/(^|\n)p6q/);
    // the bar fits the screen and the whole page does not scroll sideways
    const box = await keys.boundingBox();
    assert.ok(box.y + box.height <= 740 && box.width <= 390);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth) <= 390);
    // typing while scrolled back leaves history first
    await type('seq 300'); await tap('Enter'); await sees(/\b300\b/);
    const win = await page.evaluate(() => fetch('/tmux/api/sessions').then((r) => r.json()).then((l) => l.find((s) => s.name === 'e2e').windows[0].index));
    assert.equal(await api(`/tmux/api/windows/e2e/${win}/scroll`, 'POST', { dir: 'up', lines: 100 }), 200);
    await p.waitForTimeout(4000); // the pane learns it is in history from the next poll
    await p.keyboard.insertText('echo back-$((4+4))'); await tap('Enter'); // as a phone keyboard does: no key events
    await sees(/back-8/);
    await p.screenshot({ path: `${process.env.STAGE_DIR || '/tmp/homebot-stage'}/phone-keys.png` });
    await p.setViewportSize({ width: 740, height: 340 }); // landscape with the keyboard open
    await p.waitForTimeout(500);
    const low = await keys.boundingBox();
    assert.ok(low.y + low.height <= 340, `key bar bottom at ${low.y + low.height}`);
    await phone.close();
  });
  const enter = (name) => api(`/tmux/api/windows/${name}/0/keys`, 'POST', { keys: ['Enter'] });
  const agents = () => side().locator('.session-row');
  await check('agent list, question indicator with Go, and notifications', async () => {
    for (const n of ['bot', 'e2e', 'other']) await api(`/tmux/api/sessions/${n}`, 'DELETE');
    await api('/tmux/api/sessions', 'POST', { name: 'e2e', cwd: DOCS });
    await api('/tmux/api/sessions', 'POST', { name: 'bot', cwd: DOCS, cmd: './claude' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write', 'notifications'], { origin: BASE });
    await page.goto(`${BASE}/?term=e2e`);
    await agents().filter({ hasText: 'bot' }).filter({ hasText: 'working' }).waitFor({ timeout: 10000 });
    await enter('bot'); // now it asks
    await agents().filter({ hasText: 'needs you' }).filter({ hasText: 'Do you want to proceed?' }).waitFor({ timeout: 12000 });
    const notice = page.locator('.notice', { hasText: 'bot' });
    await notice.filter({ hasText: 'needs you' }).waitFor({ timeout: 5000 });
    assert.match(await page.title(), /^\(1\) /);
    await notice.getByRole('button', { name: 'Open' }).click();
    await page.waitForURL(/term=bot/);
    await shows(/Do you want to proceed/);
    await page.locator('.term-ask', { hasText: 'Do you want to proceed?' }).waitFor();
    assert.equal(await page.locator('.term-ask button').count(), 0); // already looking at it
    assert.equal(await page.locator('.notice').count(), 0);
    await enter('bot'); // answered
    await page.locator('.term-ask').waitFor({ state: 'detached', timeout: 10000 });
    await agents().filter({ hasText: 'working' }).waitFor({ timeout: 10000 });
    await page.waitForTimeout(4000);
    await row('e2e').locator('.session-open').click();
    await page.waitForURL(/term=e2e/);
    await page.waitForTimeout(1000);
    // not looking at the window: the system is told too
    await page.evaluate(() => {
      window.__sent = []; document.hasFocus = () => false;
      window.Notification = class { static permission = 'granted'; static requestPermission() {} constructor(title) { window.__sent.push(title); } close() {} };
    });
    await enter('bot'); // finishes while you are elsewhere
    await notice.filter({ hasText: 'finished' }).waitFor({ timeout: 15000 });
    await page.waitForFunction(() => window.__sent.includes('claude bot finished'), null, { timeout: 5000 });
    await notice.getByRole('button', { name: 'Dismiss' }).click();
    await agents().filter({ hasText: 'bot' }).locator('.session-open').click();
    await page.waitForURL(/term=bot/);
    await shows(/All done/);
  });
  await check('notifications can be turned off', async () => {
    await api('/tmux/api/sessions/bot', 'DELETE');
    await page.goto(`${BASE}/?term=e2e`);
    const tab = (name) => side().getByRole('button', { name, exact: true }).click();
    const bell = page.getByRole('switch', { name: 'Notifications', exact: true });
    const notifications = async () => { await tab('Settings'); await tab('Notifications'); };
    await notifications();
    await bell.click();
    assert.equal(await bell.getAttribute('aria-checked'), 'false');
    await tab('Chats');
    await api('/tmux/api/sessions', 'POST', { name: 'bot', cwd: DOCS, cmd: './claude' });
    await agents().filter({ hasText: 'working' }).waitFor({ timeout: 10000 });
    await enter('bot');
    await agents().filter({ hasText: 'needs you' }).waitFor({ timeout: 12000 });
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('.notice').count(), 0);
    await notifications();
    await bell.click();
    assert.equal(await bell.getAttribute('aria-checked'), 'true');
    // and a kind at a time, under it
    const finished = page.getByRole('switch', { name: 'Finished', exact: true });
    await finished.click();
    assert.equal(await page.evaluate(() => localStorage.getItem('homebot-notify-off')), 'finished');
    await finished.click();
    assert.equal(await finished.getAttribute('aria-checked'), 'true');
  });
  const tabs = () => page.locator('[role=tablist][aria-label="Side tabs"]').locator('..').getByRole('tab');
  const names = () => tabs().allInnerTexts().then((l) => l.map((t) => t.trim()));
  await check('session tabs: open, switch, close without ending the session, Alt shortcuts', async () => {
    await page.evaluate(() => localStorage.removeItem('homebot-tabs'));
    await page.goto(`${BASE}/?term=e2e`);
    await row('bot').locator('.session-open').click();
    await page.waitForURL(/term=bot/);
    assert.deepEqual(await names(), ['e2e', 'bot']);
    // bot is still asking: its tab says so while you are elsewhere
    await tabs().filter({ hasText: 'e2e' }).click();
    await page.waitForURL(/term=e2e/);
    const steps = await page.evaluate(() => history.length);
    await tabs().filter({ hasText: 'e2e' }).click();
    assert.equal(await page.evaluate(() => history.length), steps); // no dead Back step
    assert.equal(await tabs().filter({ hasText: 'e2e' }).getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('.tab-strip .session-dot.asking').count(), 1);
    await page.locator('.xterm').click();
    await page.keyboard.press('Alt+2');
    await page.waitForURL(/term=bot/);
    await page.keyboard.press('Alt+BracketLeft');
    await page.waitForURL(/term=e2e/);
    await page.reload();
    await tabs().first().waitFor();
    assert.deepEqual(await names(), ['e2e', 'bot']); // remembered
    await page.getByRole('button', { name: 'Close tab e2e' }).click();
    await page.waitForURL(/term=bot/);
    assert.deepEqual(await names(), ['bot']);
    await row('e2e').waitFor(); // still running
  });
  await check('windows of a session get their own tabs, and Go leads to the one that asks', async () => {
    await api('/tmux/api/sessions/bot', 'DELETE');
    await api('/tmux/api/sessions', 'POST', { name: 'bot', cwd: DOCS, cmd: './claude' });
    assert.equal(await api('/tmux/api/sessions/bot/windows', 'POST', { cwd: DOCS }), 200);
    await page.goto(`${BASE}/?term=bot`);
    const windows = page.locator('.window-tabs [role="tab"]');
    await windows.nth(1).waitFor({ timeout: 8000 });
    await windows.nth(1).click();
    await page.waitForFunction(() => document.querySelectorAll('.window-tabs [role="tab"]')[1]?.getAttribute('aria-selected') === 'true');
    await enter('bot'); // window 0 asks while window 1 is shown
    const ask = page.locator('.term-ask', { hasText: 'Do you want to proceed?' });
    await ask.waitFor({ timeout: 12000 });
    await ask.getByRole('button', { name: 'Go' }).click();
    await shows(/Do you want to proceed/);
    await ask.getByRole('button').waitFor({ state: 'detached' });
    await api('/tmux/api/sessions/bot', 'DELETE');
  });
  await check('phone: a waiting agent shows on Other chats in the Projects tab, nothing scrolls sideways', async () => {
    await api('/tmux/api/sessions', 'POST', { name: 'bot', cwd: DOCS, cmd: './claude' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/?term=e2e`);
    await page.waitForTimeout(3000);
    await enter('bot');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390);
    await page.screenshot({ path: `${process.env.STAGE_DIR || '/tmp/homebot-stage'}/phone-agents.png` });
    await page.locator('.phone-stack').getByRole('button', { name: 'Back', exact: true }).first().click();
    // bot is in no project: Other chats shows it is waiting, and opens onto it
    await page.locator('.phone-pager section[aria-label=Chats] .project-row[data-project=none]').getByRole('img', { name: 'needs you' }).waitFor({ timeout: 15000 });
    await page.locator('.phone-pager section[aria-label=Chats] .project-row[data-project=none]').click();
    await page.locator('.phone-stack .project-screen .session-row', { hasText: 'bot' }).filter({ hasText: 'needs you' }).waitFor({ timeout: 15000 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390);
    await page.screenshot({ path: `${process.env.STAGE_DIR || '/tmp/homebot-stage'}/phone-agent-list.png` });
    await page.setViewportSize({ width: 1400, height: 860 });
    await page.goto(`${BASE}/?term=e2e`);
    await page.locator('.xterm').waitFor();
    await page.screenshot({ path: `${process.env.STAGE_DIR || '/tmp/homebot-stage'}/agents-desktop.png` });
    await api('/tmux/api/sessions/bot', 'DELETE');
  });
  await check('locking the library sends an open terminal to sign-in', async () => {
    await api('/tmux/api/sessions', 'POST', { name: 'e2e', cwd: DOCS });
    await page.goto(`${BASE}/?term=e2e`);
    await page.locator('.xterm').waitFor();
    assert.equal(await api('/api/auth/logout', 'POST'), 200);
    await page.locator('#password').waitFor({ timeout: 10000 });
  });
  await check('an outage says so in the pane, and coming back online reconnects at once', async () => {
    assert.equal(await api('/api/auth/login', 'POST', { email: 'stage@example.test', password: 'stage-passphrase-0123' }), 200);
    await api('/tmux/api/sessions', 'POST', { name: 'e2e', cwd: DOCS });
    await page.setViewportSize({ width: 390, height: 844 }); // the sidebar is hidden here, so the pane must say it
    await page.goto(`${BASE}/?term=e2e`);
    await page.locator('.term-conn.ok').waitFor();
    stage('engine-stop');
    await page.locator('.term-banner', { hasText: 'Can’t reach the terminal server' }).waitFor({ timeout: 12000 });
    await page.waitForTimeout(12000); // by now the next retry is many seconds away
    stage('engine-start');
    await page.waitForTimeout(1000);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.locator('.term-conn.ok').waitFor({ timeout: 3000 });
    await page.setViewportSize({ width: 1400, height: 860 });
  });
  await check('a refused terminal key does not reload the page, and Files still work', async () => {
    await page.goto('about:blank');
    stage('engine-stop');
    stage('engine-start', { STAGE_ENGINE_TOKEN: 'some-other-token-0000' });
    await page.waitForTimeout(1000);
    let loads = 0;
    const count = () => loads++;
    page.on('load', count);
    try {
      await page.goto(`${BASE}/?path=`);
      await page.locator('.file-grid').waitFor();
      await page.waitForTimeout(5000);
      assert.equal(loads, 1, `page loaded ${loads} times`);
      await page.goto(`${BASE}/?new=1`); // the refusal is said in the Chats list
      await side().getByText(/refused Homebot’s key/).waitFor();
      assert.match(await side().innerText(), /refused Homebot’s key/);
    } finally {
      page.off('load', count);
      stage('engine-stop'); stage('engine-start');
    }
  });
  assert.deepEqual(errors, [], 'page errors');
  console.log('all e2e checks passed');
} catch (e) {
  await page.screenshot({ path: `${process.env.STAGE_DIR || '/tmp/homebot-stage'}/fail.png` }).catch(() => {});
  console.error(e.stack, errors);
  process.exitCode = 1;
} finally {
  await browser.close();
}
