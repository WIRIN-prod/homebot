// Every way from one screen to another against the staging stack (test/stage.sh up): each must lead back.
// Failures are collected, so one run shows all of them.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// Past chats is a folding section at the end of the chat list; it stays as it was left
const unfold = async (side) => { const head = side.getByRole('button', { name: 'Past chats' }); if (await head.getAttribute('aria-expanded') !== 'true') await head.click(); };
const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;
const DOCS = `${STAGE}/docs`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];

async function open(options) {
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true, ...options })).newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
  await page.reload();
  return page;
}
const post = (page, path, body, method = 'POST') => page.evaluate(([p, b, m]) => fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json().catch(() => ({}))), [path, body, method]);

const page = await open({ viewport: { width: 1400, height: 860 } });
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 4).join(' | ')); await page.keyboard.press('Escape').catch(() => {}); }
};

// a project with a running terminal, an open chat and a closed one; and a chat outside every project
await post(page, '/agents/api/projects', { projects: [{ id: 'notes', label: 'Notes', cwd: `${DOCS}/a b` }, { id: 'empty', label: 'Empty', cwd: STAGE }] });
const make = async (cwd, project, name) => {
  const { session } = await post(page, '/agents/api/sessions', { provider: 'claude', cwd, project });
  await post(page, `/agents/api/sessions/${session.id}/send`, { text: `hello from ${name}` });
  await post(page, `/agents/api/sessions/${session.id}`, { name });
  await page.waitForTimeout(600);
  return session.id;
};
const old = await make(`${DOCS}/a b`, 'notes', 'old work');
await post(page, `/agents/api/sessions/${old}/close`, {});
const live = await make(`${DOCS}/a b`, 'notes', 'live work');
await make('/tmp', '', 'loose end');
await post(page, '/tmux/api/sessions/navterm', null, 'DELETE');
await post(page, '/tmux/api/sessions', { name: 'navterm', cwd: `${DOCS}/a b`, project: 'notes' });

const side = (p) => p.locator('[data-sidebar="sidebar"]');
const chat = (p) => p.locator('.chat-pane');
const files = (p) => p.locator('.split-files');
const term = (p) => p.locator('.term-host');
const project = (p, name) => side(p).locator(`.project[data-project="${name}"]`);
const projectName = (p, name) => project(p, name).locator('.project-name');
const closeFiles = (p) => p.getByRole('button', { name: 'Close files' }).click();
const shows = async (p, what) => { for (const [locator, there] of what) await locator.first().waitFor({ state: there ? 'visible' : 'hidden', timeout: 5000 }); };
const home = async (p, query = '') => { await p.goto(`${BASE}/${query}`); await p.waitForTimeout(900); };

