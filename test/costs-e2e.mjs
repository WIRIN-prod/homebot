// The cost screens show what the table holds, at desktop and phone size.
// Run it with: test/stage.sh up && node test/costs-e2e.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';

const HOME = 'https://localhost:18444', SHOTS = process.env.STAGE_DIR || '/tmp/homebot-stage';
const pg = createRequire(new URL('../agents/package.json', import.meta.url))('pg');
const db = new pg.Client({ connectionString: 'postgres://homebot:stage-db-password@127.0.0.1:15434/homebot' }); // the stage's, never the live one
await db.connect();

// known data: one row of each sureness, priced rows with their price as the service records them (budgets count those). Only the stage's database is emptied.
await db.query('delete from usage');
await db.query('delete from budgets');
for (const [source, agent, output, cost, sure] of [['a', 'claude', 1000, 2, 'exact'], ['b', 'codex', 2000, 3, 'estimate'], ['c', 'codex', 500, null, 'unknown']]) {
  await db.query(`insert into usage (org_id, user_id, agent, model, output, cost, sure, source, price)
    select org_id, id, $1, 'm', $2, $3, $4, $5, $6 from users where email = 'stage@example.test'`, [agent, output, cost, sure, `costs-e2e-${source}`, cost === null ? null : '{}']);
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const check = async (name, fn) => { await fn(); console.log('ok -', name); };
const text = async (at) => (await at.innerText()).replace(/\s+/g, ' ').trim();

for (const [size, options] of [['desktop', { viewport: { width: 1400, height: 900 } }], ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]]) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(HOME);
  assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
  await page.goto(size === 'phone' ? `${HOME}/?tab=overview` : HOME); // a phone starts on Chats
  const open = async () => {
    if (size === 'phone') {
      // the button is on Overview, or behind the meters where there are any
      const button = page.locator('.costs-open'), meters = page.getByRole('button', { name: 'Usage', exact: true });
      await button.or(meters).first().waitFor();
      if (!await button.count()) await meters.tap();
    }
    await page.locator('.costs-open').first().click();
  };
  const screen = page.locator('section.settings-screen[aria-label="Usage and costs"]');
  const at = () => new URL(page.url()).searchParams.get('set');

  await check(`${size}: the button opens a page with its own address, not a pop-up`, async () => {
    await open();
    await screen.locator('.costs').waitFor();
    assert.equal(at(), 'costs');
    await page.getByRole('dialog').waitFor({ state: 'detached' }); // a phone's usage sheet closes on the way
    await page.goBack();
    await screen.waitFor({ state: 'detached' });
    await page.goForward();
    await screen.locator('.costs').waitFor();
    await page.reload();
    await screen.locator('.costs').waitFor();
    await page.goto(`${HOME}/?set=costs`);
    await screen.locator('.costs').waitFor();
  });

  await check(`${size}: the figures match the table, each kind of money apart`, async () => {
    await screen.getByRole('combobox', { name: 'Split by' }).click();
    await page.getByRole('option', { name: 'By agent' }).click();
    await screen.locator('.cost-group').first().waitFor();
    assert.equal(await text(screen.locator('.cost-total')), 'Total tokens 4k Total cost $2.00 + ≈ $3.00 estimated + 1 record of unknown cost Active days 1');
    assert.deepEqual((await screen.locator('.cost-group').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')), [
      'codex 3k tokens, ≈ $3.00 estimated + 1 record of unknown cost', 'claude 1k tokens, $2.00']);
    assert.equal(await screen.locator('.cost-day').count(), 1);
  });

  await check(`${size}: the CSV holds the same`, async () => {
    const csv = await page.evaluate((href) => fetch(href).then((r) => r.text()), await screen.locator('.costs-csv').getAttribute('href'));
    assert.match(csv, /"claude","claude","1","0","1000","0","0","0","2","","0"/);
    assert.equal(csv.trim().split('\r\n').length, 3);
  });
  await page.screenshot({ path: `${SHOTS}/costs-${size}.png` });

  await check(`${size}: a budget is set, shown with what is used, and removed`, async () => {
    await screen.getByRole('tab', { name: 'Budgets' }).click();
    await screen.getByText('No budgets yet.').waitFor();
    await screen.getByLabel('Dollars').fill('5.5');
    await screen.getByRole('tab', { name: 'Usage', exact: true }).click(); // half a budget is typed
    const sure = page.getByRole('alertdialog');
    await sure.getByRole('button', { name: 'Stay' }).click();
    await sure.waitFor({ state: 'detached' });
    assert.equal(await screen.getByLabel('Dollars').inputValue(), '5.5');
    await page.evaluate(() => history.back());
    await sure.getByRole('button', { name: 'Stay' }).click();
    await sure.waitFor({ state: 'detached' });
    assert.equal(at(), 'costs');
    await screen.getByRole('button', { name: 'Save budget' }).click();
    const row = screen.locator('.budget-row');
    await row.waitFor();
    assert.match(await text(row), /The organisation, by the month Nearly used up Remove (x )?90% used: ≈ \$5\.00 of \$5\.50 \(includes estimates\); 1 of unknown cost/);
    await page.screenshot({ path: `${SHOTS}/budgets-${size}.png` });
    await row.getByRole('button', { name: 'Remove' }).click();
    await row.getByRole('button', { name: 'Really remove?' }).click();
    await screen.getByText('No budgets yet.').waitFor();
  });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing sticks out sideways');
  await context.close();
}
await check('a ticket and a chat show their own cost', async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(HOME);
  const post = (path, body) => page.evaluate(([p, b]) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json()), [path, body]);
  await post('/api/auth/login', { email: 'stage@example.test', password: 'stage-passphrase-0123' });
  const { session } = await post('/agents/api/sessions', { provider: 'claude', cwd: process.env.STAGE_DOCS || `${SHOTS}/docs` });
  const { chat } = await post(`/agents/api/sessions/${session.id}/send`, { text: 'hello' });
  await post('/agents/api/projects', { projects: [{ id: 'costs', label: 'Costs', cwd: `${SHOTS}/docs` }] });
  const made = await post('/agents/api/tasks', { project: 'costs', type: 'story', title: 'A costed ticket' });
  const { task } = made;
  assert.ok(task && chat, JSON.stringify([made, session, chat]));
  for (const [source, where, id, cost] of [['own-ticket', 'ticket', task.id, 7], ['own-chat', 'chat', chat, 4]]) {
    await db.query(`insert into usage (org_id, user_id, agent, model, output, cost, sure, source, ${where})
      select org_id, id, 'claude', 'm', 100, $1, 'estimate', $2, $3 from users where email = 'stage@example.test'`, [cost, `costs-e2e-${source}`, id]);
  }
  await page.goto(`${HOME}/?s=${task.id}`);
  await page.locator('.own-cost', { hasText: 'Used 100 tokens, ≈ $7.00 estimated' }).waitFor();
  await page.goto(`${HOME}/?s=${session.id}`);
  await page.locator('.chat-pane').first().waitFor();
  const panel = page.locator('.session-panel .own-cost');
  if (!await panel.isVisible()) await page.getByRole('button', { name: /session panel/i }).first().click();
  await panel.filter({ hasText: '$4.00 estimated' }).waitFor();
  await post(`/agents/api/tasks/${task.id}/remove`, {});
  await context.close();
});
await browser.close();
await db.end();
