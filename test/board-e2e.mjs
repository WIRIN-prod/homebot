// The board and the memory editor on the staging stack (test/stage.sh up): plan tickets, start one, answer its questions, get its pull
// request, reach its chats from it and nowhere else, and edit a project's rules. Desktop and phone. Screenshots go to $SHOTS or the stage folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'https://localhost:18444';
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
assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
const post = (path, body) => page.evaluate(([p, b]) => fetch(p, { method: b ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) })), [path, body]);
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.message); console.log(e.stack.split('\n').filter((l) => l.startsWith('    at ')).slice(0, 3).join('\n')); await page.keyboard.press('Escape').catch(() => {}); }
};

execFileSync('git', ['-C', REPO, 'remote', 'add', 'origin', 'https://github.com/example/board-repo.git']); // only read by the stand-in gh
await post('/agents/api/projects', { projects: [{ id: 'board', label: 'Board repo', cwd: REPO }] });
for (const t of (await post('/agents/api/tasks')).tasks) { if (t.state === 'running') await post(`/agents/api/tasks/${t.id}/stop`, {}); if (!t.nested) await post(`/agents/api/tasks/${t.id}/remove`, {}); }
const epic = (await post('/agents/api/tasks', { project: 'board', type: 'epic', title: 'User accounts', text: 'People can sign up and sign in.' })).task;
const feature = (await post('/agents/api/tasks', { project: 'board', type: 'feature', parent: epic.id, title: 'Password reset' })).task;
const story = (await post('/agents/api/tasks', { project: 'board', type: 'story', parent: feature.id, title: 'Send a reset email', points: 3, priority: 'high', column: 'todo' })).task;
await post('/agents/api/tasks', { project: 'board', type: 'task', parent: story.id, title: 'Email template' });
await post('/agents/api/tasks', { project: 'board', type: 'bug', parent: feature.id, title: 'Reset link expires too early', points: 1 });

const board = page.getByRole('region', { name: 'Board' });
// a pipeline run left waiting for your OK would count on the Board for every check after it
const stopRuns = async () => { for (const r of (await post('/agents/api/pipelines')).runs || []) await post(`/agents/api/pipelines/${r.id}/stop`, {}); };
await stopRuns();
const inColumn = (c, text) => board.getByRole('region', { name: c }).getByText(text);