await check('sessions are listed under their project, open and closed', async () => {
  await home(page, '?new=1');
  await project(page, 'notes').locator('.chat-row', { hasText: 'live work' }).waitFor();
  await project(page, 'notes').locator('.session-row', { hasText: 'navterm' }).waitFor();
  assert.equal(await project(page, 'notes').locator('.closed-row').count(), 0, 'closed ones are not listed');
  await project(page, 'none').locator('.chat-row', { hasText: 'loose end' }).waitFor();
  assert.equal(await side(page).locator('.chat-row', { hasText: 'live work' }).count(), 1, 'listed once');
  await page.screenshot({ path: `${SHOTS}/nav-list.png` });
});
await check('a project folds away and comes back', async () => {
  await home(page, '?new=1');
  await project(page, 'notes').getByRole('button', { name: 'Collapse Notes' }).click();
  await project(page, 'notes').locator('.chat-row').first().waitFor({ state: 'hidden' });
  await page.reload();
  await project(page, 'notes').getByRole('button', { name: 'Expand Notes' }).click();
  await project(page, 'notes').locator('.chat-row', { hasText: 'live work' }).waitFor();
});
await check('chat, then its project: files open beside it and can be closed', async () => {
  await home(page, `?s=${live}`);
  await projectName(page, 'notes').click();
  await shows(page, [[files(page), true], [chat(page), true]]);
  await page.screenshot({ path: `${SHOTS}/nav-split.png` });
  await closeFiles(page);
  await shows(page, [[files(page), false], [chat(page), true]]);
  assert.match(page.url(), new RegExp(`s=${live}`));
  await page.goBack();
  await shows(page, [[files(page), true], [chat(page), true]]);
});
await check('a file read beside a chat closes back to the chat', async () => {
  await home(page, `?s=${live}`);
  await projectName(page, 'notes').click();
  await files(page).locator('.file-card', { hasText: "it's ü" }).click();
  await files(page).locator('.file-card', { hasText: 'note.md' }).click();
  await files(page).getByRole('button', { name: 'Download this file' }).waitFor();
  await closeFiles(page);
  await shows(page, [[files(page), false], [chat(page), true]]);
});
await check('Show files in a chat, then close them', async () => {
  await home(page, `?s=${live}`);
  await chat(page).getByRole('button', { name: 'Show files' }).click();
  await shows(page, [[files(page), true]]);
  await closeFiles(page);
  await shows(page, [[files(page), false], [chat(page), true]]);
});
await check('All files keeps the open chat', async () => {
  await home(page, `?s=${live}`);
  await side(page).getByRole('button', { name: 'Files', exact: true }).click();
  await side(page).getByRole('button', { name: 'All files' }).click();
  await shows(page, [[files(page), true], [chat(page), true]]);
});
await check('terminal, then its project: files close back to the terminal', async () => {
  await home(page, '?term=navterm');
  await projectName(page, 'notes').click();
  await shows(page, [[files(page), true], [term(page), true]]);
  await closeFiles(page);
  await shows(page, [[files(page), false], [term(page), true]]);
});
await check('files on their own have nothing to close back to', async () => {
  await home(page, '?path=');
  await files(page).locator('.file-card', { hasText: 'a b' }).click();
  await shows(page, [[files(page), true]]);
  assert.equal(await page.getByRole('button', { name: 'Close files' }).count(), 0);
});
await check('overlays close and leave the chat where it was', async () => {
  await home(page, `?s=${live}`);
  for (const [name, openIt] of [['search', () => side(page).locator('.rail-search').click()],
    ['new project', () => side(page).getByRole('button', { name: 'New project' }).click()]]) {
    await openIt();
    await page.locator('[role=dialog]').first().waitFor();
    await page.keyboard.press('Escape');
    await page.locator('[role=dialog]').first().waitFor({ state: 'detached' }).catch(() => { throw new Error(`${name} stayed open`); });
    await shows(page, [[chat(page), true]]);
  }
  await chat(page).getByRole('button', { name: 'Session panel' }).click();
  await page.locator('aside[aria-label="Session"]').waitFor();
  await chat(page).getByRole('button', { name: 'Session panel' }).click();
  await page.locator('aside[aria-label="Session"]').waitFor({ state: 'detached' });
});
await check('a past chat from Past chats: its project, close, back to it', async () => {
  await home(page, '?new=1');
  await unfold(side(page));
  await side(page).locator('.past-row', { hasText: 'hello from old work' }).click();
  await chat(page).getByRole('button', { name: 'Reopen as session' }).waitFor();
  await projectName(page, 'notes').click();
  await closeFiles(page);
  await shows(page, [[chat(page).getByRole('button', { name: 'Reopen as session' }), true], [files(page), false]]);
});
await check('a search result opens beside the chat and closes back to it', async () => {
  await home(page, `?s=${live}`);
  await side(page).locator('.rail-search').click();
  await page.locator('[role=dialog] input').fill('note');
  await page.locator('[role=option]', { hasText: 'note.md' }).first().click();
  await shows(page, [[files(page), true], [chat(page), true]]);
  await closeFiles(page);
  await shows(page, [[files(page), false], [chat(page), true]]);
});
await check('a closed session is reopened from Past chats, ready to write in', async () => {
  await home(page, '?new=1');
  await unfold(side(page));
  await side(page).locator('.past-row', { hasText: 'hello from old work' }).click();
  await chat(page).getByRole('button', { name: 'Reopen as session' }).click();
  await chat(page).locator('.msg-user', { hasText: 'hello from old work' }).waitFor();
  await chat(page).getByRole('textbox', { name: 'Message' }).fill('wait a moment');
  await chat(page).getByLabel('Send', { exact: true }).click();
  const row = project(page, 'notes').locator('.chat-row', { hasText: 'hello from old work' });
  await row.getByLabel('Running').waitFor({ timeout: 8000 });
  await chat(page).getByLabel('Stop', { exact: true }).click();
  await row.getByRole('button', { name: /^Actions for / }).click();
  await page.getByRole('menuitem', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Close session' }).click();
  await row.waitFor({ state: 'detached', timeout: 8000 });
});

// the rail, the list and the page say the same place, whichever way you got there
const rail = (p, name) => side(p).getByRole('navigation', { name: 'Sections' }).getByRole('button', { name, exact: true });
const at = async (p, name, list, url) => {
  if (list) await side(p).getByRole('heading', { name: list, exact: true }).waitFor(); // Home has none
  await p.waitForFunction((name) => [...document.querySelectorAll('nav[aria-label="Sections"] [aria-current="page"]')].map((b) => b.getAttribute('aria-label')).join() === name, name);
  assert.match(p.url(), url);
};
const PLACES = [['Files', 'Files', /[?&](path|file)=/], ['Apps', 'Apps', /app=_apps/], ['Board', 'Board', /app=_tasks/], ['Connectors', 'Connectors', /set=connectors/], ['Settings', 'Settings', /set=providers/], ['Home', null, /18444\/$/]];
await check('every rail button opens its page with its list, and Back, Forward and reload agree', async () => {
  await home(page);
  const seen = [['Home', null, /18444\/$/], ...PLACES];
  for (const [name, list, url] of PLACES) {
    await rail(page, name).click();
    await at(page, name, list, url);
    await page.reload();
    await at(page, name, list, url);
  }
  for (const place of seen.slice(0, -1).reverse()) { await page.goBack(); await at(page, ...place); }
  for (const place of seen.slice(1)) { await page.goForward(); await at(page, ...place); }
});
await check('a reload of files or of a past chat keeps its own list', async () => {
  await home(page, '?path=');
  await at(page, 'Files', 'Files', /path=/);
  await rail(page, 'Chats').click();
  await unfold(side(page));
  await side(page).locator('.past-row', { hasText: 'hello from old work' }).click();
  await at(page, 'Chats', 'Chats', /chat=/);
  await page.evaluate(() => localStorage.removeItem('homebot-past')); // the address alone opens the section
  await page.reload();
  await at(page, 'Chats', 'Chats', /chat=/);
  await side(page).locator('.past-row[data-active]', { hasText: 'hello from old work' }).waitFor();
});
await check('the old History address opens Chats with Past chats; folded stays folded', async () => {
  await home(page, '?set=history');
  await at(page, 'Chats', 'Chats', /set=history/);
  await side(page).locator('.past-row').first().waitFor();
  await home(page, '?new=1');
  await unfold(side(page));
  await side(page).locator('.past-row').first().waitFor();
  await side(page).getByRole('button', { name: 'Past chats' }).click();
  await side(page).locator('.past-row').first().waitFor({ state: 'detached' });
  await page.reload();
  await side(page).getByRole('button', { name: 'Past chats' }).waitFor();
  await page.waitForTimeout(1500); // rows would have loaded by now
  assert.equal(await side(page).locator('.past-row').count(), 0);
});
await check('Chats opens the chat or terminal had open last, and puts the files away', async () => {
  await home(page, `?s=${live}`);
  await rail(page, 'Board').click();
  await rail(page, 'Chats').click();
  await at(page, 'Chats', 'Chats', new RegExp(`s=${live}`));
  await home(page, '?term=navterm');
  await rail(page, 'Files').click();
  await shows(page, [[files(page), true], [term(page), true]]);
  await rail(page, 'Chats').click();
  await at(page, 'Chats', 'Chats', /\?term=navterm$/);
  await shows(page, [[files(page), false], [term(page), true]]);
});
await check('Chats with nothing had open starts a new chat', async () => {
  await home(page);
  await page.evaluate(() => localStorage.removeItem('homebot-talks'));
  await rail(page, 'Chats').click();
  await at(page, 'Chats', 'Chats', /new=1/);
});
await check('the phone\'s links open the same place on a desktop, and narrowing keeps it', async () => {
  for (const [query, name, list, url] of [['?tab=board', 'Board', 'Board', /app=_tasks/], ['?tab=apps', 'Apps', 'Apps', /app=_apps/], ['?tab=settings', 'Settings', 'Settings', /tab=settings/], ['?project=notes', 'Files', 'Files', /path=/]]) {
    await home(page, query);
    await at(page, name, list, url);
  }
  await home(page, '?app=_tasks');
  await page.setViewportSize({ width: 900, height: 860 });
  await page.waitForURL(/tab=board/);
  await page.setViewportSize({ width: 1400, height: 860 });
  await at(page, 'Board', 'Board', /app=_tasks/);
});

await check('a settings screen is a page: by link and reload, in one place, and Back returns to the chat with its text', async () => {
  await home(page, `?s=${live}`);
  const box = chat(page).getByRole('textbox', { name: 'Message' });
  await box.fill('half a thought');
  await rail(page, 'Settings').click();
  await at(page, 'Settings', 'Settings', /\?set=providers$/);
  const screen = page.locator('.settings-screen');
  const header = screen.locator('header');
  const first = await header.boundingBox();
  await side(page).getByRole('button', { name: 'Appearance', exact: true }).click();
  await at(page, 'Settings', 'Settings', /\?set=appearance$/);
  assert.deepEqual(await header.boundingBox(), first, 'nothing jumps between screens');
  await page.reload();
  await at(page, 'Settings', 'Settings', /\?set=appearance$/);
  assert.equal(await page.getByRole('dialog').count(), 0, 'no pop-up');
  await page.goBack();
  await page.goBack();
  await shows(page, [[chat(page), true]]);
  assert.equal(await box.inputValue(), 'half a thought');
  await box.fill('');
  for (const [old, title] of [['mcp', 'MCP servers'], ['skills', 'Skills'], ['security', 'Account']]) {
    await home(page, `?set=${old}`);
    await screen.getByRole('heading', { name: title, exact: true }).waitFor();
  }
  await page.setViewportSize({ width: 390, height: 780 });
  await page.locator('.phone-stack .phone-screen').getByRole('heading', { name: 'Account', exact: true }).waitFor();
  await page.setViewportSize({ width: 1400, height: 860 });
  await screen.getByRole('heading', { name: 'Account', exact: true }).waitFor();
});
await check('New app keeps its text on the way to a settings screen and back', async () => {
  await home(page, '?app=_apps');
  const what = () => page.locator('#new-app-what');
  if (!await what().count()) await page.getByRole('button', { name: 'New app' }).click();
  await what().fill('a list of my plants');
  await home(page, '?set=providers');
  await home(page, '?app=_apps');
  if (!await what().count()) await page.getByRole('button', { name: 'New app' }).click();
  assert.equal(await what().inputValue(), 'a list of my plants');
  await what().fill('');
});

// below 1000px it is the phone: the lists are the Projects tab, and what opens is pushed over it
for (const [label, viewport, phone] of [['narrow window', { width: 900, height: 800 }, false], ['phone', { width: 390, height: 780 }, true]]) {
  const small = await open({ viewport, ...(phone ? { hasTouch: true, isMobile: true } : {}) });
  const tab = (p) => p.locator('.phone-pager');
  const pushed = (p) => p.locator('.phone-stack');
  // a project's row, unfolding All projects when it sits there
  const inList = async (p, id) => {
    const row = tab(p).locator(`.project-row[data-project="${id}"]`);
    await tab(p).locator('.project-row').first().waitFor();
    if (!await row.count()) await tab(p).getByRole('button', { name: /^All projects/ }).click();
    return row;
  };
  await check(`${label}: a project in the Projects tab pushes its screen, whose Files show its folder; Back returns to the tab`, async () => {
    await home(small);
    await (await inList(small, 'notes')).click();
    await pushed(small).locator('.project-screen').getByRole('button', { name: 'Files', exact: true }).click();
    await shows(small, [[pushed(small).locator('.split-files'), true]]);
    await small.screenshot({ path: `${SHOTS}/nav-${phone ? 'phone' : 'narrow'}-files.png` });
    await pushed(small).locator('.project-screen').getByRole('button', { name: 'Chats', exact: true }).click(); // the next visit opens on Chats again
    await small.goBack();
    await shows(small, [[pushed(small).locator('.project-screen'), false], [small.getByRole('navigation', { name: 'Tabs' }), true]]);
  });
  // a phone chat keeps its header buttons in ⋯
  const fromMenu = async (p, name) => { await chat(p).getByRole('button', { name: 'Chat options' }).click(); await p.getByRole('menuitem', { name }).click(); };
  await check(`${label}: Show files in a chat works and closes`, async () => {
    await home(small, `?s=${live}`);
    await fromMenu(small, 'Show files');
    await shows(small, [[files(small), true]]);
    await closeFiles(small);
    await shows(small, [[chat(small), true]]);
  });
  await check(`${label}: from the Projects tab, a project's session shows alone`, async () => {
    await home(small);
    await (await inList(small, 'notes')).click();
    await pushed(small).locator('.project-screen .chat-row', { hasText: 'live work' }).locator('.session-open').click();
    await shows(small, [[pushed(small).locator('.chat-pane'), true], [files(small), false]]);
    await pushed(small).getByRole('button', { name: 'Back', exact: true }).first().click();
    await shows(small, [[pushed(small).locator('.chat-pane'), false]]);
  });
  await check(`${label}: the session panel closes, and Back undoes opening the files`, async () => {
    await home(small, `?s=${live}`);
    await fromMenu(small, 'Session panel');
    await small.locator('[role=dialog]').waitFor();
    await small.keyboard.press('Escape');
    await small.locator('[role=dialog]').waitFor({ state: 'detached' });
    await fromMenu(small, 'Show files');
    await shows(small, [[files(small), true]]);
    await small.goBack();
    await shows(small, [[chat(small), true], [files(small), false]]);
  });
  await check(`${label}: the terminal's Files button leads back too`, async () => {
    await home(small, '?term=navterm');
    await pushed(small).getByRole('button', { name: 'Files', exact: true }).click();
    await shows(small, [[files(small), true]]);
    await closeFiles(small);
    await shows(small, [[term(small), true]]);
  });
  await check(`${label}: the desktop's Board link opens its tab, not a screen over it`, async () => {
    await home(small, '?app=_tasks');
    assert.match(small.url(), /tab=board/);
    await small.getByRole('navigation', { name: 'Tabs' }).locator('[aria-current="page"]', { hasText: 'Board' }).waitFor();
  });
  await small.context().close();
}

await post(page, '/tmux/api/sessions/navterm', null, 'DELETE');
await browser.close();
if (errors.length) failed.push(`page errors: ${errors.join('; ')}`);
if (failed.length) { console.log(`${failed.length} failed`); process.exit(1); }
console.log('all navigation checks passed');
