// The Admin area at both sizes: alone there is none, with a second person it holds what runs Homebot.
// Run it with: test/stage.sh up && node test/admin-e2e.mjs (on a fresh stage: it starts with one account)
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const HOME = 'https://localhost:18444', SHOTS = process.env.STAGE_DIR || '/tmp/homebot-stage', PASSWORD = 'stage-passphrase-0123';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const check = async (name, fn) => { await fn(); console.log('ok -', name); };
const SIZES = { desktop: { viewport: { width: 1400, height: 900 } }, phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } };

async function open(size, email) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...SIZES[size] });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  if (email) {
    await page.goto(HOME);
    assert.equal(await page.evaluate((body) => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body }).then((r) => r.status), JSON.stringify({ email, password: PASSWORD })), 200);
    await page.goto(HOME);
  }
  return page;
}
// the once-only notice that administrators read chats
const told = (page) => page.getByRole('button', { name: 'I understand' }).click();
const post = (page, path, body) => page.evaluate(([path, body]) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).then((r) => r.json()), [path, JSON.stringify(body)]);

const boss = await open('desktop', 'stage@example.test');
const side = (page) => page.locator('[data-sidebar="sidebar"]');
const gear = boss.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Settings', exact: true });
const group = (name) => side(boss).locator('[data-sidebar="group"]', { has: boss.locator('[data-sidebar="group-label"]', { hasText: name }) });
const dialog = boss.locator('.settings-screen');
const row = (page, name) => side(page).getByRole('button', { name, exact: true });
const tab = (name) => row(boss, name);

await check('alone: no Admin group, and nothing about teams', async () => {
  await gear.click();
  await tab('People').waitFor();
  await tab('Teams').waitFor({ state: 'detached' }); // gone once the page has heard who this is
  assert.equal(await group('Admin').count(), 0);
});

const email = 'sam@example.test';
const { link } = await post(boss, '/agents/api/invitations', { email, role: 'member' });
assert.ok(link, 'the stage sends no mail, so the link is handed over');

const sam = await open('phone');
await check('an invited person makes their account and is shown where to start', async () => {
  await sam.goto(link);
  await sam.getByLabel(/name/i).fill('Sam');
  await sam.locator('input[type=password]').fill(PASSWORD);
  await sam.locator('form button[type=submit]').click();
  await told(sam);
  await sam.locator('.welcome').waitFor();
  assert.equal(await sam.locator('.welcome').getByRole('button', { name: 'Start a chat' }).count(), 1);
  await sam.screenshot({ path: `${SHOTS}/admin-welcome-phone.png` });
  await sam.goto(`${HOME}/?tab=settings`);
  await sam.locator('.settings-row').first().waitFor();
  // gone once the page has heard who this is
  await sam.locator('.settings-row', { hasText: 'People' }).waitFor({ state: 'detached' });
});

await check('with a second person there is an Admin group, reached by keyboard', async () => {
  await boss.goto(HOME);
  await told(boss);
  await gear.focus();
  await boss.keyboard.press('Enter');
  await group('Admin').waitFor();
  assert.deepEqual(await group('Admin').locator('[data-sidebar="menu-button"]').allInnerTexts(), ['People', 'Teams', 'Organisation', 'Members’ chats', 'Audit log', 'Data', 'Status', 'Usage and costs']);
  assert.equal(await boss.getByRole('dialog').count(), 0, 'no pop-up');
});

await check('a team is made, with its keys and budget at hand, and a person put in it', async () => {
  await tab('Teams').click();
  await dialog.getByText('No teams yet.').waitFor(); // the empty state
  await dialog.getByLabel('New team').fill('Red');
  await boss.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Keys of Red' }).click();
  const keys = boss.getByRole('dialog', { name: 'Keys of Red' });
  await keys.getByRole('button', { name: 'Save secret' }).waitFor();
  await boss.keyboard.press('Escape');
  await keys.waitFor({ state: 'detached' });
  await tab('People').click();
  await dialog.getByRole('button', { name: `Teams and sessions of ${email}` }).click();
  await dialog.getByRole('combobox', { name: `Add ${email} to a team` }).click();
  await boss.getByRole('option', { name: 'Red' }).click();
  await dialog.getByRole('button', { name: `Remove ${email} from Red` }).waitFor();
  assert.equal(await dialog.locator('.person').getByRole('button', { name: /’s session on/ }).count(), 1);
  await boss.screenshot({ path: `${SHOTS}/admin-people-desktop.png` });
});

await check('a dangerous action says what it ends, with numbers', async () => {
  const more = async (what) => { await dialog.getByRole('button', { name: `More for ${email}` }).click(); await boss.getByRole('menuitem', { name: what }).click(); };
  await more('Suspend');
  const sure = boss.getByRole('alertdialog');
  assert.match(await sure.innerText(), /This ends 1 session\./);
  await sure.getByRole('button', { name: 'Cancel' }).click();
  await more('Remove…');
  await dialog.getByRole('form', { name: `What ${email} owned` }).getByText(/This ends 1 session\./).waitFor();
  await dialog.getByRole('form', { name: `What ${email} owned` }).getByRole('button', { name: 'Cancel' }).click();
  await tab('Organisation').click();
  await dialog.getByRole('button', { name: 'Require it for everyone' }).click();
  assert.match(await sure.innerText(), /2 people have none yet/);
  await sure.getByRole('button', { name: 'Cancel' }).click();
  await boss.screenshot({ path: `${SHOTS}/admin-organisation-desktop.png` });
});