await check('the Board rail button opens the board; what is inside a ticket is counted in its card, not shown as cards', async () => {
  await page.goto(BASE);
  await page.getByRole('button', { name: 'Board', exact: true }).first().click();
  for (const c of ['Backlog', 'To-do', 'Planning', 'Building', 'Review', 'Needs you', 'Done']) await board.getByRole('region', { name: c }).waitFor();
  await inColumn('Backlog', 'User accounts').waitFor();
  for (const t of ['Password reset', 'Send a reset email', 'Email template']) assert.equal(await board.getByText(t).count(), 0);
  assert.match(await board.locator('.ticket-card', { hasText: 'User accounts' }).innerText(), /Epic #\d+[\s\S]*0 of 4 points/);
  assert.equal(await board.locator('.ticket-card', { hasText: 'User accounts' }).getByRole('progressbar', { includeHidden: true }).getAttribute('aria-valuetext'), '0 of 4 points');
  await page.screenshot({ path: `${SHOTS}/board.png` });
  await board.locator('.ticket-card', { hasText: 'User accounts' }).click();
  await page.locator('.ticket-inside').getByRole('button', { name: /Email template/ }).waitFor();
  await page.getByRole('button', { name: 'Back to the board' }).click();
});

await check('Ctrl+K finds a ticket by number or title and opens it, by keyboard alone', async () => {
  await page.goto(BASE);
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill('reset email');
  await page.getByRole('option', { name: /Send a reset email/ }).waitFor();
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Send a reset email' }).waitFor();
  await page.getByRole('dialog').waitFor({ state: 'detached' }); // the search box is still fading out
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill('New ticket');
  await page.getByRole('option', { name: 'New ticket', selected: true }).waitFor();
  await page.keyboard.press('Enter');
  await page.getByLabel('Title').waitFor();
  await page.getByRole('button', { name: 'Cancel' }).click();
});

await check('Keep for later adds a ticket to the backlog', async () => {
  await page.getByRole('button', { name: 'New ticket' }).click();
  await page.getByLabel('Title').fill('Sign in with Google');
  await page.getByRole('button', { name: 'Keep for later' }).click();
  await page.getByRole('heading', { name: 'Sign in with Google' }).waitFor();
  await page.getByRole('button', { name: 'Back to the board' }).click();
  await inColumn('Backlog', 'Sign in with Google').waitFor();
});

// the New ticket form's Workflow picker: Add and start shows only when the ticket would run a workflow
const chooseIn = async (p, id, name) => { await p.locator(id).click(); await p.getByRole('option', { name, exact: true }).click(); };
// type, size, workflow and labels are folded away
const moreOptions = async (p) => { const t = p.locator('.ticket-more').getByRole('button').first(); if (await t.getAttribute('aria-expanded') !== 'true') await t.click(); };
const startShown = (p) => p.getByRole('button', { name: 'Add and start' }).isVisible();
const pickWorkflow = async (p) => {
  await p.getByRole('button', { name: 'New ticket' }).click();
  await moreOptions(p);
  await p.getByLabel('Title').fill('Run a task alone');
  assert.match(await p.locator('#tk-workflow').innerText(), /\w \(the type’s\)/);
  await chooseIn(p, '#tk-workflow', 'None: worked inside its parent');
  assert.equal(await startShown(p), false, 'none chosen');
  await chooseIn(p, '#tk-type', 'Task');
  assert.equal(await startShown(p), false, 'a Task has no workflow of its own');
  await p.locator('#tk-workflow').click(); await p.getByRole('option', { name: /factory$/ }).first().click(); // renamed later in this test
  assert.equal(await startShown(p), true, 'a chosen workflow can start it');
};
await check('the New ticket form chooses its workflow; an idle ticket shows and changes it beside Start', async () => {
  await pickWorkflow(page);
  await page.screenshot({ path: `${SHOTS}/board-new-workflow.png` });
  await page.getByRole('button', { name: 'Keep for later' }).click();
  await page.getByRole('heading', { name: 'Run a task alone' }).waitFor();
  const t = (await post('/agents/api/tasks')).tasks.find((x) => x.title === 'Run a task alone');
  assert.deepEqual([t.type, t.chosen, t.workflowId], ['task', 'software-factory', 'software-factory']);
  const which = page.getByRole('combobox', { name: 'Workflow it runs' });
  assert.match(await which.innerText(), /Software factory/);
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
  await which.click(); await page.getByRole('option', { name: 'None: worked inside its parent' }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor({ state: 'detached' });
  await which.click(); await page.getByRole('option', { name: 'Software factory', exact: true }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
  await post(`/agents/api/tasks/${t.id}/remove`, {});
  await page.getByRole('button', { name: 'Back to the board' }).click();
});

await check('fire and forget: start it, answer its questions, and it goes on to its pull request by itself', async () => {
  await page.getByRole('button', { name: 'New ticket' }).click();
  await page.getByLabel('Title').fill('A coloured banner');
  await page.getByRole('button', { name: 'Add and start' }).click();
  const form = page.locator('.ticket-questions');
  await form.getByText('2 questions before it goes on').waitFor({ timeout: 15_000 });
  await page.screenshot({ path: `${SHOTS}/board-questions.png` });
  assert.equal(await form.getByRole('button', { name: 'Send answers' }).isDisabled(), true);
  await form.getByRole('button', { name: 'Green' }).click();
  await form.getByLabel('What should it say?').fill('Hello');
  await page.getByRole('button', { name: 'Back to the board' }).click();
  await inColumn('Needs you', 'A coloured banner').waitFor({ timeout: 8000 });
  await page.getByRole('button', { name: /^Board/ }).first().getByText('1').waitFor({ timeout: 8000 });
  await board.locator('.ticket-card', { hasText: 'A coloured banner' }).click();
  await form.getByRole('button', { name: 'Green' }).click();
  await form.getByLabel('What should it say?').fill('Hello');
  await form.getByRole('button', { name: 'Send answers' }).click();
  await page.getByRole('link', { name: 'Pull request' }).waitFor({ timeout: 40_000 });
  const inside = page.locator('.ticket-inside');
  assert.equal(await inside.getByText('Done', { exact: true }).count(), 2);
  // details start closed; a press opens one, and it stays open through the refresh
  const report = page.getByRole('button', { name: 'Plan’s report' });
  assert.equal(await report.getAttribute('aria-expanded'), 'false');
  await page.getByRole('button', { name: 'What you decided (2)' }).waitFor();
  await page.getByRole('button', { name: 'Review sent it back (1): fixed' }).click(); // review sent it back, and the builder fixed it
  await page.waitForTimeout(5500);
  assert.equal(await page.getByRole('button', { name: 'Review sent it back (1): fixed' }).getAttribute('aria-expanded'), 'true');
  await page.locator('.ticket-round').getByText('the banner is blue, it should be green', { exact: false }).waitFor();
  assert.equal(await page.locator('.ticket-round').getByRole('button', { name: 'Open chat' }).count(), 2);
  await page.screenshot({ path: `${SHOTS}/board-ticket.png`, fullPage: true });
});

// the stage's agents run a stand-in gh (test/stage.sh): pull request #12, which merges once, and every call written to gh.log
const ghLog = () => { try { return readFileSync(`${STAGE}/gh.log`, 'utf8'); } catch { return ''; } };
async function mergeDialog(p, { remove }) {
  const dialog = p.getByRole('alertdialog');
  await dialog.getByRole('heading', { name: 'Merge PR #12 into main?' }).waitFor({ timeout: 10_000 });
  await dialog.getByText('2 passed').waitFor();
  await dialog.getByText('Yes', { exact: true }).waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Squash and merge', exact: true }).getAttribute('aria-pressed'), 'true', 'squash is the default');
  assert.equal(await dialog.getByRole('button', { name: 'Rebase and merge', exact: true }).getAttribute('aria-pressed'), 'false');
  assert.equal(await dialog.getByText('Merge commit').count(), 0, 'a method the repository does not allow is not offered');
  const sw = dialog.getByRole('switch', { name: 'Delete the branch afterwards' });
  assert.equal(await sw.getAttribute('aria-checked'), 'false');
  if (remove) await sw.click();
  return dialog;
}

await check('an open pull request can be merged from its ticket; the ticket then says merged', async () => {
  await page.goto(BASE);
  await page.getByRole('button', { name: 'Board', exact: true }).first().click();
  await board.locator('.ticket-card', { hasText: 'A coloured banner' }).click();
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  const dialog = await mergeDialog(page, { remove: true });
  await page.screenshot({ path: `${SHOTS}/merge-dialog.png` });
  await dialog.getByRole('button', { name: 'Squash and merge into main' }).click();
  await page.getByRole('link', { name: 'Pull request (merged)' }).waitFor({ timeout: 8000 });
  assert.equal(await page.getByRole('button', { name: 'Merge', exact: true }).count(), 0);
  assert.match(ghLog(), /^pr merge https:\/\/github\.com\/example\/board-repo\/pull\/12 --squash --match-head-commit 0123456789abcdef0123456789abcdef01234567$/m);
  assert.match(ghLog(), /^api -X DELETE repos\/example\/board-repo\/git\/refs\/heads\/homebot\/banner$/m);
  await page.getByRole('button', { name: 'Back to the board' }).click();
  await inColumn('Done', 'A coloured banner').waitFor();
  await board.locator('.ticket-card', { hasText: 'A coloured banner' }).getByText('Merged').waitFor();
  await board.locator('.ticket-card', { hasText: 'A coloured banner' }).click(); // where the next check starts
});

await check('each step and sub-ticket has its own chat, reached from the ticket; Back returns to it, and the chat lists leave them out', async () => {
  const { tasks } = await post('/agents/api/tasks');
  const t = tasks.find((x) => x.title === 'A coloured banner');
  assert.equal(t.column, 'done');
  await page.locator('.ticket-inside').getByRole('button', { name: 'Open chat' }).first().click();
  await page.getByRole('region', { name: 'Chat' }).getByText('Done with my part.').waitFor();
  await page.screenshot({ path: `${SHOTS}/board-chat.png` });
  await page.goBack();
  await page.getByRole('heading', { name: 'A coloured banner' }).waitFor();
  const w = await post('/agents/api/workspace');
  assert.equal(w.steps.filter((s) => s.ticket === t.id).length, 7, 'plan, two sub-tickets, review, its fix, review again, publish');
  assert.ok(!w.sessions.some((s) => s.ticket));
  const { chats } = await post('/agents/api/chats');
  assert.ok(!chats.some((c) => w.steps.some((s) => s.chat === c.id)), 'not in the history either');
  await page.getByRole('button', { name: 'Chats' }).first().click();
  assert.equal(await page.locator('.chat-row', { hasText: 'A coloured banner' }).count(), 0);
  await page.goto(`${BASE}/?s=${t.id}`); // how a notice links to it
  await page.getByRole('heading', { name: 'A coloured banner' }).waitFor();
  await page.getByRole('button', { name: 'Back to the board' }).click();
});

await check('a request too tall for the ticket view has no Allow there, only Deny and its chat', async () => {
  const { id } = (await post('/agents/api/tasks', { project: 'board', type: 'story', title: 'A step that asks for a tall command' })).task;
  await page.goto(`${BASE}/?app=_tasks&ticket=${id}`);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const box = page.locator('.ask-detail');
  await box.waitFor({ timeout: 30_000 });
  const card = box.locator('..');
  await card.getByRole('button', { name: 'Review in the chat' }).waitFor();
  assert.equal(await card.getByRole('button', { name: 'Allow' }).count(), 0);
  await card.getByRole('button', { name: 'Deny' }).waitFor();
  await post(`/agents/api/tasks/${id}/stop`, {});
  await post(`/agents/api/tasks/${id}/remove`, {});
});

await check('a fix in progress shows Implement working and Review waiting, on the ticket and its card, at both sizes; then Review checks again', async () => {
  const { id } = (await post('/agents/api/tasks', { project: 'board', type: 'story', title: 'A slow fix' })).task;
  const phone = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' })).newPage();
  phone.on('pageerror', (e) => errors.push(e.message));
  try {
    await post(`/agents/api/tasks/${id}/move`, { column: 'planning' });
    for (let i = 0; (await post(`/agents/api/tasks/${id}`)).steps?.plan.state !== 'asking'; i++) { assert.ok(i < 100, 'it never asked'); await page.waitForTimeout(200); }
    await post(`/agents/api/tasks/${id}/answer`, { step: 'plan', answers: ['Green', 'Hello'] });
    const node = (p, name) => p.getByRole('group', { name: 'Live view of the run' }).getByRole('button', { name });
    const fixing = async (p, shot) => {
      await p.locator('.ticket-fix').getByText('Implement is fixing what Review found, round 1 of 3 · Turning the banner green.').waitFor({ timeout: 40_000 });
      await node(p, /^Implement, Working, Fixing, round 1 of 3 · Turning the banner green/).waitFor({ timeout: 8000 });
      await node(p, /^Review, Waiting, Waits for the fixes, round 1/).waitFor();
      await p.getByRole('button', { name: 'Review sent it back (1): being fixed' }).click();
      await p.locator('.ticket-round').getByRole('button', { name: 'Open chat' }).nth(1).waitFor(); // the check's and the fix's
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing spills sideways');
      await p.screenshot({ path: `${SHOTS}/${shot}.png`, fullPage: true });
    };
    const line = 'Implement: fixing, round 1 of 3 · Review waits · Turning the banner green.';
    await page.goto(`${BASE}/?s=${id}`);
    await fixing(page, 'board-fixing');
    await page.getByRole('button', { name: 'Back to the board' }).click();
    await board.locator('.ticket-card', { hasText: 'A slow fix' }).getByText(line).waitFor({ timeout: 8000 });
    await phone.goto(BASE);
    await phone.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
    await phone.goto(`${BASE}/?tab=board`);
    await phone.locator('.ticket-card', { hasText: 'A slow fix' }).getByText(line).waitFor({ timeout: 8000 });
    await phone.locator('.ticket-card', { hasText: 'A slow fix' }).click();
    await fixing(phone, 'board-fixing-phone');
    await phone.locator('.ticket-fix').getByRole('button', { name: 'Open chat' }).click();
    await phone.getByText('Turning the banner green.').first().waitFor();
    await board.locator('.ticket-card', { hasText: 'A slow fix' }).click();
    await page.locator('.ticket-fix').getByRole('button', { name: 'Open chat' }).click();
    await page.getByRole('region', { name: 'Chat' }).getByText('Turning the banner green.').waitFor();
    await page.goto(`${BASE}/?s=${id}`);
    await node(page, /^Review, Working, Checking the fixes, round 1/).waitFor({ timeout: 40_000 });
    await node(page, /^Implement, Done/).first().waitFor({ state: 'detached' }); // opened out into its tickets again
    assert.equal(await page.locator('.ticket-fix').count(), 0);
    await page.getByRole('button', { name: 'Back to the board' }).click();
    await board.locator('.ticket-card', { hasText: 'A slow fix' }).getByText('Review: checking again, round 1 of 3').waitFor({ timeout: 8000 });
  } finally {
    await post(`/agents/api/tasks/${id}/stop`, {});
    await post(`/agents/api/tasks/${id}/remove`, {});
    await phone.context().close();
    await page.goto(BASE);
    await page.getByRole('button', { name: 'Board', exact: true }).first().click();
  }
});

await check('the live view shows steps and the tickets inside as nodes; a node opens its chat by mouse and by keyboard', async () => {
  await page.locator('.ticket-card', { hasText: 'A coloured banner' }).click();
  const view = page.getByRole('group', { name: 'Live view of the run' });
  const chat = page.getByRole('region', { name: 'Chat' });
  for (const name of [/Plan, Done/, /#\d+ Build the first part, Done/, /#\d+ Build the second part, Done/, /Review, Done/, /Publish, Done/]) await view.getByRole('button', { name }).waitFor();
  await page.screenshot({ path: `${SHOTS}/board-live.png` });
  await view.getByRole('button', { name: /Build the first part/ }).click();
  await chat.getByText('Done with my part.').waitFor();
  await page.goBack();
  await view.getByRole('button', { name: /Plan, Done/ }).focus();
  await page.keyboard.press('Tab');
  assert.match(await page.evaluate(() => document.activeElement.textContent), /Build the first part/, 'Tab goes on the way the work flows');
  await page.keyboard.press('Enter');
  await chat.getByText('Done with my part.').waitFor();
  await page.goBack();
  await page.getByRole('button', { name: 'Back to the board' }).click();
});

await check('a ticket’s Changes reads the whole branch; on a stopped one, line comments go into Continue’s note and reach the next step', async () => {
  const column = (await post('/agents/api/tasks')).board.columns.find((c) => c.role === 'work').id;
  const made = (await post('/agents/api/tasks', { project: 'board', type: 'story', title: 'Read me back', column })).task;
  const now = async () => (await post('/agents/api/tasks')).tasks.find((x) => x.id === made.id);
  // the same sign-in, at a phone's size
  const phone = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark', storageState: await context.storageState() })).newPage();
  phone.setDefaultTimeout(8000);
  phone.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(`${BASE}/?s=${made.id}`);
    await page.locator('.ticket-questions').waitFor({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByRole('button', { name: 'Continue' }).waitFor();
    const { cwd } = await now();
    writeFileSync(`${cwd}/seen.txt`, 'first\nsecond\n');
    for (const args of [['add', 'seen.txt'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'seen']]) execFileSync('git', args, { cwd });
    await phone.goto(`${BASE}/?tab=board&ticket=${made.id}`);
    for (const [p, size, line] of [[page, 'desktop', 'first'], [phone, 'phone', 'second']]) {
      const note = p.locator('#tk-note');
      await note.fill('Mind the tests.');
      await p.getByRole('button', { name: 'Changes', exact: true }).click();
      const review = p.locator('.review');
      assert.match(await review.getByRole('combobox', { name: 'What to review' }).innerText(), /Whole branch/);
      await review.locator('.review-line', { hasText: line }).click();
      for (const name of ['Commit all', 'Push', 'Open pull request']) assert.equal(await review.getByRole('button', { name }).count(), 0, name);
      await review.getByRole('textbox', { name: 'Your comment on this line' }).fill(`rename the ${line} one`);
      await review.getByRole('button', { name: 'Add', exact: true }).click();
      await p.screenshot({ path: `${SHOTS}/ticket-changes-${size}.png` });
      await review.getByRole('button', { name: 'Add 1 comment to the note' }).click();
      await review.waitFor({ state: 'detached' });
      assert.match(await note.inputValue(), new RegExp(`^Mind the tests\\.\n\nIn seen\\.txt line \\d: \`${line}\`\nrename the ${line} one$`));
    }
    // comments that do not fit are refused and kept, the note left as it was
    await page.locator('#tk-note').fill('n'.repeat(3990));
    await page.getByRole('button', { name: 'Changes', exact: true }).click();
    const review = page.locator('.review');
    await review.locator('.review-line', { hasText: 'first' }).click();
    await review.getByRole('textbox', { name: 'Your comment on this line' }).fill('too much');
    await review.getByRole('button', { name: 'Add', exact: true }).click();
    await review.getByRole('button', { name: 'Add 1 comment to the note' }).click();
    await review.getByText('The note holds 4,000 characters', { exact: false }).waitFor();
    await review.locator('.review-comment', { hasText: 'too much' }).waitFor();
    await page.keyboard.press('Escape');
    await review.waitFor({ state: 'detached' });
    assert.equal((await page.locator('#tk-note').inputValue()).length, 3990);
    await page.locator('#tk-note').fill('In seen.txt line 1: rename the first one');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.locator('.ticket-questions').waitFor({ timeout: 15_000 });
    // running again: only to read
    await page.getByRole('button', { name: 'Changes', exact: true }).click();
    await review.locator('.review-line', { hasText: 'first' }).waitFor();
    assert.equal(await review.getByRole('button', { name: /Comment on/ }).count(), 0);
    await page.keyboard.press('Escape');
    await review.waitFor({ state: 'detached' });
    await page.getByRole('group', { name: 'Live view of the run' }).getByRole('button', { name: /^Plan,/ }).click();
    await page.getByRole('region', { name: 'Chat' }).getByText('The user says about this: In seen.txt line 1: rename the first one', { exact: false }).first().waitFor();
    // a folder that is gone is said in words
    await post(`/agents/api/tasks/${made.id}/stop`, {});
    rmSync(cwd, { recursive: true, force: true });
    await page.goto(`${BASE}/?s=${made.id}`);
    await page.getByRole('button', { name: 'Changes', exact: true }).click();
    await page.getByText('This ticket’s folder cannot be read.', { exact: false }).waitFor();
  } finally {
    await post(`/agents/api/tasks/${made.id}/stop`, {});
    await post(`/agents/api/tasks/${made.id}/remove`, {});
    await phone.context().close();
    await page.goto(BASE);
    await page.getByRole('button', { name: 'Board', exact: true }).first().click();
  }
});

await check('a finished ticket with a failing check is sent back from the phone, with nothing unticked, to the same pull request', async () => {
  rmSync(`${STAGE}/gh-merged`, { force: true }); // the merge above was another ticket's
  const column = (await post('/agents/api/tasks')).board.columns.find((c) => c.role === 'work').id;
  const made = (await post('/agents/api/tasks', { project: 'board', type: 'story', title: 'Send me back', column })).task;
  const now = () => post(`/agents/api/tasks/${made.id}`);
  const until = async (ok) => { for (let i = 0; i < 300; i++) { const t = await now(); if (ok(t)) return t; await page.waitForTimeout(200); } throw new Error('the ticket never got there'); };
  const phone = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark', storageState: await context.storageState() })).newPage();
  phone.setDefaultTimeout(8000);
  phone.on('pageerror', (e) => errors.push(e.message));
  try {
    await until((t) => t.steps?.plan.state === 'asking');
    await post(`/agents/api/tasks/${made.id}/answer`, { step: 'plan', answers: ['Green', 'Hello'] });
    const built = await until((t) => t.state === 'done' && t.pr);
    writeFileSync(`${built.cwd}/sent.txt`, 'first\n');
    for (const args of [['add', 'sent.txt'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'sent']]) execFileSync('git', args, { cwd: built.cwd });
    writeFileSync(`${STAGE}/gh-head`, built.branch);
    writeFileSync(`${STAGE}/gh-checks`, JSON.stringify([{ name: 'unit', conclusion: 'FAILURE', detailsUrl: 'https://ci.example/1' }]));
    const threads = [{ id: 'T1', isResolved: false, path: 'sent.txt', line: 1, comments: { totalCount: 1, nodes: [{ author: { login: 'rev' }, body: 'LEFT-OUT comment' }] } }];
    writeFileSync(`${STAGE}/gh-review`, JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasPreviousPage: false }, nodes: threads }, latestOpinionatedReviews: { nodes: [] } } } } }));
    for (const [p, size] of [[phone, 'phone'], [page, 'desktop']]) {
      await p.goto(`${BASE}/?${size === 'phone' ? 'tab=board&ticket' : 's'}=${made.id}`);
      await p.addStyleTag({ content: '.notice { display: none !important }' }); // "Ticket done" lies over the buttons on a phone
      // a line comment on a finished ticket goes to Send back, ticked
      await p.getByRole('button', { name: 'Changes', exact: true }).click();
      const review = p.locator('.review');
      await review.locator('.review-line', { hasText: 'first' }).click();
      await review.getByRole('textbox', { name: 'Your comment on this line' }).fill(`my ${size} note`);
      await review.getByRole('button', { name: 'Add', exact: true }).click();
      await review.getByRole('button', { name: 'Add 1 comment to Send back' }).click();
      await review.waitFor({ state: 'detached' });
      await p.getByRole('button', { name: 'Send back (1 note)' }).click();
      const sheet = p.locator('.sendback');
      const box = (text) => sheet.locator('.sendback-item', { hasText: text }).getByRole('checkbox');
      await box('LEFT-OUT comment').waitFor();
      assert.deepEqual(await Promise.all([`my ${size} note`, 'unit', 'LEFT-OUT comment'].map((x) => box(x).isChecked())), [true, false, false]);
      await box('unit').check();
      const send = sheet.getByRole('button', { name: 'Send 2 items' });
      const at = await send.boundingBox();
      assert.ok(at.y + at.height > p.viewportSize().height - 40, 'Send stays at the bottom');
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing spills sideways');
      await p.screenshot({ path: `${SHOTS}/send-back-${size}.png` });
      await send.click();
      await sheet.waitFor({ state: 'detached' });
      const t = await until((x) => x.state === 'done' && x.pr && x.steps.review.rounds.filter((r) => r.sent && r.fixed).length === (size === 'phone' ? 1 : 2));
      const { found } = t.steps.review.rounds.findLast((r) => r.sent);
      assert.match(found, new RegExp(`my ${size} note[\\s\\S]*> unit\\n> https://ci\\.example/1`));
      assert.doesNotMatch(found, /LEFT-OUT/);
      assert.deepEqual([t.branch, t.cwd, t.pr], [built.branch, built.cwd, built.pr]);
      await p.getByRole('button', { name: /^You sent it back \(\d\): fixed/ }).last().waitFor({ timeout: 8000 });
    }
    assert.doesNotMatch(ghLog(), /^pr create/m);
  } finally {
    await post(`/agents/api/tasks/${made.id}/stop`, {});
    await post(`/agents/api/tasks/${made.id}/remove`, {});
    for (const f of ['gh-head', 'gh-checks', 'gh-review']) rmSync(`${STAGE}/${f}`, { force: true });
    await phone.context().close();
    await page.goto(BASE);
    await page.getByRole('button', { name: 'Board', exact: true }).first().click();
  }
});

