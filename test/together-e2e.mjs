// The paths that cross features, on both sizes (needs test/stage.sh up): the Graphite look chosen, a finished ticket opened
// from the list, its Changes commented and sent back, then its worktree removed. Each new screen on the way is also looked at
// in both looks, light and dark, with reduced motion. The features themselves are tested by their own suites.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;
const REPO = `${STAGE}/docs/together-repo`;
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args]);
rmSync(REPO, { recursive: true, force: true }); rmSync(`${REPO}-worktrees`, { recursive: true, force: true });
mkdirSync(REPO, { recursive: true });
writeFileSync(`${REPO}/README.md`, '# Together\n');
writeFileSync(`${REPO}/.gitignore`, '.env\n.setup-done\n');
writeFileSync(`${REPO}/.env`, 'PRETEND=1\n');
git(REPO, 'init', '-q', '-b', 'main'); git(REPO, 'add', 'README.md', '.gitignore'); git(REPO, 'commit', '-qm', 'start');
git(REPO, 'remote', 'add', 'origin', 'https://github.com/example/board-repo.git'); // only read by the stand-in gh
const stand = ['gh-head', 'gh-checks', 'gh-review', 'gh-merged'].map((f) => `${STAGE}/${f}`);
const clearGh = () => stand.forEach((f) => rmSync(f, { force: true }));

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.message); console.log(e.stack.split('\n').filter((l) => l.startsWith('    at ')).slice(0, 3).join('\n')); }
};
const post = (page, path, body) => page.evaluate(([p, b]) => fetch(p, { method: b ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) })), [path, body]);
async function open(extra) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, colorScheme: 'dark', ...extra });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  assert.equal((await post(page, '/api/auth/login', { email: 'stage@example.test', password: 'stage-passphrase-0123' })).status, 200);
  await page.reload();
  return page;
}
// the screen as it is, in both looks and both modes, with reduced motion: nothing spills sideways and nothing is still moving
async function every(page, name) {
  const was = await page.evaluate(() => ({ cls: document.documentElement.className, look: document.documentElement.dataset.look || '' }));
  const set = (cls, look) => page.evaluate(([c, l]) => { const el = document.documentElement; el.className = c; if (l) el.dataset.look = l; else delete el.dataset.look; }, [cls, look]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const look of ['', 'graphite']) for (const mode of ['light', 'dark']) {
    await set(`${was.cls.replace(/\b(dark|light)\b/g, '')} ${mode}`, look);
    await page.waitForTimeout(300);
    const got = await page.evaluate(() => ({ spills: document.documentElement.scrollWidth - innerWidth, moving: document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.animationName || a.transitionProperty) }));
    assert.ok(got.spills <= 0, `${name} ${look || 'vscode'} ${mode}: ${got.spills}px spill sideways`);
    assert.deepEqual(got.moving, [], `${name} ${look || 'vscode'} ${mode}: moving with reduced motion`);
    await page.screenshot({ path: `${SHOTS}/together-${name}-${look || 'vscode'}-${mode}.png` });
  }
  await set(was.cls, was.look);
  await page.emulateMedia({ reducedMotion: null });
}

const SIZES = {
  desktop: {
    extra: { viewport: { width: 1440, height: 900 } }, list: '/', projects: '/?new=1', ticket: (id) => `/?s=${id}`,
    async graphite(page) {
      await page.goto(`${BASE}/?set=appearance`);
      await page.getByRole('group', { name: 'Look' }).getByRole('button', { name: 'Graphite' }).click();
    },
    later: async (page) => { await page.getByRole('button', { name: 'Options for Together' }).first().click(); await page.getByRole('menuitem', { name: 'Schedule a message' }).click(); },
    commands: (page) => page.locator('.term-commands').click(),
  },
  phone: {
    extra: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, list: '/?tab=overview', projects: '/?tab=projects', ticket: (id) => `/?tab=board&ticket=${id}`,
    async graphite(page) {
      await page.goto(`${BASE}/?set=appearance`);
      await page.getByRole('group', { name: 'Look' }).getByRole('button', { name: 'Graphite' }).click();
    },
    later: (page) => page.getByRole('button', { name: 'Schedule a message' }).first().click(),
    commands: (page) => page.getByRole('button', { name: 'Quick commands' }).click(),
  },
};

