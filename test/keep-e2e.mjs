// Keeping your place, against the staging stack (test/stage.sh up): the Board, a folder and a side list come back
// where they were after a ticket, after going elsewhere and after a reload. Desktop and phone.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
mkdirSync(`${STAGE}/docs/many/sub`, { recursive: true });
for (let i = 10; i < 70; i++) { writeFileSync(`${STAGE}/docs/many/file-${i}.md`, `# ${i}\n`); writeFileSync(`${STAGE}/docs/many/sub/file-${i}.md`, `# ${i}\n`); }

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];
async function open(options) {
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true, ...options })).newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
  await page.reload();
  return page;
}
const post = (page, path, body) => page.evaluate(([p, b]) => fetch(p, { method: b ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json().catch(() => ({}))), [path, body]);
const check = async (page, name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 4).join(' | ')); }
};

// scrolls as a person would, and says where it landed
const scroll = async (at, top, left = 0) => {
  await at.waitFor();
  await at.evaluate((el, to) => { el.dispatchEvent(new Event('pointerdown')); el.scrollTo({ top: to[0], left: to[1], behavior: 'instant' }); }, [top, left]);
  await at.page().waitForTimeout(100);
  const got = await at.evaluate((el) => [el.scrollTop, el.scrollLeft]);
  assert.ok(got[0] > 0 || got[1] > 0, `nothing to scroll: ${got}`);
  return got;
};
const isAt = async (at, [top, left]) => {
  await at.waitFor();
  let got;
  for (let i = 0; i < 50; i++) {
    got = await at.evaluate((el) => [el.scrollTop, el.scrollLeft]);
    if (Math.abs(got[0] - top) <= 3 && Math.abs(got[1] - left) <= 3) return;
    await at.page().waitForTimeout(100);
  }
  assert.fail(`at ${got}, not at ${[top, left]}`);
};

const desk = await open({ viewport: { width: 1100, height: 600 } });
await post(desk, '/agents/api/projects', { projects: Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, label: `Project ${i}`, cwd: `${STAGE}/docs/many`, fav: true })) });
for (let i = 0; i < 25; i++) await post(desk, '/agents/api/tasks', { project: 'p0', type: 'story', title: `Kept ticket ${i}` });
assert.equal((await post(desk, '/agents/api/tasks')).tasks.length, 25);

const rail = (p, name) => p.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name, exact: true }).click();
const board = (p) => p.getByRole('region', { name: 'Board', exact: true });
const column = (p) => board(p).getByRole('region', { name: 'Backlog' }).locator(':scope > div');
const sideways = (p) => board(p).locator('.overflow-x-auto').first();
const list = (p) => p.locator('[data-sidebar="content"]');
const filter = (p) => p.getByLabel('Filter tickets');
// a card already in view, so clicking it does not scroll first
const openCard = async (p) => { await board(p).locator('.ticket-card').nth(12).evaluate((el) => el.click()); await p.getByRole('button', { name: 'Back to the board' }).waitFor(); };

await check(desk, 'desktop: the Board comes back after a ticket, after Home and after a reload, with its filter', async () => {
  await desk.goto(`${BASE}/?app=_tasks`);
  await filter(desk).fill('Kept');
  const down = await scroll(column(desk), 300), across = await scroll(sideways(desk), 0, 250);
  const back = async () => { await isAt(column(desk), down); await isAt(sideways(desk), across); assert.equal(await filter(desk).inputValue(), 'Kept'); };
  await openCard(desk); await desk.goBack(); await back();
  await openCard(desk); await desk.getByRole('button', { name: 'Back to the board' }).click(); await back();
  await rail(desk, 'Home'); await desk.waitForTimeout(500); await rail(desk, 'Board'); await back();
  await desk.goBack(); await desk.goForward(); await back();
  await desk.reload(); await back();
});

await check(desk, 'desktop: a Board that got shorter does not stay past its end', async () => {
  const { tasks } = await post(desk, '/agents/api/tasks');
  await scroll(column(desk), 100_000);
  await rail(desk, 'Home');
  for (const t of tasks.slice(0, 15)) await post(desk, `/agents/api/tasks/${t.id}/remove`, {});
  await rail(desk, 'Board');
  await column(desk).locator('.ticket-card').first().waitFor();
  assert.ok(await column(desk).evaluate((el) => el.scrollTop <= el.scrollHeight - el.clientHeight + 1));
});

