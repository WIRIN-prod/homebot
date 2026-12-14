// Every way from one screen to another against the staging stack (test/stage.sh up): each must lead back.
// Failures are collected, so one run shows all of them.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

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
  assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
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
  await home(page);
  await project(page, 'notes').locator('.chat-row', { hasText: 'live work' }).waitFor();
  await project(page, 'notes').locator('.session-row', { hasText: 'navterm' }).waitFor();
  assert.equal(await project(page, 'notes').locator('.closed-row').count(), 0, 'closed ones are not listed');
  await project(page, 'none').locator('.chat-row', { hasText: 'loose end' }).waitFor();
  assert.equal(await side(page).locator('.chat-row', { hasText: 'live work' }).count(), 1, 'listed once');
  await page.screenshot({ path: `${SHOTS}/nav-list.png` });
});
await check('a project folds away and comes back', async () => {
  await home(page);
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
  await home(page);
  await projectName(page, 'notes').click();
  await shows(page, [[files(page), true]]);
  assert.equal(await page.getByRole('button', { name: 'Close files' }).count(), 0);
});
await check('overlays close and leave the chat where it was', async () => {
  await home(page, `?s=${live}`);
  for (const [name, openIt] of [['search', () => side(page).getByRole('button', { name: 'Search' }).click()],
    ['customize', () => side(page).getByRole('button', { name: 'Customize' }).click()],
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
await check('a past chat from History: its project, close, back to it', async () => {
  await home(page);
  await side(page).getByRole('button', { name: 'History', exact: true }).click();
  await side(page).locator('.past-row', { hasText: 'hello from old work' }).click();
  await chat(page).getByRole('button', { name: 'Reopen as session' }).waitFor();
  await side(page).getByRole('button', { name: 'Chats', exact: true }).click();
  await projectName(page, 'notes').click();
  await closeFiles(page);
  await shows(page, [[chat(page).getByRole('button', { name: 'Reopen as session' }), true], [files(page), false]]);
});
await check('a search result opens beside the chat and closes back to it', async () => {
  await home(page, `?s=${live}`);
  await side(page).getByRole('button', { name: 'Search' }).click();
  await page.locator('[role=dialog] input').fill('note');
  await page.locator('[role=option]', { hasText: 'note.md' }).first().click();
  await shows(page, [[files(page), true], [chat(page), true]]);
  await closeFiles(page);
  await shows(page, [[files(page), false], [chat(page), true]]);
});
await check('a closed session is reopened from History, ready to write in', async () => {
  await home(page);
  await side(page).getByRole('button', { name: 'History', exact: true }).click();
  await side(page).locator('.past-row', { hasText: 'hello from old work' }).click();
  await chat(page).getByRole('button', { name: 'Reopen as session' }).click();
  await side(page).getByRole('button', { name: 'Chats', exact: true }).click();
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

for (const [label, viewport, phone] of [['narrow window', { width: 900, height: 800 }, false], ['phone', { width: 390, height: 780 }, true]]) {
  const small = await open({ viewport, ...(phone ? { hasTouch: true, isMobile: true } : {}) });
  const drawer = async () => { if (phone) await small.waitForTimeout(600); /* a closing drawer has gone */ if (phone && !(await side(small).isVisible())) await small.getByRole('button', { name: /^Toggle navigation/ }).first().click(); };
  await check(`${label}: chat, then its project shows the files; closing returns to the chat`, async () => {
    await home(small, `?s=${live}`);
    await drawer();
    await projectName(small, 'notes').click();
    await shows(small, [[files(small), true], [chat(small), false]]);
    await small.screenshot({ path: `${SHOTS}/nav-${phone ? 'phone' : 'narrow'}-files.png` });
    await closeFiles(small);
    await shows(small, [[files(small), false], [chat(small), true]]);
  });
  await check(`${label}: Show files in a chat works and closes`, async () => {
    await home(small, `?s=${live}`);
    await chat(small).getByRole('button', { name: 'Show files' }).click();
    await shows(small, [[files(small), true]]);
    await closeFiles(small);
    await shows(small, [[chat(small), true]]);
  });
  await check(`${label}: from files, picking a session shows it`, async () => {
    await home(small, '?path=');
    await drawer();
    await project(small, 'notes').locator('.chat-row', { hasText: 'live work' }).locator('.session-open').click();
    await shows(small, [[chat(small), true], [files(small), false]]);
    await drawer();
    await projectName(small, 'notes').click();
    await drawer();
    await project(small, 'notes').locator('.chat-row', { hasText: 'live work' }).locator('.session-open').click();
    await shows(small, [[chat(small), true], [files(small), false]]);
  });
  await check(`${label}: the session panel closes, and Back undoes opening the files`, async () => {
    await home(small, `?s=${live}`);
    await chat(small).getByRole('button', { name: 'Session panel' }).click();
    await small.locator('[role=dialog]').waitFor();
    await small.keyboard.press('Escape');
    await small.locator('[role=dialog]').waitFor({ state: 'detached' });
    await chat(small).getByRole('button', { name: 'Show files' }).click();
    await shows(small, [[files(small), true]]);
    await small.goBack();
    await shows(small, [[chat(small), true], [files(small), false]]);
  });
  await check(`${label}: the terminal's Files button leads back too`, async () => {
    await home(small, '?term=navterm');
    await small.locator('[data-slot=sidebar-inset]').getByRole('button', { name: 'Files', exact: true }).click();
    await shows(small, [[files(small), true]]);
    await closeFiles(small);
    await shows(small, [[term(small), true]]);
  });
  await small.context().close();
}

await post(page, '/tmux/api/sessions/navterm', null, 'DELETE');
await browser.close();
if (errors.length) failed.push(`page errors: ${errors.join('; ')}`);
if (failed.length) { console.log(`${failed.length} failed`); process.exit(1); }
console.log('all navigation checks passed');
