// Home, the new chat screen, the git details above the message box, and /plugin and /mcp.
// Needs test/stage.sh up. STAGE_DIR must be the stage's folder.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

// Past chats is a folding section at the end of the chat list; it stays as it was left
const unfold = async (side) => { const head = side.getByRole('button', { name: 'Past chats' }); if (await head.getAttribute('aria-expanded') !== 'true') await head.click(); };
const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;
const REPO = `${STAGE}/docs/repo`;

const git = (...args) => execFileSync('git', ['-C', REPO, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { stdio: 'pipe' }).toString().trim();
fs.rmSync(REPO, { recursive: true, force: true });
fs.mkdirSync(REPO, { recursive: true });
git('init', '-q', '-b', 'main');
fs.writeFileSync(`${REPO}/a.txt`, 'one\n'); git('add', '.'); git('commit', '-qm', 'First commit');
git('branch', 'other');
const BARE = `${STAGE}/remote.git`;
fs.rmSync(BARE, { recursive: true, force: true });
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', BARE]);
git('remote', 'add', 'origin', BARE);
fs.writeFileSync(`${REPO}/a.txt`, 'two\n');

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [];
async function open(viewport, extra = {}) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport, ...extra });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  assert.equal(await post(page, '/api/auth/login', { email: 'stage@example.test', password: 'stage-passphrase-0123' }), 200);
  await page.reload();
  return page;
}
const post = (page, path, body) => page.evaluate(([p, b]) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.status), [path, body]);
const check = async (name, fn) => { await fn(); console.log('ok -', name); };
const box = (page) => page.getByRole('textbox', { name: 'Message' });
// agent, permissions, own branch and git details are folded under the message box
const options = async (p) => { const t = p.locator('.chat-options').getByRole('button').first(); await t.waitFor(); if (await t.getAttribute('aria-expanded') !== 'true') await t.click(); };
const send = async (page, text) => { await box(page).fill(text); await page.keyboard.press('Escape'); await page.getByLabel('Send', { exact: true }).click(); };

