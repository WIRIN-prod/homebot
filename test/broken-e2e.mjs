// A broken screen takes only itself down, and the tab title says which page is on show. Desktop and phone,
// against the staging stack (test/stage.sh up).
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];
async function open(options, signIn = true) {
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true, ...options })).newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  if (!signIn) return page;
  assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
  await page.reload();
  return page;
}
const post = (page, path, body) => page.evaluate(([p, b]) => fetch(p, { method: b ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json().catch(() => ({}))), [path, body]);
const check = async (name, fn) => {
  for (const page of [desk, phone]) await page?.unrouteAll({ behavior: 'ignoreErrors' }); // a failed check must not spoil the next
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 5).join(' | ')); }
};
// "(2) " before the name counts the agents waiting, which the other checks are not about
const titled = async (page, name) => {
  const want = name ? `${name} · Homebot` : 'Homebot';
  let got;
  for (let i = 0; i < 80; i++) {
    got = (await page.title()).replace(/^\(\d+\) /, '');
    if (got === want) return;
    await page.waitForTimeout(100);
  }
  assert.fail(`title is “${got}”, not “${want}”`);
};

const desk = await open({ viewport: { width: 1300, height: 800 } });
const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
await post(desk, '/agents/api/projects', { projects: [{ id: 'docs', label: 'Docs', cwd: `${STAGE}/docs` }] });
await post(desk, '/agents/api/tasks', { project: 'docs', type: 'story', title: 'Fix the login' });
const [ticket] = (await post(desk, '/agents/api/tasks')).tasks;
const { session } = await post(desk, '/agents/api/sessions', { provider: 'claude', cwd: `${STAGE}/docs`, project: 'docs' });
await post(desk, `/agents/api/sessions/${session.id}`, { name: 'Morning talk' });

const rail = (p, name) => p.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name, exact: true }).click();
const tab = (p, name) => p.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name, exact: true }).click();
const broken = (p) => p.locator('.broken:visible');
// answers with something that cannot be drawn; off() lets the real answers through again
async function spoil(page, path, change) {
  const match = (url) => url.pathname === path;
  await page.route(match, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: change(await response.json()) });
  });
  return () => page.unroute(match);
}
const badTickets = (d) => ({ ...d, tasks: d.tasks.map((t) => ({ ...t, title: { not: 'text' } })) });
const badApps = (d) => ({ ...d, apps: [{ id: 'bad', name: { not: 'text' }, active: true }] });
const tryAgain = async (page) => {
  for (const button of await broken(page).getByRole('button', { name: 'Try again' }).all()) await button.click();
};

await check('desktop: a broken Board keeps the side panel; Try again recovers, and going elsewhere works', async () => {
  let off = await spoil(desk, '/agents/api/tasks', badTickets);
  await desk.goto(`${BASE}/?app=_tasks`);
  await broken(desk).first().waitFor();
  assert.doesNotMatch(await broken(desk).first().innerText(), /Objects are not valid|not.*text/i);
  if (process.env.SHOTS) await desk.screenshot({ path: `${process.env.SHOTS}/broken-desktop.png` });
  await desk.getByRole('navigation', { name: 'Sections' }).waitFor();
  await desk.getByRole('button', { name: 'Board settings' }).first().waitFor(); // the list beside it
  await off();
  await tryAgain(desk);
  await desk.locator('.ticket-card', { hasText: 'Fix the login' }).waitFor();
  off = await spoil(desk, '/agents/api/tasks', badTickets);
  await desk.reload();
  await broken(desk).first().waitFor();
  await rail(desk, 'Home');
  await desk.locator('.home').waitFor();
  assert.equal(await broken(desk).count(), 0);
  await off();
});

await check('desktop: a broken list and page of Apps leave the rest working; Try again reads them again', async () => {
  const off = await spoil(desk, '/agents/api/apps', badApps);
  await desk.goto(`${BASE}/?app=_apps`);
  await broken(desk).nth(1).waitFor(); // the list and the page
  await rail(desk, 'Chats');
  await desk.getByRole('textbox', { name: 'Message' }).waitFor();
  assert.equal(await broken(desk).count(), 0);
  await rail(desk, 'Apps');
  await broken(desk).nth(1).waitFor();
  await broken(desk).last().getByRole('button', { name: 'Go to Home' }).click();
  await desk.locator('.home').waitFor();
  await rail(desk, 'Apps');
  await broken(desk).nth(1).waitFor();
  await off();
  await tryAgain(desk);
  await desk.getByRole('region', { name: 'Apps', exact: true }).waitFor();
  await desk.waitForFunction(() => !document.querySelector('.broken'));
});

await check('desktop: what no boundary catches gets the whole-page error, and Reload recovers', async () => {
  const off = await spoil(desk, '/agents/api/apps', (d) => ({ ...d, apps: [null] }));
  await desk.goto(`${BASE}/?app=_apps`);
  const reload = broken(desk).getByRole('button', { name: 'Reload' });
  await reload.waitFor();
  await off();
  await reload.click();
  await desk.getByRole('region', { name: 'Apps', exact: true }).waitFor();
});

