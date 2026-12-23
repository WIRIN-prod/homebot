// Screenshots of the main screens on the staging stack (test/stage.sh up): desktop 1440x900 and phone 390x844, light and dark.
//   node test/shots.mjs <output-dir>      e.g. docs/screenshots/redesign/before   (#24 reruns it for "after")
// Files are <screen>-<desktop|phone>-<light|dark>.png. Set CHROME_PATH if Playwright's own Chromium is not installed.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const OUT = process.argv[2];
if (!OUT) { console.error('usage: node test/shots.mjs <output-dir>'); process.exit(2); }
mkdirSync(OUT, { recursive: true });
const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const REPO = `${STAGE}/docs/shots-repo`;
rmSync(REPO, { recursive: true, force: true }); mkdirSync(REPO, { recursive: true });
writeFileSync(`${REPO}/README.md`, '# Shots repo\n\nA project to photograph.\n');
for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start']]) execFileSync('git', args, { cwd: REPO });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const VIEWS = { desktop: { viewport: { width: 1440, height: 900 } }, phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } };

// seed once, through the first context
const seed = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
await seed.goto(BASE);
await seed.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
const api = (path, body, method) => seed.evaluate(([p, b, m]) => fetch(p, { method: m || (b ? 'POST' : 'GET'), headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json().catch(() => ({}))), [path, body, method]);
const state = await seed.context().storageState();
await api('/agents/api/projects', { projects: [{ id: 'shots', label: 'Shots repo', cwd: REPO }] });
for (const t of (await api('/agents/api/tasks')).tasks || []) if (!t.nested) await api(`/agents/api/tasks/${t.id}/remove`, {});
const epic = (await api('/agents/api/tasks', { project: 'shots', type: 'epic', title: 'User accounts', text: 'People can sign up and sign in.' })).task;
const feature = (await api('/agents/api/tasks', { project: 'shots', type: 'feature', parent: epic.id, title: 'Password reset' })).task;
await api('/agents/api/tasks', { project: 'shots', type: 'story', parent: feature.id, title: 'Send a reset email', points: 3, priority: 'high', column: 'todo' });
await api('/agents/api/tasks', { project: 'shots', type: 'bug', parent: feature.id, title: 'Reset link expires too early', points: 1 });
const { session } = await api('/agents/api/sessions', { provider: 'claude', cwd: REPO, project: 'shots' });
await api(`/agents/api/sessions/${session.id}`, { name: 'Fix the login page' });
await api(`/agents/api/sessions/${session.id}/send`, { text: 'many' });
await api('/tmux/api/sessions/shotterm', null, 'DELETE');
await api('/tmux/api/sessions', { name: 'shotterm', cwd: REPO, project: 'shots' });

const screens = (view) => [
  ['home', '/', async () => {}],
  ['board', '/' + (view === 'phone' ? '?tab=board' : ''), async (p) => { if (view === 'desktop') await p.getByRole('button', { name: 'Board', exact: true }).first().click(); await p.locator('.ticket-card').first().waitFor(); }],
  ['ticket', '/' + (view === 'phone' ? '?tab=board' : ''), async (p) => { if (view === 'desktop') await p.getByRole('button', { name: 'Board', exact: true }).first().click(); await p.locator('.ticket-card', { hasText: 'User accounts' }).click(); await p.locator('.ticket-inside').waitFor(); }],
  ['chat', `/?s=${session.id}`, async (p) => { await p.locator('.chat-pane').first().waitFor(); }],
  ['terminal', '/?term=shotterm', async (p) => { await p.locator('.xterm').first().waitFor(); await p.waitForTimeout(1200); }],
  ['sidebar', '/' + (view === 'phone' ? '?tab=projects' : `?s=${session.id}`), async () => {}],
  ['settings', '/' + (view === 'phone' ? '?tab=settings' : ''), async (p) => { if (view === 'desktop') await p.getByRole('button', { name: 'Customize' }).click(); await p.locator(view === 'phone' ? '.settings-row' : '[role=dialog]').first().waitFor(); }],
  ['files', '/', async (p) => { await (view === 'phone' ? p.goto(`${BASE}/?project=shots`).then(() => p.getByRole('button', { name: 'Files', exact: true }).tap()) : p.getByText('Shots repo').first().click()); await p.locator('.split-files, .file-card').first().waitFor(); }],
];

let failed = 0;
for (const [view, options] of Object.entries(VIEWS)) for (const theme of ['light', 'dark']) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, ...options, colorScheme: theme, storageState: state, reducedMotion: 'reduce' });
  await ctx.addInitScript((t) => localStorage.setItem('homebot-theme', t), theme);
  for (const [name, url, go] of screens(view)) {
    const p = await ctx.newPage(); p.setDefaultTimeout(8000);
    try {
      await p.goto(BASE + url); await p.waitForTimeout(900);
      await go(p); await p.waitForTimeout(600);
      await p.screenshot({ path: `${OUT}/${name}-${view}-${theme}.png` });
    } catch (e) { failed++; console.log('FAILED', name, view, theme, '::', e.message.split('\n')[0]); }
    await p.close();
  }
  await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} screens failed` : 'all screens captured');
process.exit(failed ? 1 : 0);