await check('a running epic with ten tickets inside shows what needs you and the live view without scrolling; a long description shows its first lines', async () => {
  const text = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of what done looks like.`).join('\n\n');
  const big = (await post('/agents/api/tasks', { project: 'board', type: 'epic', title: 'Ten at once', text })).task;
  for (let i = 1; i <= 10; i++) await post('/agents/api/tasks', { project: 'board', type: 'story', parent: big.id, title: `Piece ${i}` });
  await page.reload();
  await page.getByRole('button', { name: 'Board', exact: true }).first().click();
  await page.locator('.ticket-card', { hasText: 'Ten at once' }).click();
  const whole = page.getByRole('button', { name: 'Show the whole description' });
  assert.equal(await whole.count(), 0, 'not started: all of it shows');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.locator('.ticket-questions').waitFor({ timeout: 15_000 });
  const view = page.getByRole('group', { name: 'Live view of the run' });
  await view.getByRole('button', { name: /Piece 10/ }).waitFor();
  await page.screenshot({ path: `${SHOTS}/board-ten.png` });
  const pane = await page.locator('.tasks-pane').boundingBox(); // above the status bar
  for (const part of [page.locator('.ticket-questions'), view]) {
    const box = await part.boundingBox();
    assert.ok(box.y >= pane.y && box.y + box.height <= pane.y + pane.height, `on the first screen: ${Math.round(box.y)} to ${Math.round(box.y + box.height)}`);
  }
  await whole.click();
  await page.getByRole('button', { name: 'Show less of the description' }).waitFor();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).waitFor();
  await post(`/agents/api/tasks/${big.id}/remove`, {});
  await page.getByRole('button', { name: 'Back to the board' }).click();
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

const saved = async (id = 'software-factory') => (await post('/agents/api/tasks')).workflows.find((w) => w.id === id);
const original = await saved();
const bar = page.locator('.workflow-draft');
const view = (flow) => flow.locator('.react-flow__viewport').evaluate((v) => { const m = new DOMMatrix(getComputedStyle(v).transform); return { zoom: m.a, x: m.e, y: m.f }; });
const buttons = (flow) => flow.locator('.react-flow__controls button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));
await check('the workflow graph zooms and moves like the live graph, has a height you can change, and is edited in full view by mouse and keyboard', async () => {
  const flow = page.locator('.workflow-graph').first(), step = (where, name) => where.locator('.react-flow__node', { hasText: name });
  await step(flow, 'Implement').waitFor();
  assert.deepEqual(await buttons(flow), ['Zoom In', 'Zoom Out', 'Fit', 'Full view']);
  await flow.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  const box = await flow.boundingBox(), before = await view(flow);
  await page.mouse.move(box.x + box.width / 2, box.y + 30);
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(300);
  const zoomed = await view(flow);
  assert.ok(zoomed.zoom > before.zoom, `${before.zoom} to ${zoomed.zoom}`);
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 - 100, box.y + 30, { steps: 5 }); await page.mouse.up();
  assert.ok((await view(flow)).x < zoomed.x - 50, 'the background drags the graph');
  await flow.getByRole('button', { name: 'Fit', exact: true }).click();
  const handle = page.getByRole('separator', { name: 'Graph height' });
  const high = async () => Math.round((await flow.boundingBox()).height), start = await high();
  await handle.press('ArrowDown');
  assert.equal(await high(), start + 40);
  assert.equal(await page.evaluate(() => Number(localStorage.getItem('homebot-graph-height'))), start + 40);
  await page.evaluate(() => localStorage.removeItem('homebot-graph-height'));

  const full = page.getByRole('dialog'), button = flow.getByRole('button', { name: 'Full view' });
  await button.press('Enter');
  await step(full, 'Implement').waitFor();
  const b = await full.first().boundingBox();
  assert.deepEqual([Math.round(b.width), Math.round(b.height)], [1440, 900]);
  await page.waitForTimeout(500);
  // by keyboard: Enter chooses a step and shows its form beside the graph, Delete removes it
  const count = await full.locator('.react-flow__node').count(), links = await full.locator('.react-flow__edge').count();
  await step(full, 'Plan').press('Enter');
  await full.locator('#step-name').waitFor();
  assert.equal(await page.locator('#step-name').count(), 1, 'one form');
  await page.screenshot({ path: `${SHOTS}/workflow-full.png` });
  // by mouse: a step is dragged, a link is drawn and deleted
  const from = await step(full, 'Plan').boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2); await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 90, { steps: 5 }); await page.mouse.up();
  await page.waitForTimeout(300);
  assert.ok((await step(full, 'Plan').boundingBox()).y > from.y + 50, 'the step moved');
  const middle = async (l) => { const r = await l.boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  const port = (id, kind) => full.locator(`.react-flow__node[data-id="${id}"]`).locator(`.react-flow__handle.${kind}.react-flow__handle-${kind === 'source' ? 'right' : 'left'}`);
  await page.mouse.move(...await middle(port('plan', 'source'))); await page.mouse.down();
  await page.mouse.move(...await middle(port('review', 'target')), { steps: 8 }); await page.mouse.up();
  await page.waitForFunction((n) => document.querySelector('[role=dialog]').querySelectorAll('.react-flow__edge').length === n + 1, links);
  // a link is chosen by clicking it, and Delete removes it
  await full.locator('.react-flow__edge[data-id="plan>review"] .react-flow__edge-interaction').dispatchEvent('click');
  await page.keyboard.press('Delete');
  await page.waitForFunction((n) => document.querySelector('[role=dialog]').querySelectorAll('.react-flow__edge').length === n, links);
  await step(full, 'Plan').press('Enter');
  await page.keyboard.press('Delete');
  await page.waitForFunction((n) => document.querySelector('[role=dialog]').querySelectorAll('.react-flow__node').length === n - 1, count);
  await full.getByRole('button', { name: 'Close' }).click();
  await full.waitFor({ state: 'detached' });
  assert.equal(await flow.locator('.react-flow__node').count(), count - 1);
  await bar.getByRole('button', { name: 'Discard' }).click();
  await step(flow, 'Plan').waitFor();
});

await check('a step is set with pickers; a value that is not offered any more is shown and kept; nothing counts before Save', async () => {
  await bar.getByText('Saved.', { exact: false }).waitFor();
  await page.locator('.react-flow__node', { hasText: 'Implement' }).click();
  assert.match(await page.getByRole('combobox', { name: 'Model' }).first().innerText(), /sonnet \(not available now\)/);
  // the menu sometimes does not stay open while the step's panel is still arriving: opened again then
  for (let tries = 1; ; tries++) {
    await page.locator('#step-model').click();
    try { await page.getByRole('option', { name: 'Fake Large' }).click({ timeout: 3000 }); break; }
    catch (e) { if (tries === 3) throw e; }
  }
  await page.locator('#step-effort').click();
  await page.getByRole('option', { name: 'High' }).click();
  await page.getByRole('button', { name: 'Add skill' }).click();
  await page.getByPlaceholder('Find a skill').fill('look it');
  await page.getByRole('option', { name: /review/ }).click();
  await page.getByRole('button', { name: 'Remove skill review' }).waitFor();
  await bar.getByText('changes that are not saved yet', { exact: false }).waitFor();
  await page.screenshot({ path: `${SHOTS}/workflow-step.png` });
  assert.deepEqual(await saved(), original);
  await bar.getByRole('button', { name: 'Save workflow' }).click();
  await bar.getByText('Saved.', { exact: false }).waitFor();
  const n = (await saved()).nodes.find((x) => x.id === 'implement');
  assert.deepEqual([n.model, n.effort, n.skills], ['', 'high', ['review']]);
});

await check('a step’s advanced settings: extra instructions, a blocked tool, a turn limit and a subagent are saved and shown again', async () => {
  await page.locator('.react-flow__node', { hasText: 'Implement' }).click();
  await page.getByRole('button', { name: 'Advanced', exact: true }).click();
  await page.getByLabel('Extra instructions', { exact: false }).fill('Write short commit messages.');
  await page.getByRole('button', { name: 'Add blocked tool' }).click();
  await page.getByPlaceholder('Find a blocked tool').fill('WebSearch');
  await page.getByRole('option', { name: 'WebSearch' }).click();
  await page.getByLabel('Turn limit', { exact: false }).fill('25');
  await page.getByRole('button', { name: 'Add subagent' }).click();
  await page.locator('#sub-0-name').fill('tester');
  await page.locator('#sub-0-description').fill('Runs the tests');
  await page.locator('#sub-0-prompt').fill('Run npm test and say what failed.');
  await page.locator('#sub-0-model').click();
  await page.getByRole('option', { name: 'haiku' }).click();
  await page.screenshot({ path: `${SHOTS}/workflow-advanced.png`, fullPage: true });
  await page.waitForTimeout(600);
  await bar.getByRole('button', { name: 'Save workflow' }).click();
  await bar.getByText('Saved.', { exact: false }).waitFor();
  const n = (await saved()).nodes.find((x) => x.id === 'implement');
  assert.deepEqual([n.system, n.block, n.turns, n.agents], ['Write short commit messages.', ['WebSearch'], 25, [{ name: 'tester', description: 'Runs the tests', prompt: 'Run npm test and say what failed.', tools: [], model: 'haiku' }]]);
  // a blocked Homebot tool is refused with the reason
  const r = await post('/agents/api/tasks/workflows', { workflow: { ...(await saved()), nodes: (await saved()).nodes.map((x) => (x.id === 'implement' ? { ...x, block: ['mcp__homebot__ticket_report'] } : x)) } });
  assert.equal(r.status, 400); assert.match(r.error, /cannot be blocked/);
  await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
  await page.locator('.react-flow__node', { hasText: 'Implement' }).click();
  await page.getByRole('button', { name: 'Hide advanced (4 set)' }).waitFor();
  assert.equal(await page.getByLabel('Extra instructions', { exact: false }).inputValue(), 'Write short commit messages.');
  await page.getByRole('button', { name: 'Remove blocked tool WebSearch' }).waitFor();
});

await check('the chat beside the graph changes the draft, sees what you changed by hand, and Undo and Save are yours', async () => {
  const chat = page.getByRole('region', { name: 'Workflow chat' });
  await page.getByLabel('Name', { exact: true }).fill('My factory');
  await chat.getByRole('textbox', { name: 'Message' }).fill('Add a security check after review');
  await chat.getByRole('button', { name: 'Send' }).click();
  await chat.getByText('I added a security check after Review', { exact: false }).waitFor({ timeout: 15_000 });
  await bar.getByText('added Security check', { exact: false }).waitFor();
  await page.locator('.react-flow__node', { hasText: 'Security check' }).waitFor();
  assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'My factory');
  await page.screenshot({ path: `${SHOTS}/workflow-chat.png` });
  assert.equal((await saved()).nodes.length, 4);
  await bar.getByRole('button', { name: 'Undo' }).click();
  await page.locator('.react-flow__node', { hasText: 'Security check' }).waitFor({ state: 'detached' });
  await chat.getByRole('textbox', { name: 'Message' }).fill('security again');
  await chat.getByRole('button', { name: 'Send' }).click();
  await page.locator('.react-flow__node', { hasText: 'Security check' }).waitFor({ timeout: 15_000 });
  await bar.getByRole('button', { name: 'Save workflow' }).click();
  await bar.getByText('Saved.', { exact: false }).waitFor();
  const w = await saved();
  assert.deepEqual([w.name, w.nodes.length, w.nodes.at(-1).back], ['My factory', 5, 'implement']);
  const ws = await post('/agents/api/workspace');
  assert.ok(!ws.sessions.some((s) => s.workflow), 'its chat is not in the chat lists');
});

await check('a copy is a workflow of its own, and a draft is still there after a reload', async () => {
  await page.getByRole('button', { name: 'Save as new' }).click();
  await bar.getByText('not saved yet', { exact: false }).waitFor();
  await page.waitForTimeout(700);
  await bar.getByRole('button', { name: 'Save workflow' }).click();
  await bar.getByText('Saved.', { exact: false }).waitFor();
  assert.ok((await post('/agents/api/tasks')).workflows.some((w) => w.name === 'My factory (copy)'));
  await page.getByRole('button', { name: 'Remove workflow' }).click();
  await page.waitForFunction(() => document.querySelector('#wf-name')?.value === 'My factory');
  await page.getByLabel('Name', { exact: true }).fill('Half done');
  await page.waitForTimeout(800);
  await page.reload();
  await page.getByRole('button', { name: 'Board', exact: true }).first().click();
  await page.getByRole('button', { name: 'Workflows' }).click();
  await page.waitForFunction(() => document.querySelector('#wf-name')?.value === 'Half done');
  await bar.getByRole('button', { name: 'Discard' }).click();
  await page.waitForFunction(() => document.querySelector('#wf-name')?.value === 'My factory');
});

await check('what you typed in the workflow chat is still there after going to the board and back', async () => {
  const box = page.getByRole('region', { name: 'Workflow chat' }).getByRole('textbox', { name: 'Message' });
  await box.fill('not sent yet');
  await page.getByRole('button', { name: 'Back to the board' }).click();
  await board.waitFor();
  await page.getByRole('button', { name: 'Workflows' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((t) => t.value === 'not sent yet'));
  await box.fill('');
});

// Tickets by chat, at either size: Talk it through fills the form and Add creates it; /ticket in a chat asks first, and Create makes it
async function talkItThrough(p, phone) {
  await post('/agents/api/ticket-draft', { drop: true }); // what an earlier failed check left
  await p.getByRole('button', { name: 'New ticket' }).click();
  await p.getByRole('button', { name: 'Talk it through' }).click();
  const chat = p.getByRole('region', { name: 'Ticket chat' });
  await chat.getByRole('textbox', { name: 'Message' }).fill('I want dark mode');
  await chat.getByRole('button', { name: 'Send' }).click();
  await chat.getByText('Who is it for', { exact: false }).waitFor({ timeout: 15_000 });
  await chat.getByRole('textbox', { name: 'Message' }).fill('It is for everyone using the board');
  await chat.getByRole('button', { name: 'Send' }).click();
  await chat.getByText('I filled in the form', { exact: false }).waitFor({ timeout: 15_000 });
  if (phone) await p.getByRole('tab', { name: /^Form/ }).click();
  await p.waitForFunction(() => document.querySelector('#tk-title')?.value === 'Dark mode for the board');
  await p.locator('.ticket-draft').getByText('filled in the form', { exact: false }).waitFor();
  assert.match(await p.locator('#tk-text').inputValue(), /every column reads well/);
  await moreOptions(p);
  assert.equal(await p.locator('#tk-labels').inputValue(), 'ui');
  const ws = await post('/agents/api/workspace');
  assert.ok(!ws.sessions.some((s) => s.newTicket) && ws.steps.some((s) => s.newTicket), 'its chat is not in the chat lists');
  assert.ok(!(await post('/agents/api/chats')).chats.some((c) => /dark mode/i.test(c.title)), 'nor in the history');
  assert.ok(!(await post('/agents/api/tasks')).tasks.some((t) => t.title === 'Dark mode for the board'), 'nothing is created by the chat');
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing spills sideways');
  await p.screenshot({ path: `${SHOTS}/ticket-chat${phone ? '-phone' : ''}.png` });
}
async function addIt(p) {
  await p.getByRole('button', { name: 'Keep for later' }).click();
  await p.getByRole('heading', { name: 'Dark mode for the board' }).waitFor();
  const t = (await post('/agents/api/tasks')).tasks.find((x) => x.title === 'Dark mode for the board');
  assert.deepEqual([t.points, t.priority, t.labels, t.author], [3, 'high', ['ui'], 'you']);
  assert.equal((await post('/agents/api/ticket-draft')).session, '', 'Add clears the draft and closes its chat');
  await post(`/agents/api/tasks/${t.id}/remove`, {});
}
async function ticketCommand(p, phone) {
  const { session } = await post('/agents/api/sessions', { provider: 'claude', cwd: REPO, project: 'board' });
  await p.goto(`${BASE}/?s=${session.id}`);
  await p.getByRole('textbox', { name: 'Message' }).fill('/ticket');
  await p.getByRole('button', { name: 'Send' }).click();
  const card = p.getByRole('group', { name: 'Create this ticket?' });
  await card.getByText('Story: Export the report as CSV').waitFor({ timeout: 15_000 });
  const detail = await card.locator('pre').innerText(); // the workflow was renamed by an earlier check
  for (const part of ['Priority: medium', 'Labels: report', '(its type’s)', 'Waits in the Backlog']) assert.ok(detail.includes(part), part);
  await p.screenshot({ path: `${SHOTS}/ticket-command${phone ? '-phone' : ''}.png` });
  assert.equal(await card.getByRole('button', { name: 'Allow' }).count(), 0);
  await card.getByRole('button', { name: 'Create' }).click();
  await p.getByText('Created #', { exact: false }).last().waitFor({ timeout: 10_000 });
  const t = (await post('/agents/api/tasks')).tasks.find((x) => x.title === 'Export the report as CSV');
  assert.deepEqual([t.author, t.column, t.labels], ['ai', 'backlog', ['report']]);
  await post(`/agents/api/tasks/${t.id}/remove`, {});
  await post(`/agents/api/sessions/${session.id}/close`, {});
  // a chat outside every project has no board
  const loose = (await post('/agents/api/sessions', { provider: 'claude', cwd: STAGE })).session;
  await p.goto(`${BASE}/?s=${loose.id}`);
  await p.getByRole('textbox', { name: 'Message' }).fill('/ticket');
  await p.getByRole('button', { name: 'Send' }).click();
  await p.getByText('This chat is not in a project', { exact: false }).waitFor();
  assert.equal(await p.getByRole('textbox', { name: 'Message' }).inputValue(), '/ticket', 'nothing was sent');
  await post(`/agents/api/sessions/${loose.id}/close`, {});
}

await check('Talk it through: the chat asks, fills the form as a draft, both stay after a reload, and Add creates it', async () => {
  await page.getByRole('button', { name: 'Back to the board' }).click();
  await talkItThrough(page, false);
  await page.reload();
  await page.getByRole('button', { name: 'Board', exact: true }).first().click();
  await page.getByRole('button', { name: 'New ticket' }).click();
  await page.waitForFunction(() => document.querySelector('#tk-title')?.value === 'Dark mode for the board');
  await page.getByRole('region', { name: 'Ticket chat' }).getByText('I filled in the form', { exact: false }).waitFor();
  await addIt(page);
});

await check('in a chat, /ticket shows the whole ticket, and Create makes it', () => ticketCommand(page, false));

await check('memory and rules: the project CLAUDE.md can be created and edited, and a folder nobody uses is refused', async () => {
  await page.goto(`${BASE}/?memory=${encodeURIComponent(REPO)}`);
  await page.getByRole('button', { name: /Project CLAUDE\.md/ }).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByLabel('Edit Project CLAUDE.md').fill('# Rules\n\nRun the tests before committing.\n');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByLabel('Edit Project CLAUDE.md').waitFor({ state: 'detached' }); // saved
  await page.getByText('Run the tests before committing.').waitFor();
  assert.equal(readFileSync(`${REPO}/CLAUDE.md`, 'utf8'), '# Rules\n\nRun the tests before committing.\n');
  assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes('Run the tests before committing'), 'no rules text in localStorage');
  await page.screenshot({ path: `${SHOTS}/memory-edit.png` });
  assert.equal((await post('/agents/api/memory', { cwd: '/etc', rule: 'project', body: 'x' })).status, 404);
  assert.equal((await post('/agents/api/memory', { cwd: REPO, file: '../../x.md', body: 'x' })).status, 400);
});

await check('the phone has a Board tab listing every status, with headings that fold and stay folded', async () => {
  const phone = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' })).newPage();
  phone.on('pageerror', (e) => errors.push(e.message));
  await phone.goto(BASE);
  await phone.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
  await phone.goto(`${BASE}/?tab=board`);
  await phone.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name: 'Board', exact: true }).waitFor();
  const list = phone.getByRole('region', { name: 'Board' });
  const heading = (name) => list.getByRole('button', { name: new RegExp(`^${name} \\d`) });
  await list.getByText('Sign in with Google').waitFor();
  assert.equal(await phone.getByRole('combobox', { name: 'Column' }).count(), 0);
  const { board: { columns }, tasks } = await post('/agents/api/tasks');
  assert.deepEqual(await list.locator('.board-column').evaluateAll((all) => all.map((s) => s.getAttribute('aria-label'))), columns.map((c) => c.name));
  for (const c of columns) {
    const h = heading(c.name), here = tasks.filter((t) => !t.nested && t.column === c.id).length;
    assert.match(await h.innerText(), new RegExp(`${c.wip ? `\\d+/${c.wip}` : here}$`), c.name);
    assert.equal(await h.getAttribute('aria-expanded'), 'true');
    assert.ok((await h.boundingBox()).height >= 44, 'a finger fits');
  }
  await phone.screenshot({ path: `${SHOTS}/board-phone.png` });
  const banner = list.locator('.ticket-card', { hasText: 'A coloured banner' });
  await heading('Done').click();
  await banner.waitFor({ state: 'hidden' });
  await phone.reload();
  await heading('Done').waitFor();
  assert.equal(await heading('Done').getAttribute('aria-expanded'), 'false', 'still folded');
  assert.equal(await banner.isVisible(), false);
  await heading('Done').click();
  await banner.waitFor();
  await phone.getByRole('button', { name: 'Board menu' }).click(); await phone.getByRole('menuitem', { name: 'Filter' }).click();
  await phone.getByLabel('Filter tickets').fill('no such ticket');
  await list.getByText('No tickets match “no such ticket”').waitFor();
  await list.getByRole('button', { name: 'Clear filter' }).click();
  await heading('Done').waitFor();
  // a real finger dragging sideways across the list still goes to the next tab
  const touch = await phone.context().newCDPSession(phone);
  const at = async (type, x) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: 420 }] });
  await at('touchStart', 340);
  for (let x = 310; x >= 40; x -= 30) { await at('touchMove', x); await phone.waitForTimeout(16); }
  await at('touchEnd');
  await phone.waitForURL(/tab=apps/);
  await phone.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name: 'Board', exact: true }).click();
  await phone.locator('.ticket-card', { hasText: 'A coloured banner' }).click();
  await phone.locator('.ticket-inside').getByRole('button', { name: 'Open chat' }).first().click();
  await phone.getByText('Done with my part.').waitFor();
  await phone.getByRole('button', { name: 'Back', exact: true }).click();
  await phone.getByRole('heading', { name: 'A coloured banner' }).waitFor();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing spills sideways');
  await phone.screenshot({ path: `${SHOTS}/board-ticket-phone.png` });
  const node = (name) => phone.getByRole('group', { name: 'Live view of the run' }).getByRole('button', { name }).boundingBox();
  assert.ok((await node(/Review/)).y > (await node(/Plan/)).y, 'top to bottom on a phone');
  await phone.getByRole('button', { name: 'Back to the board' }).click();
  await phone.getByRole('button', { name: 'Board menu' }).click(); await phone.getByRole('menuitem', { name: 'Workflows' }).click();
  await phone.locator('.react-flow__node', { hasText: 'Review' }).first().waitFor();
  await phone.screenshot({ path: `${SHOTS}/workflow-phone.png` });
  // the graph: the same buttons; one finger scrolls past it, also from a step, until it is zoomed in (a phone places the steps itself, top to bottom)
  const flow = phone.locator('.workflow-graph');
  assert.deepEqual(await buttons(flow), ['Zoom In', 'Zoom Out', 'Fit', 'Full view']);
  assert.equal(await phone.getByRole('separator', { name: 'Graph height' }).count(), 0);
  const cdp = await phone.context().newCDPSession(phone);
  const swipe = async (x, y, dx, dy) => {
    const at = (type, i) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: i === undefined ? [] : [{ x: x + (dx * i) / 8, y: y + (dy * i) / 8 }] });
    await at('touchStart', 0);
    for (let i = 1; i <= 8; i++) { await at('touchMove', i); await phone.waitForTimeout(16); }
    await at('touchEnd');
    await phone.waitForTimeout(800);
  };
  await flow.locator('.react-flow__node[data-id="review"]').tap(); // its form makes the page long enough to scroll
  await phone.locator('#step-name').waitFor();
  await flow.scrollIntoViewIfNeeded();
  await phone.waitForTimeout(500);
  const top = await flow.boundingBox(), was = await view(flow);
  await swipe(top.x + 20, top.y + 40, 0, -120);
  assert.ok((await flow.boundingBox()).y < top.y - 40, 'the page scrolled');
  assert.deepEqual(await view(flow), was);
  await flow.scrollIntoViewIfNeeded();
  const card = flow.locator('.react-flow__node[data-id="implement"]'), here = await card.boundingBox(), frame = await flow.boundingBox();
  await swipe(here.x + here.width / 2, here.y + here.height / 2, 0, 40);
  assert.ok(Math.abs((await card.boundingBox()).y - (await flow.boundingBox()).y - (here.y - frame.y)) <= 1, 'the step keeps its place');
  assert.equal(await phone.locator('.workflow-draft').getByRole('button', { name: 'Discard' }).count(), 0, 'nothing was changed');
  await flow.scrollIntoViewIfNeeded();
  const now = await flow.boundingBox();
  await flow.getByRole('button', { name: 'Zoom In' }).tap();
  await phone.waitForTimeout(500);
  const zoomed = await view(flow);
  await swipe(now.x + 15, now.y + 30, 0, 80);
  assert.ok((await view(flow)).y > zoomed.y + 30, 'zoomed in, a finger moves the graph');
  await flow.getByRole('button', { name: 'Full view' }).tap();
  const full = phone.getByRole('dialog');
  await full.locator('.react-flow__node[data-id="review"]').tap();
  await full.locator('#step-name').waitFor();
  await phone.screenshot({ path: `${SHOTS}/workflow-full-phone.png` });
  await full.getByRole('button', { name: 'Close' }).tap();
  await full.waitFor({ state: 'detached' });
  // the step form and its advanced settings on the phone
  await flow.getByRole('button', { name: 'Fit', exact: true }).tap(); // it was zoomed and moved: the step may be under the buttons
  await phone.waitForTimeout(500);
  await phone.locator('.react-flow__node', { hasText: 'Review' }).first().click();
  await phone.getByRole('button', { name: 'Advanced', exact: true }).click();
  await phone.getByLabel('Extra instructions', { exact: false }).fill('Check the phone layout too.');
  await phone.getByText('Load my own settings and hooks').click();
  await phone.getByText('Only the MCP servers I pick', { exact: false }).click();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the advanced settings do not spill sideways');
  await phone.screenshot({ path: `${SHOTS}/workflow-advanced-phone.png`, fullPage: true });
  await phone.waitForTimeout(600);
  await phone.locator('.workflow-draft').getByRole('button', { name: 'Save workflow' }).click();
  await phone.locator('.workflow-draft').getByText('Saved.', { exact: false }).waitFor();
  const r = (await post('/agents/api/tasks')).workflows.find((w) => w.name === 'My factory').nodes.find((x) => x.id === 'review');
  assert.deepEqual([r.system, r.ownSettings, r.mcp], ['Check the phone layout too.', false, []]);
  await phone.getByRole('tab', { name: 'Chat' }).click();
  await phone.getByText('I added a security check after Review', { exact: false }).first().waitFor();
  assert.ok(await phone.getByRole('textbox', { name: 'Message' }).isVisible());
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the workflow does not spill sideways');
  await phone.screenshot({ path: `${SHOTS}/workflow-chat-phone.png` });
  await phone.getByRole('textbox', { name: 'Message' }).fill('typed on the phone');
  await phone.reload(); // the address keeps the screen
  await phone.getByRole('tab', { name: 'Chat' }).click();
  await phone.waitForFunction(() => [...document.querySelectorAll('textarea')].some((t) => t.value === 'typed on the phone'));
  await phone.getByRole('textbox', { name: 'Message' }).fill('');
  await phone.getByRole('button', { name: 'Back to the board' }).click();
  await pickWorkflow(phone);
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the form does not spill sideways');
  await phone.screenshot({ path: `${SHOTS}/board-new-workflow-phone.png` });
});

await check('phone: the git bar of a step\'s chat merges its open pull request', async () => {
  rmSync(`${STAGE}/gh-merged`, { force: true }); // GitHub has a fresh one open
  const phone = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' })).newPage();
  phone.on('pageerror', (e) => errors.push(e.message));
  await phone.goto(BASE);
  await phone.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
  await phone.goto(`${BASE}/?tab=board`);
  await phone.locator('.ticket-card', { hasText: 'A coloured banner' }).click();
  await phone.getByRole('group', { name: 'Live view of the run' }).getByRole('button', { name: /Review/ }).click(); // in the ticket's folder: a sub-ticket's goes once its work is joined
  await phone.getByRole('button', { name: 'Chat options' }).click();
  await phone.getByRole('menuitem', { name: 'Branch, commits and push' }).click();
  const bar = phone.locator('.git-bar');
  await bar.getByRole('button', { name: 'Merge', exact: true }).click({ timeout: 15_000 });
  const dialog = await mergeDialog(phone, { remove: false });
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the dialog does not spill sideways');
  await phone.screenshot({ path: `${SHOTS}/merge-dialog-phone.png` });
  await dialog.getByRole('button', { name: 'Squash and merge into main' }).click();
  await bar.getByText('PR #12 merged').waitFor({ timeout: 8000 });
  assert.equal(ghLog().match(/^api -X DELETE/gm).length, 1, 'the branch is kept this time');
});

await check('on the phone: Talk it through is a Chat tab beside the Form, Add creates it, and /ticket asks first', async () => {
  const phone = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' })).newPage();
  phone.setDefaultTimeout(5000);
  phone.on('pageerror', (e) => errors.push(e.message));
  await phone.goto(BASE);
  await phone.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
  await phone.goto(`${BASE}/?tab=board`);
  await talkItThrough(phone, true);
  await addIt(phone);
  await ticketCommand(phone, true);
});

// Pipelines: a project of its own, with a real origin for "Run now" to take merged main from
const PIPE = `${STAGE}/docs/pipe-repo`;
rmSync(PIPE, { recursive: true, force: true }); rmSync(`${PIPE}.git`, { recursive: true, force: true });
execFileSync('git', ['clone', '-q', '--bare', REPO, `${PIPE}.git`]);
execFileSync('git', ['clone', '-q', `${PIPE}.git`, PIPE]);
// merging is offered only for the folder's own repository (or the one it was forked from): the one the stand-in gh names
execFileSync('git', ['-C', PIPE, 'remote', 'add', 'upstream', 'https://github.com/example/board-repo.git']);
for (const [k, v] of [['user.name', 't'], ['user.email', 't@t']]) execFileSync('git', ['-C', PIPE, 'config', k, v]); // the parts commit and are joined as in a project of your own
await post('/agents/api/projects', { projects: [{ id: 'board', label: 'Board repo', cwd: REPO }, { id: 'pipe', label: 'Pipe repo', cwd: PIPE, test: 'echo tests ran' }] });
const pipeline = async () => (await post('/agents/api/pipelines?project=pipe'));
const names = async () => (await pipeline()).steps.map((s) => `${s.group}:${s.name}`);
const openPipelines = async (p) => {
  const menu = p.getByRole('button', { name: 'Board menu' });
  await menu.or(p.getByRole('button', { name: 'Pipelines' })).first().waitFor();
  if (await menu.count()) { await menu.click(); await p.getByRole('menuitem', { name: 'Pipelines' }).click(); } else await p.getByRole('button', { name: 'Pipelines' }).click();
  await p.locator('#pl-project').click();
  await p.getByRole('option', { name: 'Pipe repo', exact: true }).click();
};

await check('a pipeline is made, reordered by keyboard, saved, run by hand and kept from being lost', async () => {
  await post('/agents/api/pipelines', { project: 'pipe', steps: [] });
  await page.goto(BASE);
  await page.getByRole('button', { name: 'Board', exact: true }).first().click();
  await openPipelines(page);
  const checks = page.getByRole('region', { name: 'Build and test' }), deploys = page.getByRole('region', { name: 'Deploy (after your OK)' });
  await page.getByRole('button', { name: /Add its test command, echo tests ran/ }).click();
  await checks.getByRole('button', { name: 'Add a build or test step' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText(/give every step a name/i).waitFor(); // the service's own words, beside Save
  const added = checks.locator('.pipeline-step').nth(1);
  await added.getByLabel('Name').fill('Ship');
  await added.getByLabel('Command').fill('echo shipped');
  await added.getByRole('button', { name: 'Move Ship up' }).focus();
  await page.keyboard.press('Enter');
  assert.equal(await checks.locator('.pipeline-step').first().getByLabel('Name').inputValue(), 'Ship');
  await checks.getByRole('button', { name: 'Move Ship to Deploy (after your OK)' }).focus();
  await page.keyboard.press('Space');
  await deploys.getByText('This restarts Homebot').click();
  assert.equal(await page.getByRole('button', { name: 'Run now' }).isDisabled(), true, 'only what is saved runs');
  // leaving asks first; saying no keeps the steps
  await page.getByRole('button', { name: 'Workflows' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stay' }).click();
  assert.equal(await deploys.getByLabel('Name').inputValue(), 'Ship');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Saved.', { exact: true }).waitFor();
  assert.deepEqual(await names(), ['check:Tests', 'deploy:Ship']);
  assert.equal((await pipeline()).steps[1].restarts, true);
  await page.getByRole('button', { name: 'Run now' }).click();
  const run = page.getByRole('region', { name: 'Last runs' }).locator('.pipeline-run').first();
  await run.getByText('Waiting for your OK').waitFor({ timeout: 20_000 });
  assert.match(await run.innerText(), /[0-9a-f]{7}[\s\S]*\d/);
  assert.equal(await page.getByRole('button', { name: 'Run now' }).isEnabled(), true);
  await page.screenshot({ path: `${SHOTS}/pipelines.png`, fullPage: true });
  // the row opens the run; a notice about a run no ticket started links straight to it
  await run.getByRole('button', { expanded: false }).click();
  await run.getByRole('group', { name: 'Pipeline run' }).getByRole('button', { name: /^Started by you, Done/ }).waitFor();
  await page.goto(`${BASE}/?s=${(await pipeline()).runs[0].id}`);
  await page.locator('.run-view').getByRole('button', { name: 'Deploy…' }).waitFor();
});

await check('on the phone, by touch: a step is added, moved, saved and removed', async () => {
  const phone = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'light' })).newPage();
  phone.setDefaultTimeout(5000);
  phone.on('pageerror', (e) => errors.push(e.message));
  await phone.goto(BASE);
  await phone.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
  await phone.goto(`${BASE}/?tab=board`);
  await openPipelines(phone);
  await phone.getByRole('button', { name: /^Edit pipeline/ }).tap(); // folded once there are steps
  const checks = phone.getByRole('region', { name: 'Build and test' });
  await checks.getByRole('button', { name: 'Add a build or test step' }).tap();
  const added = checks.locator('.pipeline-step').nth(1);
  await added.getByLabel('Name').fill('Lint');
  await added.getByLabel('Command').fill('echo lint');
  await checks.getByRole('button', { name: 'Move Lint up' }).tap();
  await phone.getByRole('button', { name: 'Save', exact: true }).tap();
  await phone.getByText('Saved.', { exact: true }).waitFor();
  assert.deepEqual(await names(), ['check:Lint', 'check:Tests', 'deploy:Ship']);
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing spills sideways');
  await phone.screenshot({ path: `${SHOTS}/pipelines-phone.png`, fullPage: true });
  await phone.evaluate(() => { document.documentElement.classList.remove('dark'); document.documentElement.classList.add('light'); });
  await phone.waitForTimeout(600); // the colours fade over
  await phone.screenshot({ path: `${SHOTS}/pipelines-phone-light.png` });
  for (const name of ['Lint', 'Tests', 'Ship']) await phone.getByRole('button', { name: `Remove ${name}` }).tap();
  await phone.getByRole('button', { name: 'Save', exact: true }).tap();
  await phone.getByRole('button', { name: /Add its test command/ }).waitFor();
  // the button shows as soon as the list is empty, before it is saved, and an empty pipeline says nothing when it is
  for (let i = 0; i < 50 && (await names()).length; i++) await phone.waitForTimeout(100);
  assert.deepEqual(await names(), []);
});

// a ticket of the pipe project, run to its pull request and merged from the ticket; each gets a pull request of its own
let number = Math.floor(Date.now() / 1000) % 1_000_000; // the stage remembers which pull requests have had their run
async function mergeTicket() {
  writeFileSync(`${STAGE}/gh-number`, String(++number));
  rmSync(`${STAGE}/gh-merged`, { force: true });
  const column = (await post('/agents/api/tasks')).board.columns.find((c) => c.role === 'work').id;
  const t = (await post('/agents/api/tasks', { project: 'pipe', type: 'story', title: 'A coloured banner', column })).task;
  await page.goto(`${BASE}/?s=${t.id}`);
  const form = page.locator('.ticket-questions');
  await form.getByRole('button', { name: 'Green' }).click({ timeout: 20_000 });
  await form.getByLabel('What should it say?').fill('Hello');
  await form.getByRole('button', { name: 'Send answers' }).click();
  await page.getByRole('button', { name: 'Merge', exact: true }).click({ timeout: 40_000 });
  const dialog = page.getByRole('alertdialog');
  await dialog.getByText('Merging starts the pipeline of Pipe repo', { exact: false }).waitFor({ timeout: 10_000 });
  await dialog.getByRole('button', { name: 'Squash and merge into main' }).click();
  return { t, run: page.locator('.ticket-pipeline') };
}
const ship = (command) => post('/agents/api/pipelines', { project: 'pipe', steps: [{ id: 'test', name: 'Tests', command, group: 'check' }, { id: 'ship', name: 'Ship', command: 'echo shipped', group: 'deploy' }] });
const phonePage = async (scheme) => {
  const phone = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: scheme })).newPage();
  phone.setDefaultTimeout(8000);
  phone.on('pageerror', (e) => errors.push(e.message));
  await phone.goto(BASE);
  await phone.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
  return phone;
};

await check('from Merge: built and tested, waiting for your OK, the OK by keyboard, deployed, with its logs', async () => {
  await ship('echo tests ran');
  const { t, run } = await mergeTicket();
  await run.getByRole('status').getByText('Waiting for your OK').waitFor({ timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/run-waiting.png`, fullPage: true });
  const phone = await phonePage('light');
  await phone.goto(`${BASE}/?tab=board&ticket=${t.id}`);
  await phone.locator('.ticket-pipeline').getByRole('button', { name: 'Deploy…' }).tap();
  await phone.getByRole('alertdialog').getByRole('button', { name: 'Deploy Pipe repo' }).waitFor();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the dialog does not spill sideways');
  await phone.screenshot({ path: `${SHOTS}/deploy-dialog-phone.png` });
  await phone.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).tap();
  await phone.getByRole('alertdialog').waitFor({ state: 'detached' });
  await phone.evaluate(() => { document.documentElement.classList.remove('dark'); document.documentElement.classList.add('light'); });
  await phone.locator('.ticket-pipeline').evaluate((e) => e.scrollIntoView());
  await phone.waitForTimeout(600); // the colours fade over
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the run does not spill sideways');
  await phone.screenshot({ path: `${SHOTS}/run-phone-light.png` });
  await run.getByRole('button', { name: /^Your OK, Needs you/ }).focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('heading', { name: 'Deploy Pipe repo?' }).waitFor();
  await dialog.getByRole('link', { name: `#${t.n} A coloured banner` }).waitFor();
  await dialog.getByText('echo shipped').waitFor();
  await page.screenshot({ path: `${SHOTS}/deploy-dialog.png` });
  await dialog.getByRole('button', { name: 'Deploy Pipe repo' }).click();
  await run.getByRole('status').getByText('Deployed').waitFor({ timeout: 30_000 });
  assert.equal(await run.getByRole('log').count(), 0, 'logs start closed');
  await run.getByRole('button', { name: /^Ship, Done/ }).click();
  await run.getByRole('log', { name: 'Log of Ship' }).getByText('shipped').waitFor();
  await page.screenshot({ path: `${SHOTS}/run-deployed.png`, fullPage: true });
  await page.getByRole('button', { name: 'Back to the board' }).click();
  await board.locator('.ticket-card', { has: page.getByText(`#${t.n}`) }).locator('.card-run').getByText('Deployed').waitFor({ timeout: 8000 });
});