let page, made;
try {
  page = await open({ width: 1400, height: 860 });
  assert.equal(await post(page, '/agents/api/projects', { projects: [{ id: 'repo', label: 'Repo', cwd: REPO }] }), 200);
  await check('a page visit from another address does not reach the services behind Caddy', async () => {
    const visit = (path, site) => page.context().request.get(BASE + path, { headers: { 'sec-fetch-site': site, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } }).then((r) => r.status());
    for (const site of ['same-site', 'cross-site']) {
      for (const path of [`/agents/api/diff?cwd=${encodeURIComponent(REPO)}`, '/tmux/api/sessions', '/prefect/', '/AGENTS/api/workspace']) assert.equal(await visit(path, site), 403, `${site} ${path}`);
      assert.equal(await visit('/', site), 200);
    }
    for (const site of ['same-origin', 'none']) assert.equal(await visit('/agents/api/workspace', site), 200);
  });

  await check('the app opens on Home, with projects and their branch', async () => {
    await page.goto(BASE);
    const home = page.locator('.home');
    await home.locator('.home-project', { hasText: 'Repo' }).getByText('1 uncommitted').waitFor();
    for (const name of ['Projects', 'Recent chats', 'Usage left']) await home.getByRole('region', { name }).waitFor();
    await page.screenshot({ path: `${SHOTS}/home.png` });
  });
  await check('a project on Home starts a new chat there, with its git details', async () => {
    await page.locator('.home-project', { hasText: 'Repo' }).getByRole('button', { name: 'New chat in Repo' }).click();
    await page.locator('.new-chat').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('new'), 'repo');
    await options(page);
    const bar = page.locator('.git-bar');
    await bar.getByRole('button', { name: /^main, branch/ }).waitFor();
    await bar.getByText('Last: First commit').waitFor();
    await page.screenshot({ path: `${SHOTS}/new-chat.png` });
  });
  await check('uncommitted work can be read, and commits listed', async () => {
    await page.getByRole('button', { name: '1 uncommitted' }).click();
    await page.locator('.review .review-line', { hasText: 'two' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Last: / }).click();
    await page.locator('.git-commit', { hasText: 'First commit' }).waitFor();
    await page.keyboard.press('Escape');
  });
  await check('the branch can be changed from the bar', async () => {
    await page.getByRole('button', { name: /^main, branch/ }).click();
    await page.getByRole('menuitemradio', { name: 'other' }).click();
    await page.getByRole('button', { name: /^other, branch/ }).waitFor();
    assert.equal(git('branch', '--show-current'), 'other');
    assert.equal(fs.readFileSync(`${REPO}/a.txt`, 'utf8'), 'two\n', 'uncommitted work is kept');
  });
  await check('a branch can be pushed after asking, and the remote catching up can be pulled', async () => {
    git('commit', '-q', '--allow-empty', '-m', 'Local work');
    await page.reload(); await options(page);
    await page.getByRole('button', { name: 'Push' }).click();
    await page.getByRole('alertdialog').getByText('Push other to origin?').waitFor();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Push' }).click();
    await page.getByRole('button', { name: 'Push' }).waitFor({ state: 'detached' });
    assert.match(execFileSync('git', ['--git-dir', BARE, 'branch'], { stdio: 'pipe' }).toString(), /other/);
    const clone = `${STAGE}/clone`;
    fs.rmSync(clone, { recursive: true, force: true });
    execFileSync('git', ['clone', '-q', '-b', 'other', BARE, clone]);
    fs.writeFileSync(`${clone}/remote.txt`, 'x');
    for (const args of [['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'From elsewhere'], ['push', '-q']]) execFileSync('git', ['-C', clone, ...args], { stdio: 'pipe' });
    git('fetch', '-q');
    await page.reload(); await options(page);
    await page.getByRole('button', { name: 'Pull' }).click();
    await page.getByText('1 behind').waitFor({ state: 'detached' });
    assert.equal(fs.existsSync(`${REPO}/remote.txt`), true);
  });
  await check('/plugin and /mcp alone open their screens', async () => {
    const from = page.url();
    await send(page, '/plugin');
    await page.locator('.settings-screen').getByRole('heading', { name: 'Plugins', exact: true }).waitFor();
    await page.goBack();
    await page.waitForURL(from);
    await send(page, '/mcp');
    await page.locator('.settings-screen').getByRole('heading', { name: 'MCP servers', exact: true }).waitFor();
    await page.goBack();
    await page.waitForURL(from);
    assert.equal(new URL(page.url()).searchParams.get('s'), null, 'no chat was started for them');
  });
  await check('/mcp add and remove work from the box', async () => {
    await send(page, '/mcp add -s user demo -- echo hello');
    await page.locator('.chat-notice', { hasText: 'Added demo' }).waitFor();
    await send(page, '/mcp remove demo');
    await page.locator('.chat-notice', { hasText: 'Removed demo' }).waitFor();
    await send(page, '/mcp remove demo');
    await page.locator('.form-error', { hasText: 'No server called demo' }).waitFor();
    assert.equal(await box(page).inputValue(), '/mcp remove demo', 'what failed is back in the box');
    await box(page).fill('');
  });
  await check('the first message makes the chat', async () => {
    await send(page, 'hello from home');
    await page.waitForURL(/[?&]s=s_/);
    made = new URL(page.url()).searchParams.get('s');
    await page.locator('.chat-pane .msg-user', { hasText: 'hello from home' }).waitFor();
    await page.locator('.chat-pane .git-bar').getByRole('button', { name: /^other, branch/ }).waitFor();
    await page.screenshot({ path: `${SHOTS}/chat-git.png` });
  });
  await check('review: comment on a line, and the comment goes into the message box', async () => {
    await page.locator('.chat-pane .git-bar').getByRole('button', { name: /uncommitted/ }).click();
    const review = page.locator('.review');
    await review.locator('.review-line', { hasText: 'two' }).click();
    await review.getByRole('textbox', { name: 'Your comment on this line' }).fill('use a better word');
    await review.getByRole('button', { name: 'Add', exact: true }).click();
    await review.locator('.review-comment', { hasText: 'use a better word' }).waitFor();
    await review.getByRole('button', { name: /Add 1 comment to my message/ }).click();
    await review.waitFor({ state: 'detached' });
    assert.match(await box(page).inputValue(), /a\.txt line 1.*\nuse a better word/);
    await box(page).fill('');
    // the chat's sheet still commits; undone after, for the checks that follow
    for (const [key, value] of [['user.name', 't'], ['user.email', 't@example.invalid']]) git('config', key, value); // the server commits with the repository's own name
    await page.locator('.chat-pane .git-bar').getByRole('button', { name: /uncommitted/ }).click();
    await review.getByRole('textbox', { name: 'Commit message' }).fill('from the chat');
    await review.getByRole('button', { name: 'Commit all' }).click();
    await page.locator('.chat-pane .git-bar .git-changes', { hasText: 'Nothing uncommitted' }).waitFor();
    assert.equal(git('log', '-1', '--format=%s'), 'from the chat');
    git('reset', '-q', 'HEAD~1');
    await page.keyboard.press('Escape');
    await review.waitFor({ state: 'detached' });
  });
  await check('commands also work inside a chat', async () => {
    await page.locator('.chat-pane').getByRole('textbox', { name: 'Message' }).fill('/mcp');
    await page.keyboard.press('Escape');
    await page.locator('.chat-pane').getByLabel('Send', { exact: true }).click();
    await page.locator('.settings-screen').getByRole('heading', { name: 'MCP servers', exact: true }).waitFor();
    await page.goBack();
    await page.locator('.chat-pane').waitFor();
  });
  await check('Home and Chats on the rail', async () => {
    const side = page.locator('[data-sidebar="sidebar"]');
    await side.getByRole('button', { name: 'Home', exact: true }).click();
    await page.locator('.home').waitFor();
    assert.equal(new URL(page.url()).search, '');
    await side.getByRole('button', { name: 'Chats', exact: true }).click(); // back to the chat had open last
    await page.locator('.chat-pane').waitFor();
    await page.goBack();
    await page.locator('.home').waitFor();
  });
  await check('Home shows where a project stands, and Status asks for it', async () => {
    await page.goto(BASE);
    const row = page.locator('.home-project', { hasText: 'Repo' });
    await row.locator('.last-said', { hasText: 'You said: hello from home' }).waitFor();
    await page.screenshot({ path: `${SHOTS}/home.png` });
    await row.getByRole('button', { name: 'Ask for status: Repo' }).click();
    await page.locator('.chat-pane .msg-user', { hasText: 'status' }).waitFor();
    await page.locator('.chat-pane .msg-agent', { hasText: 'You said: status' }).waitFor();
  });
  await check('the chat shows its git bar, with no preset replies above the box', async () => {
    await page.locator('.chat-pane .git-bar').waitFor();
    assert.equal(await page.getByRole('group', { name: 'Quick replies' }).count(), 0);
    await page.screenshot({ path: `${SHOTS}/chat-git.png` });
  });
  await check('test runs and cron chats are kept out of Past chats until asked for', async () => {
    for (const text of ['[cron:1 nightly] review', 'throwaway test']) {
      const id = await page.evaluate(async (text) => {
        const call = (path, body) => fetch(`/agents/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
        const { session } = await call('sessions', { provider: 'claude', cwd: '/tmp' });
        await call(`sessions/${session.id}/send`, { text });
        await new Promise((r) => setTimeout(r, 800));
        return session.id;
      }, text);
      assert.equal(await post(page, `/agents/api/sessions/${id}/close`, {}), 200);
    }
    await page.goto(`${BASE}/?new=1`);
    const side = page.locator('[data-sidebar="sidebar"]');
    await unfold(side);
    await side.getByText(/^Show \d+ test and cron chats$/).waitFor();
    assert.equal(await side.locator('.past-row', { hasText: 'throwaway test' }).count(), 0);
    assert.equal(await page.locator('.home-recent', { hasText: 'throwaway test' }).count(), 0);
    await side.getByRole('switch').click();
    await side.locator('.past-row', { hasText: 'throwaway test' }).waitFor();
  });
  await check('a closed chat can be read from Past chats with its title', async () => {
    assert.equal(await post(page, `/agents/api/sessions/${made}/close`, {}), 200);
    await page.reload();
    const side = page.locator('[data-sidebar="sidebar"]');
    await unfold(side);
    const past = side.locator('.past-row').first();
    const title = await past.locator('.truncate').first().innerText();
    await past.click();
    await page.locator('.chat-pane h1', { hasText: title }).waitFor();
  });

  const AHEAD = `${STAGE}/docs/AHEAD`;
  fs.rmSync(AHEAD, { recursive: true, force: true });
  fs.mkdirSync(AHEAD, { recursive: true });
  for (const args of [['init', '-q', '-b', 'main'], ['commit', '-qm', 'First', '--allow-empty'], ['switch', '-qc', 'feature'], ['commit', '-qm', 'Second', '--allow-empty'],
    ['remote', 'add', 'origin', 'https://github.com/example/board-repo.git']]) execFileSync('git', ['-C', AHEAD, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { stdio: 'pipe' });
  fs.writeFileSync(`${AHEAD}/new.txt`, 'x');
  await check("Home says where a git project stands and lists its pull requests; a folder without git shows nothing", async () => {
    const plain = `${STAGE}/docs/plain`;
    fs.mkdirSync(plain, { recursive: true });
    assert.equal(await post(page, '/agents/api/projects', { projects: [{ id: 'ahead', label: 'Ahead', cwd: AHEAD }, { id: 'plain', label: 'Plain', cwd: plain }] }), 200);
    await page.goto(BASE);
    const row = page.locator('.home-project', { hasText: 'Ahead' });
    for (const text of ['feature', '1 uncommitted', 'main branch: main', '1 ahead, 0 behind main']) await row.getByText(text, { exact: true }).waitFor();
    const link = row.getByRole('list', { name: 'Open pull requests' }).getByRole('link', { name: /A coloured banner/ });
    await link.waitFor();
    assert.match(await link.textContent(), /Draft/);
    await row.getByText('Push the branch to open a PR').waitFor(); // never pushed, so no Create PR yet
    const bare = page.locator('.home-project', { hasText: 'Plain' });
    await bare.getByText(plain).waitFor();
    assert.equal(await bare.locator('.git-pulls, .git-pr').count(), 0);
    assert.doesNotMatch(await bare.textContent(), /main branch|uncommitted|pull request/i);
    await page.screenshot({ path: `${SHOTS}/home-git.png` });
  });

  await check('projects can be favourited, moved and hidden; past chats sit under each project and can be restarted', async () => {
    assert.equal(await post(page, '/agents/api/projects', { projects: [{ id: 'repo', label: 'Repo', cwd: REPO }, { id: 'zeta', label: 'Zeta', cwd: `${STAGE}/docs` }] }), 200);
    await page.goto(BASE);
    const home = page.locator('.home');
    const names = () => home.locator('.home-project .font-semibold').allInnerTexts();
    await home.locator('.home-project', { hasText: 'Zeta' }).waitFor();
    assert.deepEqual((await names()).slice(0, 2), ['Repo', 'Zeta']);
    await home.getByRole('button', { name: 'Favourite Zeta' }).click();
    await home.getByRole('button', { name: 'Remove Zeta from favourites' }).waitFor();
    assert.deepEqual((await names()).slice(0, 2), ['Zeta', 'Repo']); // favourites stay on top
    await home.getByRole('button', { name: 'Remove Zeta from favourites' }).click();
    await home.getByRole('button', { name: 'Options for Repo' }).click();
    await page.getByRole('menuitem', { name: 'Move down' }).click();
    await page.waitForFunction(() => document.querySelector('.home-project .font-semibold')?.textContent === 'Zeta');
    await home.getByRole('button', { name: 'Options for Zeta' }).click();
    await page.getByRole('menuitem', { name: 'Hide' }).click();
    await home.locator('.home-project', { hasText: 'Zeta' }).waitFor({ state: 'detached' });
    await page.locator('[data-sidebar="sidebar"] .project', { hasText: 'Zeta' }).waitFor({ state: 'detached' });
    await home.getByRole('button', { name: 'Show 1 hidden' }).click();
    await home.locator('.home-project', { hasText: 'Zeta' }).waitFor();
    await home.getByRole('button', { name: 'Options for Zeta' }).click();
    await page.getByRole('menuitem', { name: 'Show again' }).click();
    // closed chats are not listed in the sidebar or under Recent chats, only under their project
    await page.locator('[data-sidebar="sidebar"] .closed-row').waitFor({ state: 'detached' });
    await home.locator('.home-recent .closed-row').waitFor({ state: 'detached' });
    const repo = home.locator('.home-project', { hasText: 'Repo' });
    await repo.getByRole('button', { name: 'Past chats in Repo' }).click();
    await repo.locator('.past-chat').first().waitFor();
    await repo.locator('.past-chat').first().getByRole('button', { name: /^Restart/ }).click();
    await page.waitForURL(/s=s_/);
    assert.equal(await post(page, '/agents/api/projects', { projects: [{ id: 'repo', label: 'Repo', cwd: REPO }] }), 200);
    await page.goto(BASE);
  });

  await check('chats can be pinned, settled and snoozed, grouped by status, found with Ctrl+K and declined with a reason', async () => {
    const call = (path, body) => page.evaluate(([p, b]) => fetch(`/agents/api/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json()), [path, body]);
    const { session } = await call('sessions', { provider: 'claude', cwd: REPO, project: 'repo' });
    await call(`sessions/${session.id}/send`, { text: 'pin me please' });
    await page.goto(`${BASE}/?new=1`);
    const side = page.locator('[data-sidebar="sidebar"]');
    const row = side.locator('.chat-row', { hasText: 'pin me please' });
    const menu = async (name) => { await row.getByRole('button', { name: /^Actions for/ }).click(); await page.getByRole('menuitem', { name }).click(); };
    await menu('Pin to top');
    await row.locator('.pinned-mark').waitFor();
    await side.getByRole('button', { name: 'Status', exact: true }).click();
    await side.locator('.status-group', { hasText: 'pin me please' }).waitFor();
    await menu('Settle');
    await row.waitFor({ state: 'detached' });
    await page.locator('[data-sonner-toast]', { hasText: 'Settled' }).getByRole('button', { name: 'Undo' }).click();
    await row.waitFor();
    await menu('Snooze 1 hour');
    await row.waitFor({ state: 'detached' });
    await side.getByRole('button', { name: 'Show them' }).click();
    await row.waitFor();
    await menu('Wake now');
    await side.getByRole('button', { name: 'Projects', exact: true }).click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k');
    await page.getByPlaceholder(/Jump to a chat or project/).fill('pin me');
    await page.getByRole('option', { name: /pin me please/ }).click();
    await page.waitForURL(new RegExp(`s=${session.id}`));
    // a command waits for a yes: typing a reason and declining is one tap
    await call(`sessions/${session.id}/send`, { text: 'run the tests' });
    await page.locator('.chat-ask').waitFor({ timeout: 8000 });
    await box(page).fill('use ls instead');
    await page.getByRole('button', { name: 'Decline with this' }).click();
    await page.locator('.chat-ask').waitFor({ state: 'detached' });
    assert.equal(await post(page, `/agents/api/sessions/${session.id}/close`, {}), 200);
  });
  await check('a chat can start on its own branch, and token history opens', async () => {
    await page.goto(`${BASE}/?new=repo`);
    await options(page);
    await page.locator('.own-branch').waitFor();
    await page.locator('.own-branch').getByRole('switch').click();
    await send(page, 'in a worktree');
    await page.waitForURL(/s=s_/);
    const cwds = await page.evaluate(() => fetch('/agents/api/workspace').then((r) => r.json()).then((w) => w.sessions.map((s) => s.cwd)));
    assert.ok(cwds.some((c) => c.includes('-worktrees/in-a-worktree-')), cwds.join());
    await page.goto(`${BASE}/`);
    await page.getByRole('button', { name: 'Token history' }).click();
    await page.getByRole('dialog').getByText(/Nothing was used|Claude \d/).first().waitFor({ timeout: 40000 });
    await page.keyboard.press('Escape');
  });
  await check('what was said in a chat can be searched for in Past chats', async () => {
    await page.goto(`${BASE}/?new=1`);
    const side = page.locator('[data-sidebar="sidebar"]');
    await unfold(side);
    const box = side.getByRole('textbox', { name: 'Find a past chat' });
    // a chat is copied to the database the first time it is read once closed
    for (let tries = 0; ; tries++) {
      await box.fill(''); await box.fill('said: hello');
      try { await side.locator('.found-row').first().waitFor({ timeout: 3000 }); break; } catch (e) { if (tries > 4) throw e; await page.waitForTimeout(1500); }
    }
    await side.locator('.found-row', { hasText: 'You said: hello' }).first().click();
    await page.locator('.chat-pane').waitFor();
  });
  await check('a project can say where its app runs and where its builds land, and Home links both', async () => {
    fs.mkdirSync(`${REPO}/dist`, { recursive: true });
    fs.writeFileSync(`${REPO}/dist/old.apk`, 'old'); fs.utimesSync(`${REPO}/dist/old.apk`, 1, 1);
    fs.writeFileSync(`${REPO}/dist/app.apk`, 'the build');
    await page.goto(`${BASE}/?new=1`);
    const side = page.locator('[data-sidebar="sidebar"]');
    await side.getByRole('button', { name: 'Options for Repo' }).click();
    await page.getByRole('menuitem', { name: 'Edit project…' }).click();
    await page.getByRole('button', { name: 'Build and test settings' }).click();
    await page.getByLabel('Where the app runs').fill('https://example.invalid:8443/app');
    await page.getByLabel('Where builds are saved').fill('dist');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await page.goto(BASE);
    const row = page.locator('.home-project', { hasText: 'Repo' });
    assert.equal(await row.locator('a.open-app').getAttribute('href'), 'https://example.invalid:8443/app');
    const link = row.locator('a.latest-build', { hasText: 'app.apk' });
    await link.waitFor();
    const response = await page.request.get(new URL(await link.getAttribute('href'), BASE).href);
    assert.equal(response.status(), 200);
    assert.equal(await response.text(), 'the build');
    await page.screenshot({ path: `${SHOTS}/home-links.png` });
  });
  await check('a message can be scheduled from Home, and cancelled', async () => {
    await page.locator('.home-scheduled').getByText('Nothing is scheduled').waitFor();
    await page.locator('.home-project', { hasText: 'Repo' }).getByRole('button', { name: 'Options for Repo' }).click(); await page.getByRole('menuitem', { name: 'Schedule a message' }).click();
    const dialog = page.getByRole('dialog', { name: 'Schedule a message' });
    await dialog.getByRole('button', { name: 'A new chat' }).click();
    await dialog.getByLabel('Message').fill('run the nightly checks');
    await dialog.getByRole('combobox', { name: 'Repeat' }).click();
    await page.getByRole('option', { name: 'Every day' }).click();
    await dialog.getByRole('button', { name: 'Schedule' }).click();
    const item = page.locator('.home-scheduled .scheduled', { hasText: 'run the nightly checks' });
    await item.getByText('every day').waitFor();
    await item.getByText('New Claude chat in Repo').waitFor();
    await page.screenshot({ path: `${SHOTS}/home-scheduled.png` });
    await item.getByRole('button', { name: /^Cancel/ }).click();
    await item.waitFor({ state: 'detached' });
  });
  await check('a weekday or weekly repeat with a check command can be set at both sizes', async () => {
    for (const [viewport, repeat, extra] of [[{ width: 1400, height: 860 }, 'Weekdays', {}], [{ width: 390, height: 780 }, 'Every week', { hasTouch: true, isMobile: true }]]) {
      const c = await open(viewport, extra);
      try {
        const phone = viewport.width < 768, list = c.locator(phone ? '.phone-pager .overview-scheduled' : '.home-scheduled');
        await c.goto(phone ? `${BASE}/?tab=overview` : BASE);
        await list.getByRole('button', { name: 'Schedule a message' }).click();
        const dialog = c.getByRole('dialog', { name: 'Schedule a message' });
        await dialog.getByRole('button', { name: 'A new chat' }).click();
        await dialog.getByLabel('Message').fill('triage the new issues');
        await dialog.getByRole('combobox', { name: 'Repeat' }).click();
        await c.getByRole('option', { name: repeat }).click();
        await dialog.getByLabel('Check command (optional)').fill('gh issue list | grep .');
        await c.screenshot({ path: `${SHOTS}/schedule-dialog-${viewport.width}.png` });
        await dialog.getByRole('button', { name: 'Schedule' }).click();
        const item = list.locator('.scheduled', { hasText: 'triage the new issues' });
        await item.getByText(repeat.toLowerCase()).waitFor();
        await item.getByText('gh issue list | grep .').waitFor();
        await item.scrollIntoViewIfNeeded();
        await c.screenshot({ path: `${SHOTS}/schedule-list-${viewport.width}.png` });
        await item.getByRole('button', { name: /^Cancel/ }).click();
        await item.waitFor({ state: 'detached' });
      } finally { await c.context().close(); }
    }
  });
  await check('Home and Overview list the same rows, and opening a finished ticket clears its bold', async () => {
    const c = await open({ width: 1400, height: 860 });
    try {
      // tickets added to what the service says: running a real one is board-e2e's job
      await c.route('**/agents/api/workspace', async (route) => {
        const res = await route.fetch(), w = await res.json();
        const t = (id, name, state, extra = {}) => ({ id, name, state, line: 'A line', ...extra });
        await route.fulfill({ response: res, json: { ...w, tickets: [t('t_q', '#1 Questions', 'needs'), t('t_bad', '#2 Broken', 'needs', { failed: true }), t('t_done', '#3 Banner', 'finished', { finished: Date.now() - 60_000 }), t('t_run', '#4 Search', 'running')] } });
      });
      const rows = async (scope) => {
        await c.locator(`${scope} .ticket-row`, { hasText: '#3 Banner' }).waitFor();
        const got = {};
        for (const name of ['Needs you', 'Finished', 'Running']) got[name] = await c.locator(`${scope} section[aria-label="${name}"] .session-open`).evaluateAll((list) => list.map((b) => b.getAttribute('title') || b.querySelector('.truncate')?.firstChild?.textContent || b.textContent));
        return got;
      };
      const bold = (scope) => c.locator(`${scope} .ticket-row`, { hasText: '#3 Banner' }).locator('.unread').count();
      const overview = '.phone-pager section[aria-label=Home]';
      await c.goto(BASE);
      const desktop = await rows('.home');
      assert.equal(await bold('.home'), 1);
      await c.screenshot({ path: `${SHOTS}/inbox.png` });
      await c.setViewportSize({ width: 390, height: 780 });
      await c.goto(`${BASE}/?tab=overview`);
      assert.deepEqual(await rows(overview), desktop);
      await c.screenshot({ path: `${SHOTS}/inbox-phone.png` });
      await c.locator(`${overview} .ticket-row`, { hasText: '#3 Banner' }).locator('.session-open').click();
      await c.waitForURL(/ticket=t_done/);
      await c.goBack();
      await c.waitForURL((u) => !u.search.includes('ticket='));
      await c.locator(`${overview} .ticket-row`, { hasText: '#3 Banner' }).locator('.unread').waitFor({ state: 'detached' });
      await c.setViewportSize({ width: 1400, height: 860 });
      await c.goto(BASE);
      await rows('.home');
      assert.equal(await bold('.home'), 0, 'read at both sizes');
    } finally { await c.context().close(); }
  });
  await check('text and a picture shared from the phone open a new chat with them in the box', async () => {
    const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    await page.goto(BASE);
    await page.locator('.home').waitFor();
    await page.evaluate((data) => { window.__share = [{ text: 'look at this', files: [{ name: 'dot.png', type: 'image/png', data }] }]; window.dispatchEvent(new Event('homebot-share')); }, dot);
    await page.locator('.new-chat').waitFor();
    assert.equal(await box(page).inputValue(), 'look at this');
    await page.locator('.new-chat').getByText('dot.png').waitFor();
    assert.equal(await page.evaluate(() => window.__share.length), 0, 'taken once');
  });
  await check('phone: the Overview tab stands in for Home, a new chat has its git details, nothing spills sideways', async () => {
    const phone = await open({ width: 390, height: 780 }, { hasTouch: true, isMobile: true });
    const wide = () => phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    await phone.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name: 'Home', exact: true }).tap();
    await phone.waitForURL(/tab=overview/);
    await phone.locator('.phone-pager section[aria-label=Home] .usage-window').first().waitFor();
    assert.ok(await wide());
    await phone.screenshot({ path: `${SHOTS}/home-phone.png` });
    await phone.goto(`${BASE}/?new=1`);
    await options(phone.locator('.phone-stack'));
    await phone.locator('.phone-stack .new-chat .git-bar').waitFor();
    assert.ok(await wide());
    await phone.screenshot({ path: `${SHOTS}/new-chat-phone.png` });
    await phone.goBack();
    await phone.locator('.phone-pager section[aria-label=Home]').waitFor();
  });
  assert.deepEqual(errors, [], 'page errors');
  console.log('all home checks passed');
} catch (e) {
  await page?.screenshot({ path: `${STAGE}/fail.png` }).catch(() => {});
  console.error(e.message, errors);
  process.exitCode = 1;
} finally {
  await browser.close();
}