await check('phone: a broken tab keeps the tab bar; Try again recovers, and other tabs work', async () => {
  let off = await spoil(phone, '/agents/api/tasks', badTickets);
  await phone.goto(`${BASE}/?tab=board`);
  await broken(phone).first().waitFor();
  if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/broken-phone.png` });
  await tab(phone, 'Settings');
  await phone.locator('.settings-row').first().waitFor();
  await tab(phone, 'Board');
  await broken(phone).first().waitFor();
  await off();
  await tryAgain(phone);
  await phone.locator('.ticket-card', { hasText: 'Fix the login' }).waitFor();
});

await check('phone: a broken pushed screen still has Back', async () => {
  const off = await spoil(phone, '/agents/api/apps', badApps);
  await phone.goto(`${BASE}/?app=_apps`);
  const screen = phone.locator('.phone-screen');
  await screen.locator('.broken').waitFor();
  await screen.getByRole('button', { name: 'Back' }).click();
  await screen.waitFor({ state: 'detached' });
  await off();
  await tab(phone, 'Board');
  await phone.locator('.ticket-card', { hasText: 'Fix the login' }).waitFor();
});

await check('desktop: the title names each section, follows Back, a reload and a rename', async () => {
  const at = async (query, name) => { await desk.goto(`${BASE}/${query}`); await titled(desk, name); };
  await at('', '');
  await at('?path=', 'All files');
  await at('?file=README.md', 'README.md');
  await at('?new=docs', 'New chat');
  await at('?app=_apps', 'Apps');
  await at('?app=_runs', 'Runs');
  await at('?app=_tasks', 'Board');
  await at('?app=_tasks&view=workflows', 'Workflows');
  await at('?app=_tasks&view=pipelines', 'Pipelines');
  await at('?app=_tasks&view=settings', 'Board settings');
  await at('?app=_tasks&view=new', 'New ticket');
  await at('?set=connectors', 'MCP servers');
  await at('?set=skills', 'Skills');
  await at('?set=security', 'Account');
  await at('?set=history', 'Chats');
  await at(`?s=${session.id}`, 'Morning talk');
  await post(desk, `/agents/api/sessions/${session.id}`, { name: 'Evening talk' });
  await titled(desk, 'Evening talk');
  await rail(desk, 'Home'); await titled(desk, '');
  await rail(desk, 'Board'); await titled(desk, 'Board');
  await desk.locator('.ticket-card', { hasText: 'Fix the login' }).click();
  await titled(desk, `#${ticket.n} Fix the login`);
  await post(desk, `/agents/api/tasks/${ticket.id}/edit`, { fields: { title: 'Fix the sign-in' } });
  await titled(desk, `#${ticket.n} Fix the sign-in`);
  await desk.goBack(); await titled(desk, 'Board');
  await desk.goBack(); await titled(desk, '');
  await desk.goForward(); await titled(desk, 'Board');
  await desk.reload(); await titled(desk, 'Board');
});

await check('phone: the title names tabs and pushed screens, and follows Back and a reload', async () => {
  await phone.goto(`${BASE}/?tab=board`); await titled(phone, 'Board');
  await tab(phone, 'Settings'); await titled(phone, 'Settings');
  await phone.locator('.settings-row', { hasText: 'Account' }).click(); await titled(phone, 'Account');
  await phone.reload(); await titled(phone, 'Account');
  await phone.goBack(); await titled(phone, 'Settings');
  await tab(phone, 'Apps'); await titled(phone, 'Apps');
  await tab(phone, 'Overview'); await titled(phone, 'Overview');
  await phone.waitForTimeout(600); // the swipe to Overview settles, or it cancels the next load
  await phone.goto(`${BASE}/?project=docs`); await titled(phone, 'Docs');
  await phone.goto(`${BASE}/?tab=board&ticket=${ticket.id}`); await titled(phone, `#${ticket.n} Fix the sign-in`);
});

await check('a past chat is named in the title', async () => {
  await post(desk, `/agents/api/sessions/${session.id}/send`, { text: 'hello there', files: [] });
  await desk.waitForTimeout(1500);
  const chat = (await post(desk, '/agents/api/sessions')).sessions?.find((s) => s.id === session.id)?.chat;
  await post(desk, `/agents/api/sessions/${session.id}/close`, {});
  const past = (await post(desk, '/agents/api/chats')).chats.find((c) => c.id === chat) || (await post(desk, '/agents/api/chats')).chats[0];
  assert.ok(past, 'no past chat to open');
  await desk.goto(`${BASE}/?chat=${encodeURIComponent(past.id)}`);
  await titled(desk, past.title);
});

await check('the sign-in and invitation pages say what they are', async () => {
  const out = await open({}, false);
  await out.waitForFunction(() => document.title === 'Sign in to Homebot');
  await out.goto(`${BASE}/join#invite=abc`);
  await titled(out, 'Make your account');
});

await browser.close();
assert.deepEqual(errors.filter((e) => !/Objects are not valid|Cannot read properties of null/.test(e)), []);
if (failed.length) { console.log('failed:', failed.join('; ')); process.exit(1); }