await check('a list that cannot be read says so and is asked again', async () => {
  let fail = true;
  await boss.route('**/agents/api/people', (route) => (fail ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"The database is away."}' }) : route.continue()));
  await tab('People').click();
  await dialog.getByText('The database is away.').waitFor();
  await boss.screenshot({ path: `${SHOTS}/admin-error-desktop.png` });
  fail = false;
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await dialog.getByRole('button', { name: 'Invite' }).waitFor();
  await boss.unroute('**/agents/api/people');
});

await check('a phone has the same screens, as a group of Settings', async () => {
  const phone = await open('phone', 'stage@example.test');
  await phone.goto(`${HOME}/?tab=settings`);
  const settings = phone.locator('.phone-pager section[aria-label=More]');
  await settings.getByRole('heading', { name: 'Admin' }).waitFor();
  await phone.screenshot({ path: `${SHOTS}/admin-settings-phone.png` });
  for (const [row, inside, shot] of [['People', 'button[type=submit]', 'people'], ['Teams', 'section[aria-label=Red]', 'teams'], ['Organisation', '.organisation', 'organisation']]) {
    await settings.locator('.settings-row', { hasText: row }).tap();
    const screen = phone.locator('.phone-stack .phone-screen').last();
    await screen.locator(inside).first().waitFor();
    await phone.waitForFunction(() => [...document.querySelectorAll('.phone-stack .phone-screen')].at(-1).getBoundingClientRect().x === 0); // slid in
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth) <= 390, `${row}: no sideways page scroll`);
    await phone.screenshot({ path: `${SHOTS}/admin-${shot}-phone.png` });
    await phone.goBack();
    await phone.locator('.phone-stack .phone-screen').waitFor({ state: 'detached' });
  }
});

// the stage's agents have no workspaces, so the service's answers about them are stood in for
await check('workspaces: what each uses, stopped after a warning; rules for the organisation and a team', async () => {
  const space = { id: 'u-1', label: 'Sam', team: '', state: 'running', runtime: 'runc', limits: { cpus: 2, memoryMb: 4096, diskGb: 10 }, disk: { used: 2e9 }, memoryBytes: 3e8 };
  for (const [size, email] of [['desktop', 'stage@example.test'], ['phone', 'stage@example.test']]) {
    const page = await open(size, email);
    const stopped = [];
    await page.route('**/agents/api/workspace', async (route) => { const reply = await route.fetch(), body = await reply.json(); body.me.spaces = [{ id: '', label: 'My workspace' }]; await route.fulfill({ response: reply, json: body }); });
    await page.route('**/agents/api/workspaces', (route) => route.fulfill({ json: { on: true, workspaces: [space] } }));
    await page.route('**/agents/api/workspaces/stop', (route) => { stopped.push(route.request().postDataJSON()); return route.fulfill({ json: {} }); });
    await page.goto(size === 'phone' ? `${HOME}/?tab=settings` : HOME);
    const show = async (name) => {
      if (size === 'phone') { await page.locator('.phone-pager .settings-row', { hasText: name }).tap(); return page.locator('.phone-stack .phone-screen').last(); }
      if (!await row(page, name).count()) await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Settings', exact: true }).click();
      await row(page, name).click();
      return page.locator('.settings-screen');
    };
    const screen = await show('Workspaces');
    await screen.getByText('Memory 300 MB of 4.3 GB').waitFor();
    await page.screenshot({ path: `${SHOTS}/admin-workspaces-${size}.png` });
    await screen.getByRole('button', { name: 'Stop Sam' }).click();
    await page.getByRole('alertdialog').getByText(/using 300 MB of memory/).waitFor();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Stop' }).click();
    await page.waitForTimeout(500);
    assert.deepEqual(stopped, [{ id: 'u-1' }]);
    if (size === 'phone') { await page.goBack(); await page.locator('.phone-stack .phone-screen').waitFor({ state: 'detached' }); }
    const organisation = await show('Organisation');
    const rules = organisation.getByRole('form', { name: 'Workspace limits and network rules' });
    await rules.getByLabel('Memory, GB').fill('2');
    await rules.getByRole('button', { name: 'Save rules' }).click();
    await page.getByRole('alertdialog').getByText(/1 running workspace is restarted/).waitFor();
    await page.screenshot({ path: `${SHOTS}/admin-rules-${size}.png` });
    await page.getByRole('alertdialog').getByRole('button', { name: 'Save' }).click();
    await page.getByText('Rules saved').waitFor();
    await page.context().close();
  }
});

await browser.close();