const theme = async (p, name) => { await p.evaluate((n) => { document.documentElement.classList.remove('dark', 'light'); document.documentElement.classList.add(n); }, name); await p.waitForTimeout(600); }; // the colours fade over
const fits = async (p) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing spills sideways');

await check('end to end: two parts of an epic build at once, the third waits; one branch, merged, tested, your OK, deployed', async () => {
  const parts = 'test -f part-one.txt && test -f part-two.txt && test -f part-three.txt';
  await post('/agents/api/pipelines', { project: 'pipe', steps: [{ id: 'test', name: 'Tests', command: `${parts} && echo all parts there`, group: 'check' }, { id: 'ship', name: 'Ship', command: 'cat part-*.txt', group: 'deploy' }] });
  writeFileSync(`${STAGE}/gh-number`, String(++number));
  rmSync(`${STAGE}/gh-merged`, { force: true });
  const column = (await post('/agents/api/tasks')).board.columns.find((c) => c.role === 'work').id;
  const epic = (await post('/agents/api/tasks', { project: 'pipe', type: 'epic', title: 'Three parts built in parallel', column })).task;
  const phone = await phonePage('dark');
  await phone.goto(`${BASE}/?tab=board&ticket=${epic.id}`);
  await page.goto(`${BASE}/?s=${epic.id}`);
  const view = page.getByRole('group', { name: 'Live view of the run' });
  const node = (name) => view.getByRole('button', { name });
  // both at the same moment (the second may show one refresh after the first)
  await page.waitForFunction(() => ['Part one, Working', 'Part two, Working'].every((x) => [...document.querySelectorAll('.live-node')].some((n) => n.getAttribute('aria-label').includes(x))), null, { timeout: 30_000 });
  await node(/Part three, Waiting/).waitFor({ timeout: 3000 });
  const progress = page.getByRole('progressbar', { name: 'Done inside' }).first();
  assert.equal(await progress.getAttribute('aria-valuetext'), '0 of 13 points');
  for (const scheme of ['light', 'dark']) {
    await theme(page, scheme); await view.locator(`.react-flow.${scheme}`).waitFor(); await page.screenshot({ path: `${SHOTS}/parallel-${scheme}.png` });
    await theme(phone, scheme); await fits(phone); await phone.screenshot({ path: `${SHOTS}/parallel-phone-${scheme}.png`, fullPage: true });
  }
  await page.getByRole('button', { name: 'Back to the board' }).click();
  const card = board.locator('.ticket-card', { hasText: 'Three parts built in parallel' });
  await page.waitForFunction(() => [...document.querySelectorAll('.ticket-card')].some((c) => c.textContent.includes('Three parts built') && c.querySelectorAll('.card-agents svg').length === 2));
  await page.waitForTimeout(600); // the pane fades in
  await card.screenshot({ path: `${SHOTS}/parallel-card.png` });
  await card.click();
  await node(/Part one, Working/).click();
  await page.getByRole('region', { name: 'Chat' }).waitFor();
  await page.goBack();
  await node(/Part three, Working/).waitFor({ timeout: 30_000 }); // only now that both are done
  await page.waitForFunction(() => document.querySelector('[role=progressbar]')?.getAttribute('aria-valuetext') === '8 of 13 points');
  await page.getByRole('button', { name: 'Merge', exact: true }).waitFor({ timeout: 60_000 });
  assert.equal(await progress.getAttribute('aria-valuetext'), '13 of 13 points');
  // every part is on the ticket's branch, the one its pull request is for, with no merge commit
  const t = (await post('/agents/api/tasks')).tasks.find((x) => x.id === epic.id);
  const git = (...args) => execFileSync('git', ['-C', t.cwd, ...args], { encoding: 'utf8' }).trim();
  assert.deepEqual(git('log', '--format=%s', 'origin/main..HEAD').split('\n').sort(), ['part one', 'part three', 'part two']);
  assert.equal(git('log', '--merges', '--format=%s', 'origin/main..HEAD'), '');
  git('push', '-q', 'origin', 'HEAD:main'); // what GitHub does on merge; the stand-in gh only says it did
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Squash and merge into main' }).click();
  const run = page.locator('.ticket-pipeline');
  await run.getByRole('status').getByText('Waiting for your OK').waitFor({ timeout: 30_000 });
  await phone.reload();
  for (const scheme of ['light', 'dark']) {
    await theme(page, scheme); await run.screenshot({ path: `${SHOTS}/pipeline-${scheme}.png` });
    await theme(phone, scheme); await phone.locator('.ticket-pipeline').waitFor(); await fits(phone); await phone.locator('.ticket-pipeline').screenshot({ path: `${SHOTS}/pipeline-phone-${scheme}.png` });
  }
  await run.getByRole('button', { name: 'Deploy…' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Deploy Pipe repo' }).click();
  await run.getByRole('status').getByText('Deployed').waitFor({ timeout: 30_000 });
  await run.getByRole('button', { name: /^Ship, Done/ }).click();
  await run.getByRole('log', { name: 'Log of Ship' }).getByText('part three').waitFor();
  await page.screenshot({ path: `${SHOTS}/parallel-deployed.png`, fullPage: true });
});

await check('a failing test: the end of its log shows at once, nothing is deployed, and it can be run again', async () => {
  await ship('echo the banner is broken; exit 1');
  const { run } = await mergeTicket();
  await run.getByRole('status').getByText('Failed').waitFor({ timeout: 30_000 });
  await run.getByRole('log', { name: 'Log of Tests' }).getByText('the banner is broken').waitFor();
  assert.equal(await run.getByRole('button', { name: 'Deploy…' }).count(), 0);
  assert.ok((await post('/agents/api/notices?after=0')).notices.some((n) => /^Build failed: #\d+ A coloured banner/.test(n.title)), 'you are told');
  await page.screenshot({ path: `${SHOTS}/run-failed.png`, fullPage: true });
  await ship('echo fixed');
  await run.getByRole('button', { name: 'Run again' }).click();
  await run.getByRole('status').getByText('Waiting for your OK').waitFor({ timeout: 30_000 });
});
rmSync(`${STAGE}/gh-number`, { force: true });
await post('/agents/api/pipelines', { project: 'pipe', steps: [] });

for (const t of (await post('/agents/api/tasks')).tasks) { if (t.state === 'running') await post(`/agents/api/tasks/${t.id}/stop`, {}); if (!t.nested) await post(`/agents/api/tasks/${t.id}/remove`, {}); }
await post('/agents/api/tasks/workflows', { workflow: original });
rmSync(`${REPO}-worktrees`, { recursive: true, force: true });
await stopRuns();
rmSync(PIPE, { recursive: true, force: true }); rmSync(`${PIPE}.git`, { recursive: true, force: true }); rmSync(`${PIPE}-worktrees`, { recursive: true, force: true });
// the address says which screen of the Board and which project: the list, the marked rows, the page and the address agree
const search = (q) => page.waitForFunction((want) => location.search === want, q);
const list = page.locator('[data-sidebar="sidebar"] [data-sidebar="content"]');
const row = (name) => list.getByRole('button', { name, exact: true });
const marked = async (...want) => { await page.waitForFunction((w) => [...document.querySelectorAll('[data-sidebar="content"] [aria-current="page"]')].map((e) => e.textContent).join('|') === w, want.join('|')); };
const SCREENS = [['workflows', 'Workflows', () => page.locator('.workflow-graph').first()], ['pipelines', 'Pipelines', () => page.locator('.pipelines')],
  ['settings', 'Board settings', () => page.getByText('Story point scale')], ['new', 'Board', () => page.getByLabel('Title')]];

await post('/agents/api/tasks', { project: 'board', type: 'epic', title: 'Listed epic' }); // the checks above removed theirs
await check('every Board screen works by link, reload and Back; Back stays on the Board', async () => {
  for (const [view, label, shown] of SCREENS) {
    await page.goto(`${BASE}/?app=_tasks&view=${view}`);
    await shown().waitFor(); await marked(label, 'All projects');
    await page.reload();
    await shown().waitFor(); await marked(label, 'All projects');
    await page.goBack();
    await search('?app=_tasks'); await marked('Board', 'All projects');
    await board.getByRole('region', { name: 'Backlog' }).waitFor();
  }
  await page.goto(BASE);
  await page.getByRole('button', { name: 'Board', exact: true }).first().click();
  await row('Workflows').click(); await search('?app=_tasks&view=workflows');
  await row('Pipelines').click(); await search('?app=_tasks&view=pipelines');
  assert.equal(await board.getByRole('button', { name: 'Workflows' }).count(), 0, 'the header does not repeat the list');
  await page.goBack(); await search('?app=_tasks&view=workflows'); await marked('Workflows', 'All projects');
  await page.getByRole('button', { name: 'Back to the board' }).click(); await search('?app=_tasks');
  await page.goBack(); await search('');
});

await check('the project stays through a ticket, New ticket, Board settings and reload; a gone one means All projects', async () => {
  await page.goto(`${BASE}/?app=_tasks`);
  await row('Board repo').click();
  await search('?app=_tasks&bproject=board'); await marked('Board', 'Board repo');
  await board.locator('.ticket-card', { hasText: 'Listed epic' }).click();
  await page.waitForFunction(() => /ticket=/.test(location.search) && /bproject=board/.test(location.search));
  await page.reload();
  await page.getByRole('button', { name: 'Back to the board' }).click();
  await search('?app=_tasks&bproject=board'); await marked('Board', 'Board repo');
  await board.getByRole('button', { name: 'New ticket' }).click();
  await search('?app=_tasks&view=new&bproject=board');
  await page.getByLabel('Title').fill('Kept in its project');
  await page.getByRole('button', { name: 'Keep for later' }).click();
  await page.getByRole('heading', { name: 'Kept in its project' }).waitFor();
  await page.goBack(); // to the board, not to the form that made it
  await search('?app=_tasks&bproject=board');
  await row('Board settings').click();
  await page.getByRole('button', { name: 'Save board' }).click();
  await search('?app=_tasks&bproject=board');
  await page.goForward(); await search('?app=_tasks&view=settings&bproject=board'); // Save went back, it did not add the form again
  await page.goto(`${BASE}/?app=_tasks&bproject=nope`);
  await search('?app=_tasks'); await marked('Board', 'All projects');
  assert.equal(await board.getByRole('alert').count(), 0);
  await row('Board repo').click();
  await search('?app=_tasks&bproject=board');
  await page.getByRole('button', { name: 'Apps', exact: true }).first().click();
  await search('?app=_apps'); // leaving the Board drops its project
});

await check('with the side panel closed, the header has the screens and the project choice', async () => {
  await page.goto(`${BASE}/?app=_tasks`);
  await board.getByRole('region', { name: 'Backlog' }).waitFor();
  await page.keyboard.press('Control+b');
  await board.getByRole('button', { name: 'Workflows' }).waitFor();
  await board.getByRole('combobox', { name: 'Project' }).waitFor();
  await page.keyboard.press('Control+b');
  await board.getByRole('button', { name: 'Workflows' }).waitFor({ state: 'detached' });
});

await browser.close();
if (errors.length) { console.log('page errors:', errors); failed.push('page errors'); }
console.log(failed.length ? `${failed.length} failed` : 'all passed');
process.exit(failed.length ? 1 : 0);