const rows = (p, name) => p.locator('.file-grid tr', { hasText: name });
const folder = (p) => p.locator('.file-grid').locator('xpath=ancestor::div[contains(@class,"overflow-auto")][1]');
const folderBack = async (p) => {
  await p.goto(`${BASE}/?path=many`);
  await rows(p, 'file-69.md').waitFor();
  const was = await scroll(folder(p), 700);
  await rows(p, 'file-40.md').evaluate((el) => el.click());
  await p.locator('.markdown-body').waitFor();
  await p.goBack(); await rows(p, 'file-69.md').waitFor(); await isAt(folder(p), was);
  await rows(p, 'sub').evaluate((el) => el.click());
  await p.waitForURL(/many(%2F|\/)sub/); await rows(p, 'file-10.md').waitFor();
  await isAt(folder(p), [0, 0]); // somewhere new starts at the top
  await p.goBack(); await p.waitForURL(/path=many$/); await isAt(folder(p), was);
  await p.reload(); await isAt(folder(p), was);
};
await check(desk, 'desktop: a folder comes back where it was, and a new one starts at the top', () => folderBack(desk));

await check(desk, 'desktop: side lists come back where they were', async () => {
  for (const [from, name] of [['Home', 'Files'], ['Home', 'Board']]) {
    await rail(desk, name);
    await list(desk).getByText('Project 29').first().waitFor();
    const was = await scroll(list(desk), 250);
    await rail(desk, from); await desk.waitForTimeout(400);
    await rail(desk, name); await isAt(list(desk), was);
    await desk.reload(); await isAt(list(desk), was);
  }
});

await check(desk, 'desktop: the period in Runs is kept', async () => {
  await desk.goto(`${BASE}/?app=_runs`);
  const month = () => desk.getByRole('button', { name: 'Past month' });
  await month().click();
  await desk.getByLabel('Search runs').fill('abc');
  await rail(desk, 'Home'); await desk.goBack();
  await month().waitFor();
  assert.equal(await month().getAttribute('aria-pressed'), 'true');
  assert.equal(await desk.getByLabel('Search runs').inputValue(), 'abc');
});

const phone = await open({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });
for (let i = 25; i < 40; i++) await post(phone, '/agents/api/tasks', { project: 'p0', type: 'story', title: `Kept ticket ${i}` });
const whole = (p) => board(p).locator(':scope > div').last();

await check(phone, 'phone: the Board comes back after a ticket and a reload, with its filter', async () => {
  await phone.goto(`${BASE}/?tab=board`);
  await phone.getByRole('button', { name: 'Board menu' }).click(); await phone.getByRole('menuitem', { name: 'Filter' }).click();
  await filter(phone).fill('Kept');
  const was = await scroll(whole(phone), 600);
  const back = async () => { await isAt(whole(phone), was); assert.equal(await filter(phone).inputValue(), 'Kept'); };
  await openCard(phone); await phone.goBack(); await back();
  const tabs = phone.getByRole('navigation', { name: 'Tabs' });
  await tabs.getByRole('button', { name: 'Home' }).click(); await phone.waitForTimeout(600);
  await tabs.getByRole('button', { name: 'Board' }).click(); await phone.waitForTimeout(600); await back();
  await phone.reload(); await back();
});

await check(phone, 'phone: a folder comes back where it was', () => folderBack(phone));

await check(phone, 'phone: the list of projects comes back where it was', async () => {
  const projects = phone.getByRole('region', { name: 'Chats' }).locator('.overflow-y-auto');
  await phone.goto(BASE);
  await projects.getByText('Project 29').waitFor(); // favourites, so all of them are listed unfolded
  const was = await scroll(projects, 200);
  await phone.reload();
  await isAt(projects, was);
});

if (errors.length) { failed.push('page errors'); console.log('NOT OK - page errors:', errors.join(' | ')); }
await browser.close();
process.exit(failed.length ? 1 : 0);