clearGh();
try {
  for (const [size, at] of Object.entries(SIZES)) {
    const page = await open(at.extra);
    const go = async (path) => { await page.goto(BASE + path); await page.addStyleTag({ content: '.notice { display: none !important }' }); }; // "Ticket done" lies over the buttons on a phone
    assert.equal((await post(page, '/agents/api/projects', { projects: [{ id: 'together', label: 'Together', cwd: REPO, copy: '.env', setup: 'echo ok > .setup-done' }] })).status, 200);
    const title = `Cross the parts on ${size}`;
    let built;
    const now = () => post(page, `/agents/api/tasks/${built.id}`);
    const until = async (ok) => { for (let i = 0; i < 300; i++) { const t = await now(); if (ok(t)) return t; await page.waitForTimeout(200); } throw new Error('the ticket never got there'); };

    await check(`${size}: with Graphite chosen, a finished ticket is opened from the Finished list, which clears its bold`, async () => {
      await go('/');
      await at.graphite(page);
      const column = (await post(page, '/agents/api/tasks')).board.columns.find((c) => c.role === 'work').id;
      built = (await post(page, '/agents/api/tasks', { project: 'together', type: 'story', title, column })).task;
      await until((t) => t.steps?.plan.state === 'asking');
      await post(page, `/agents/api/tasks/${built.id}/answer`, { step: 'plan', answers: ['Green', 'Hello'] });
      built = await until((t) => t.state === 'done' && t.pr);
      writeFileSync(`${built.cwd}/sent-${size}.txt`, 'first\n');
      git(built.cwd, 'add', `sent-${size}.txt`); git(built.cwd, 'commit', '-qm', 'sent');
      writeFileSync(`${STAGE}/gh-head`, built.branch);
      writeFileSync(`${STAGE}/gh-review`, JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasPreviousPage: false }, nodes: [] }, latestOpinionatedReviews: { nodes: [] } } } } }));
      await go(at.list);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.look), 'graphite');
      const row = page.getByRole('region', { name: 'Finished' }).locator('.ticket-row', { hasText: title });
      const weight = () => row.getByText(title).evaluate((el) => Number(getComputedStyle(el).fontWeight));
      await row.waitFor({ timeout: 20_000 });
      assert.ok(await weight() >= 600, 'unread is bold');
      await every(page, `list-${size}`);
      await row.getByText(title).click();
      await page.getByRole('heading', { name: title }).waitFor();
      await go(at.list);
      await row.waitFor();
      assert.ok(await weight() < 600, 'opened is not bold');
      await row.getByText(title).click();
    });

    await check(`${size}: from there, Changes takes a line comment and Send back delivers it`, async () => {
      await page.addStyleTag({ content: '.notice { display: none !important }' });
      await page.getByRole('button', { name: 'Changes', exact: true }).click();
      const review = page.locator('.review');
      await review.locator('.review-line', { hasText: 'first' }).click();
      await review.getByRole('textbox', { name: 'Your comment on this line' }).fill(`note from ${size}`);
      await review.getByRole('button', { name: 'Add', exact: true }).click();
      await every(page, `changes-${size}`);
      await review.getByRole('button', { name: 'Add 1 comment to Send back' }).click();
      await review.waitFor({ state: 'detached' });
      await page.getByRole('button', { name: 'Send back (1 note)' }).click();
      const sheet = page.locator('.sendback');
      await sheet.getByRole('button', { name: 'Send 1 item' }).waitFor();
      await every(page, `send-back-${size}`);
      await sheet.getByRole('button', { name: 'Send 1 item' }).click();
      await sheet.waitFor({ state: 'detached' });
      const t = await until((x) => x.state === 'done' && x.steps.review.rounds.some((r) => r.sent && r.fixed));
      assert.match(t.steps.review.rounds.findLast((r) => r.sent).found, new RegExp(`note from ${size}`));
    });

    await check(`${size}: once merged, its worktree is removed after the copied files are listed, and the ticket then offers no Send back`, async () => {
      git(REPO, 'merge', '-q', '--ff-only', built.branch);
      writeFileSync(`${STAGE}/gh-merged`, '');
      await go(at.projects);
      if (size === 'phone') { // a project not used lately is folded away
        const row = page.locator('[data-project="together"]'), all = page.getByRole('button', { name: /^(All|Other) projects/ });
        await row.or(all).first().waitFor();
        if (!await row.count()) await all.click();
        await row.click();
      }
      await page.getByRole('button', { name: 'Options for Together' }).first().click();
      await page.getByRole('menuitem', { name: 'Edit project…' }).click();
      await page.getByRole('button', { name: 'Build and test settings' }).click();
      await page.getByLabel('Files to copy').scrollIntoViewIfNeeded();
      assert.deepEqual([await page.getByLabel('Files to copy').inputValue(), await page.getByLabel('Setup command').inputValue()], ['.env', 'echo ok > .setup-done']);
      await every(page, `project-setup-${size}`);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Options for Together' }).first().click();
      await page.getByRole('menuitem', { name: 'Worktrees' }).click();
      const tree = page.locator('.worktrees').getByRole('region', { name: built.branch });
      await tree.getByRole('button', { name: 'Remove', exact: true }).click();
      for (const file of ['.env', '.setup-done']) await tree.getByRole('listitem').filter({ hasText: file }).waitFor();
      await every(page, `worktrees-${size}`);
      await tree.getByRole('button', { name: 'Delete folder' }).click();
      await tree.waitFor({ state: 'detached' });
      assert.ok(String(git(REPO, 'branch', '--list', built.branch)).includes(built.branch), 'the branch stays');
      await go(at.ticket(built.id));
      await page.getByRole('button', { name: 'Changes', exact: true }).click();
      await page.getByText('This ticket’s folder was removed, so there are no changes to show here.', { exact: false }).waitFor();
      for (const name of [/^Send back/, /^Merge$/]) assert.equal(await page.getByRole('button', { name }).count(), 0, String(name));
      await every(page, `removed-${size}`);
      await post(page, `/agents/api/tasks/${built.id}/remove`, {});
      clearGh();
    });

    await check(`${size}: Run later and quick commands open in both looks`, async () => {
      await go(at.list);
      await at.later(page);
      await page.getByRole('dialog', { name: 'Schedule a message' }).waitFor();
      await page.getByLabel('Check command (optional)').scrollIntoViewIfNeeded();
      await every(page, `run-later-${size}`);
      await page.keyboard.press('Escape');
      await page.evaluate(() => fetch('/tmux/api/sessions/together', { method: 'DELETE' }));
      assert.equal((await post(page, '/tmux/api/sessions', { name: 'together', cwd: REPO })).status, 200);
      await go('/?term=together');
      await page.locator('.xterm-rows').waitFor();
      await at.commands(page);
      await page.getByRole('dialog', { name: 'Quick commands' }).waitFor();
      await every(page, `commands-${size}`);
      await page.evaluate(() => fetch('/tmux/api/sessions/together', { method: 'DELETE' }));
    });
    await page.context().close();
  }
} finally {
  clearGh();
  rmSync(`${REPO}-worktrees`, { recursive: true, force: true });
  await browser.close();
}
if (errors.length) { console.log('page errors:', errors); failed.push('page errors'); }
console.log(failed.length ? `${failed.length} failed` : 'all passed');
process.exit(failed.length ? 1 : 0);
