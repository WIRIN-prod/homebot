// The board and the memory editor on the staging stack (test/stage.sh up): plan tickets, see them in columns, open one, start it,
// and edit a project's rules. Desktop and phone. Screenshots go to $SHOTS or the stage folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const REPO = `${STAGE}/docs/board-repo`;
const SHOTS = process.env.SHOTS || STAGE;
rmSync(REPO, { recursive: true, force: true }); rmSync(`${REPO}-worktrees`, { recursive: true, force: true });
mkdirSync(REPO, { recursive: true });
writeFileSync(`${REPO}/README.md`, '# Board repo\n');
for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start']]) execFileSync('git', args, { cwd: REPO });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];
const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
const page = await context.newPage();
page.setDefaultTimeout(5000);
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(BASE);
assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
const post = (path, body) => page.evaluate(([p, b]) => fetch(p, { method: b ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) })), [path, body]);
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 4).join(' | ')); await page.keyboard.press('Escape').catch(() => {}); }
};

await post('/agents/api/projects', { projects: [{ id: 'board', label: 'Board repo', cwd: REPO }] });
for (const t of (await post('/agents/api/tasks')).tasks) { if (t.state === 'running') await post(`/agents/api/tasks/${t.id}/stop`, {}); await post(`/agents/api/tasks/${t.id}/remove`, {}); }
const epic = (await post('/agents/api/tasks', { project: 'board', type: 'epic', title: 'User accounts', text: 'People can sign up and sign in.' })).task;
const feature = (await post('/agents/api/tasks', { project: 'board', type: 'feature', parent: epic.id, title: 'Password reset' })).task;
const story = (await post('/agents/api/tasks', { project: 'board', type: 'story', parent: feature.id, title: 'Send a reset email', points: 3, priority: 'high', column: 'todo' })).task;
await post('/agents/api/tasks', { project: 'board', type: 'task', parent: story.id, title: 'Email template' });
await post('/agents/api/tasks', { project: 'board', type: 'bug', parent: feature.id, title: 'Reset link expires too early', points: 1 });

await check('the Board rail button opens the board with its columns and cards; Tasks inside a story show in its card, not as cards', async () => {
  await page.goto(BASE);
  await page.getByRole('button', { name: 'Board', exact: true }).first().click();
  const board = page.getByRole('region', { name: 'Board' });
  for (const c of ['Backlog', 'To-do', 'Planning', 'Building', 'Review', 'Needs you', 'Done']) await board.getByRole('region', { name: c }).waitFor();
  await board.getByRole('region', { name: 'To-do' }).getByText('Send a reset email').waitFor();
  await board.getByRole('region', { name: 'Backlog' }).getByText('User accounts').waitFor();
  assert.equal(await board.getByText('Email template').count(), 0);
  assert.match(await board.locator('.ticket-card', { hasText: 'Send a reset email' }).innerText(), /Story #\d+[\s\S]*3[\s\S]*0\/1/);
  await page.screenshot({ path: `${SHOTS}/board.png` });
});

await check('a ticket opens with its fields and what is inside it; Start runs it in its own worktree and its card moves to Planning', async () => {
  await page.locator('.ticket-card', { hasText: 'Send a reset email' }).click();
  await page.getByText('Inside (0/1 done').waitFor();
  await page.getByRole('button', { name: /Email template/ }).waitFor();
  await page.getByRole('button', { name: 'Start' }).click();
  await page.getByText(/branch homebot\//).waitFor();
  await page.getByText('Workflow · Software factory').waitFor();
  await page.screenshot({ path: `${SHOTS}/board-ticket.png` });
  await page.getByRole('button', { name: 'Back to the board' }).click();
  await page.getByRole('region', { name: 'Planning' }).getByText('Send a reset email').waitFor();
});

await check('New ticket adds one to the backlog through the form', async () => {
  await page.getByRole('button', { name: 'New ticket' }).click();
  await page.getByLabel('Title').fill('Sign in with Google');
  await page.getByRole('button', { name: 'Add ticket' }).click();
  await page.getByText('Sign in with Google').first().waitFor();
  await page.getByRole('button', { name: 'Back to the board' }).click();
  await page.getByRole('region', { name: 'Backlog' }).getByText('Sign in with Google').waitFor();
});

await check('board settings and workflows open, and a bad board is refused with a reason', async () => {
  await page.getByRole('button', { name: 'Board settings' }).click();
  await page.getByText('Story point scale').waitFor();
  const { board } = await post('/agents/api/tasks');
  const r = await post('/agents/api/tasks/board', { board: { ...board, columns: board.columns.filter((c) => c.role !== 'done') } });
  assert.equal(r.status, 400); assert.match(r.error, /Done column/);
  await page.getByRole('button', { name: 'Workflows' }).click();
  await page.getByText('Each ticket gets its own worktree', { exact: false }).waitFor();
});

await check('memory and rules: the project CLAUDE.md can be created and edited, and a folder nobody uses is refused', async () => {
  await page.goto(`${BASE}/?memory=${encodeURIComponent(REPO)}`);
  await page.getByRole('button', { name: /Project CLAUDE\.md/ }).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByLabel('Edit Project CLAUDE.md').fill('# Rules\n\nRun the tests before committing.\n');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Run the tests before committing.').waitFor();
  assert.equal(readFileSync(`${REPO}/CLAUDE.md`, 'utf8'), '# Rules\n\nRun the tests before committing.\n');
  assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes('Run the tests before committing'), 'no rules text in localStorage');
  await page.screenshot({ path: `${SHOTS}/memory-edit.png` });
  assert.equal((await post('/agents/api/memory', { cwd: '/etc', rule: 'project', body: 'x' })).status, 404);
  assert.equal((await post('/agents/api/memory', { cwd: REPO, file: '../../x.md', body: 'x' })).status, 400);
});

await check('the phone has a Board tab showing one column at a time', async () => {
  const phone = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' })).newPage();
  phone.on('pageerror', (e) => errors.push(e.message));
  await phone.goto(BASE);
  await phone.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'stage-passphrase-0123' }) }));
  await phone.goto(`${BASE}/?tab=board`);
  await phone.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name: 'Board', exact: true }).waitFor();
  await phone.getByRole('combobox', { name: 'Column' }).waitFor();
  await phone.getByText('Sign in with Google').waitFor();
  await phone.screenshot({ path: `${SHOTS}/board-phone.png` });
});

for (const t of (await post('/agents/api/tasks')).tasks) { if (t.state === 'running') await post(`/agents/api/tasks/${t.id}/stop`, {}); await post(`/agents/api/tasks/${t.id}/remove`, {}); }
rmSync(`${REPO}-worktrees`, { recursive: true, force: true });
await browser.close();
if (errors.length) { console.log('page errors:', errors); failed.push('page errors'); }
console.log(failed.length ? `${failed.length} failed` : 'all passed');
process.exit(failed.length ? 1 : 0);
