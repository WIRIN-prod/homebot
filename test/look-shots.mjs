// Before/after pictures of the candidate look (docs/superpowers/specs/2026-12-26-orca-look.css), from the real app on the stage.
// Needs test/stage.sh up. Writes docs/screenshots/orca-look/<screen>-<size>-<light|dark>-<before|after>.png.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const REPO = `${STAGE}/docs/garden-shop`;
const OUT = new URL('../docs/screenshots/orca-look/', import.meta.url).pathname;
const CSS = readFileSync(new URL('../docs/superpowers/specs/2026-12-26-orca-look.css', import.meta.url), 'utf8');
mkdirSync(OUT, { recursive: true });

rmSync(REPO, { recursive: true, force: true }); rmSync(`${REPO}-worktrees`, { recursive: true, force: true });
mkdirSync(REPO, { recursive: true });
writeFileSync(`${REPO}/README.md`, '# Garden shop\n');
const git = (...a) => execFileSync('git', ['-C', REPO, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a]);
git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'First commit');
git('remote', 'add', 'origin', 'https://github.com/example/board-repo.git'); // only read by the stand-in gh
writeFileSync(`${REPO}/README.md`, '# Garden shop\n\nSeeds and tools.\n');

// the terminal's colours are in the app's bundle, not in CSS: swapped in the served script for the "after" pictures
const terminalTheme = (dark) => {
  const block = CSS.split(`\n:root[data-look="graphite"]${dark ? '.dark' : ''} {`)[1].split('\n}')[0];
  const term = Object.fromEntries([...block.matchAll(/--term-([\w-]+):\s*(#\w+)/g)].map((m) => [m[1].replace(/-(\w)/g, (_, c) => c.toUpperCase()), m[2]]));
  return { ...term, cursorAccent: term.background, selectionBackground: term.selection };
};

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
async function open(viewport, mode, after, extra) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport, colorScheme: mode, ...extra });
  await context.addInitScript((m) => localStorage.setItem('homebot-theme', m), mode);
  if (after) await context.route('**/_next/static/**/*.js', async (route) => {
    const response = await route.fetch();
    const theme = terminalTheme(mode === 'dark');
    const body = (await response.text()).replace(/\{[^{}]*brightBlack:[^{}]*\}/g, (object) =>
      object.replace(/(\w+):(["'])#[0-9a-fA-F]{6}\2/g, (all, key, q) => (theme[key] ? `${key}:${q}${theme[key]}${q}` : all)));
    await route.fulfill({ response, body });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }));
  return page;
}
const api = (page, path, body) => page.evaluate(([p, b]) => fetch(p, { method: b ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json().catch(() => ({}))), [path, body]);

// something to look at: a chat, a board with a ticket in several columns, and a terminal
const seed = await open({ width: 1440, height: 900 }, 'dark', false);
await api(seed, '/agents/api/projects', { projects: [{ id: 'garden', label: 'Garden shop', cwd: REPO }] });
await seed.goto(`${BASE}/?new=garden`);
const box = seed.getByRole('textbox', { name: 'Message' });
await box.fill('Show the order total in the basket, and list what you changed');
await box.press('Escape');
await seed.getByLabel('Send', { exact: true }).click();
await seed.waitForURL(/[?&]s=/);
const chat = new URL(seed.url()).searchParams.get('s');
await seed.waitForTimeout(5000);
for (const [title, column] of [['Gift cards', 'backlog'], ['Send an order receipt', 'todo'], ['Faster product search', 'todo']]) await api(seed, '/agents/api/tasks', { project: 'garden', type: 'story', title, column, points: 3 });
const { task } = await api(seed, '/agents/api/tasks', { project: 'garden', type: 'story', title: 'A coloured banner', points: 2 });
await api(seed, `/agents/api/tasks/${task.id}/move`, { column: 'planning' });
await api(seed, '/tmux/api/sessions/look', undefined);
await seed.evaluate(([cwd]) => fetch('/tmux/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'look', cwd }) }), [REPO]);
await seed.goto(`${BASE}/?term=look`);
await seed.locator('.xterm').waitFor();
await seed.waitForTimeout(1500);
await seed.keyboard.type("clear; git status; git diff; ls --color; for i in $(seq 0 15); do printf '\\e[38;5;%sm colour%s ' $i $i; done; echo; printf '\\e[0m'\n");
await seed.waitForTimeout(8000); // the ticket reaches its questions
await seed.context().close();

const SIZES = { desktop: [{ width: 1440, height: 900 }, {}], phone: [{ width: 390, height: 844 }, { hasTouch: true, isMobile: true }] };
const SCREENS = {
  home: (size) => (size === 'phone' ? '/?tab=overview' : '/'), chat: () => `/?s=${chat}`, board: (size) => (size === 'phone' ? '/?tab=board' : '/?app=_tasks'), terminal: () => '/?term=look',
};
for (const [size, [viewport, extra]] of Object.entries(SIZES)) for (const mode of ['light', 'dark']) for (const after of [false, true]) {
  const page = await open(viewport, mode, after, extra);
  for (const [screen, path] of Object.entries(SCREENS)) {
    await page.goto(BASE + path(size));
    if (after) {
      await page.evaluate(() => { document.documentElement.dataset.look = 'graphite'; });
      await page.addStyleTag({ content: `${CSS}\n.term-pane { background: var(--term-background) !important; }` });
    }
    await page.waitForTimeout(screen === 'terminal' ? 3000 : 2000);
    await page.screenshot({ path: `${OUT}${screen}-${size}-${mode}-${after ? 'after' : 'before'}.png`, animations: 'disabled' });
  }
  await page.context().close();
}
await browser.close();
console.log('ok - pictures in', OUT);
