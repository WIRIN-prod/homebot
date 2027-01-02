// Where you are, with all of it joined (test/stage.sh up): every rail button and phone tab keeps the list, the marked
// button, the page, the title and the address together through Back, Forward, reload and a pasted link. Then the places
// where the parts meet, the keyboard, and both looks.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;
const REPO = `${STAGE}/docs/places-repo`;
// a pipeline run fetches main first, so the project is a clone
const clean = () => { for (const dir of [REPO, `${REPO}.git`, `${REPO}-worktrees`]) rmSync(dir, { recursive: true, force: true }); };
clean();
mkdirSync(REPO, { recursive: true });
writeFileSync(`${REPO}/README.md`, '# Places repo\n');
for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start']]) execFileSync('git', args, { cwd: REPO });
execFileSync('git', ['clone', '-q', '--bare', REPO, `${REPO}.git`]);
execFileSync('git', ['remote', 'add', 'origin', `${REPO}.git`], { cwd: REPO });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], failed = [];
const SIZES = { desktop: { viewport: { width: 1440, height: 900 } }, phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } };
async function open(options, store = {}) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
  await context.addInitScript((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, store);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  assert.equal(await page.evaluate(() => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'stage@example.test', password: 'stage-passphrase-0123' }) }).then((r) => r.status)), 200);
  await page.reload();
  return page;
}
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.message); console.log(e.stack.split('\n').filter((l) => l.startsWith('    at ')).slice(0, 3).join('\n')); }
};

const desk = await open(SIZES.desktop);
const post = (path, body) => desk.evaluate(([p, b]) => fetch(p, { method: b ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json().catch(() => ({}))), [path, body]);

await post('/agents/api/projects', { projects: [{ id: 'places', label: 'Places repo', cwd: REPO }] });
await post('/agents/api/tasks', { project: 'places', type: 'story', title: 'A ticket to open' });
await post('/agents/api/pipelines', { project: 'places', steps: [{ id: 'a', name: 'Wait', command: 'sleep 600', group: 'check' }] });
const { run } = await post('/agents/api/pipelines/start', { project: 'places' });
const { session } = await post('/agents/api/sessions', { provider: 'claude', cwd: REPO, project: 'places' });
await post(`/agents/api/sessions/${session.id}`, { name: 'Places chat' });

// what the screen says about where you are, once it has stopped changing
const read = (page) => page.evaluate(() => {
  const seen = (el) => el.checkVisibility() && !el.closest('[inert]') && el.getBoundingClientRect().left < innerWidth && el.getBoundingClientRect().right > 0;
  const all = (css) => [...document.querySelectorAll(css)].filter(seen);
  const PAGES = ['.home', '.new-chat', '.chat-pane', '.file-grid', '.apps-home', '.tasks-pane', '.settings-screen', '.term-pane'];
  return {
    list: all('[data-sidebar="sidebar"] h2').map((h) => h.textContent).join(),
    marked: all('nav[aria-label="Sections"] [aria-current="page"], nav[aria-label="Tabs"] [aria-current="page"]').map((b) => (b.getAttribute('aria-label') || b.textContent).replace(/, .*/, '')).join(), // without its count
    row: all('[data-sidebar="content"] [aria-current="page"]').map((b) => b.textContent).join(),
    page: PAGES.filter((css) => all(css).length).join(),
    heading: all('[data-slot="sidebar-inset"] h1, .phone h1').map((h) => h.textContent).join(),
    title: document.title.replace(/^\(\d+\) /, ''),
    address: location.search,
  };
});
const where = async (page) => {
  let last = '', now = '';
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(250);
    now = JSON.stringify(await read(page));
    if (now === last && JSON.parse(now).title) return JSON.parse(now);
    last = now;
  }
  return JSON.parse(now);
};
const same = async (page, want, how) => assert.deepEqual(await where(page), want, how);
// a link pasted into a new tab of the same browser
const pasted = async (page, want) => {
  const tab = await page.context().newPage();
  tab.setDefaultTimeout(8000);
  tab.on('pageerror', (e) => errors.push(e.message));
  await tab.goto(`${BASE}/${want.address}`);
  await same(tab, want, `pasted ${want.address}`);
  await tab.close();
};
const rail = (page, name) => page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name, exact: true });

await check('desktop: every rail button, then Back, Forward, reload and a pasted link agree', async () => {
  await desk.goto(BASE);
  const seen = [await where(desk)];
  for (const name of ['Chats', 'Files', 'Apps', 'Board', 'Connectors', 'Settings']) {
    await rail(desk, name).click();
    const at = await where(desk);
    assert.equal(at.marked, name);
    assert.ok(at.list && at.page, `${name}: ${JSON.stringify(at)}`);
    seen.push(at);
    await desk.reload();
    await same(desk, at, `reload of ${name}`);
    await pasted(desk, at);
  }
  for (const at of seen.slice(0, -1).reverse()) { await desk.goBack(); await same(desk, at, `Back to ${at.address || 'Home'}`); }
  for (const at of seen.slice(1)) { await desk.goForward(); await same(desk, at, `Forward to ${at.address}`); }
});

const phone = await open(SIZES.phone);
const tab = (page, name) => page.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name, exact: true });
await check('phone: every tab and a settings row, then Back, Forward, reload and a pasted link agree', async () => {
  await phone.goto(BASE);
  for (const name of ['Home', 'Chats', 'Board', 'Apps', 'More']) {
    await tab(phone, name).tap();
    const at = await where(phone);
    assert.equal(at.marked, name);
    await phone.reload();
    await same(phone, at, `reload of ${name}`);
    await pasted(phone, at);
  }
  const list = await where(phone);
  for (const row of ['Connectors', 'Appearance']) {
    await phone.locator('.settings-row', { hasText: row }).tap();
    const at = await where(phone);
    assert.equal(at.heading.split(',').at(-1), row);
    await phone.reload();
    await same(phone, at, `reload of ${row}`);
    await pasted(phone, at);
    await phone.goBack();
    await same(phone, list, `Back from ${row}`);
    await phone.goForward();
    await same(phone, at, `Forward to ${row}`);
    await phone.getByRole('button', { name: 'Back', exact: true }).tap();
    await same(phone, list, `the Back button of ${row}`);
  }
});

const graphPage = `?app=_tasks&ticket=${run.id}`;
const graph = (page) => page.getByRole('group', { name: 'Pipeline run' }).first();
const leave = (page) => page.getByRole('alertdialog', { name: 'Leave without saving?' });
const palette = async (page, text, option) => {
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill(text);
  await page.getByRole('option', { name: option }).first().waitFor();
  await page.keyboard.press('Enter');
};

await check('unsaved text on a settings screen holds you until you say, and Back from the graph returns to the screen', async () => {
  await desk.goto(`${BASE}/${graphPage}`);
  await graph(desk).waitFor();
  await rail(desk, 'Settings').click();
  await desk.locator('[data-sidebar="sidebar"]').getByRole('button', { name: 'OpenCode settings' }).click();
  await desk.getByRole('button', { name: 'Config file' }).click();
  const box = desk.locator('.opencode-editor').getByRole('textbox', { name: 'Config file' });
  await box.fill('{ "model": "acme/unsaved" }');
  const at = desk.url();
  await desk.goBack(); // towards Settings' first screen, and the graph behind it
  await leave(desk).getByRole('button', { name: 'Stay' }).click();
  assert.equal(desk.url(), at);
  assert.match(await box.inputValue(), /acme\/unsaved/);
  await rail(desk, 'Board').click();
  await leave(desk).getByRole('button', { name: 'Leave without saving' }).click();
  await leave(desk).waitFor({ state: 'detached' });
  await desk.waitForURL(/app=_tasks/);
  await desk.locator('.tasks-pane').waitFor();
  await desk.goBack();
  await desk.locator('.settings-screen').getByRole('button', { name: 'Config file' }).waitFor();
  assert.equal(desk.url(), at);
  assert.equal(await leave(desk).count(), 0, 'nothing is unsaved any more');
});

await check('a notice’s Open works over a graph’s full view, which does not come along', async () => {
  await desk.goto(`${BASE}/${graphPage}`);
  await graph(desk).getByRole('button', { name: 'Full view' }).click();
  const full = desk.getByRole('dialog', { name: 'Pipeline run' });
  await full.locator('.live-node').first().waitFor();
  await post(`/agents/api/sessions/${session.id}/send`, { text: 'run the tests' });
  await desk.locator('.notice').getByRole('button', { name: 'Open' }).first().click();
  await desk.waitForURL(new RegExp(`s=${session.id}`));
  await full.waitFor({ state: 'detached' });
  await desk.locator('.chat-pane').waitFor();
  assert.equal((await where(desk)).marked, 'Chats');
  await desk.getByRole('button', { name: 'Deny', exact: true }).first().click();
});

await check('Back over a graph’s full view leaves the ticket and closes it', async () => {
  await desk.goto(`${BASE}/?app=_tasks`);
  await desk.goto(`${BASE}/${graphPage}`);
  await graph(desk).getByRole('button', { name: 'Full view' }).click();
  await desk.getByRole('dialog', { name: 'Pipeline run' }).waitFor();
  await desk.goBack();
  await desk.getByRole('dialog', { name: 'Pipeline run' }).waitFor({ state: 'detached' });
});

await check('the panel closed on the Board: the header leads around, Back and reload keep their place, and it opens on Board', async () => {
  await desk.goto(`${BASE}/?app=_tasks`);
  const board = desk.getByRole('region', { name: 'Board', exact: true }).first();
  await board.getByRole('region', { name: 'Backlog' }).waitFor();
  await desk.keyboard.press('Control+b');
  await board.getByRole('button', { name: 'Workflows' }).click();
  await desk.waitForURL(/view=workflows/);
  await desk.reload();
  await desk.waitForURL(/view=workflows/);
  await desk.goBack();
  await desk.waitForURL(/\?app=_tasks$/);
  if (!await desk.locator('[data-slot="sidebar"][data-state="expanded"]').count()) await desk.keyboard.press('Control+b');
  await rail(desk, 'Board').waitFor();
  const at = await where(desk);
  assert.deepEqual([at.marked, at.list, at.row.startsWith('Board')], ['Board', 'Board', true]);
});

const PLACES = ['', '?new=1', `?s=${session.id}`, '?path=places-repo', `?path=places-repo&s=${session.id}`, '?app=_apps', '?app=_tasks', '?app=_tasks&view=workflows', graphPage,
  '?set=connectors', '?set=skills', '?set=providers', '?set=appearance', `?chat=${session.chat}`, `?memory=${encodeURIComponent(REPO)}`];
await check('every page, narrowed to a phone and widened again, is the same page', async () => {
  for (const place of PLACES) {
    await desk.goto(`${BASE}/${place}`);
    const wide = await where(desk);
    await desk.setViewportSize(SIZES.phone.viewport);
    await desk.locator('.phone').waitFor();
    const narrow = await where(desk);
    assert.ok(narrow.marked || narrow.heading || narrow.page, `${place} on a phone: ${JSON.stringify(narrow)}`);
    await desk.setViewportSize(SIZES.desktop.viewport);
    await desk.locator('.phone').waitFor({ state: 'detached' });
    await same(desk, wide, `${place || 'Home'} after the round trip`);
  }
});

await check('the Board with a project and a filter, then a ticket, then a chat, then Back three times', async () => {
  await desk.goto(BASE);
  await rail(desk, 'Board').click();
  await desk.getByRole('list', { name: 'Filter by project' }).getByRole('button', { name: 'Places repo' }).click();
  const filter = desk.getByLabel('Filter tickets');
  await filter.fill('ticket to');
  const board = await where(desk);
  assert.match(board.address, /bproject=places/);
  await desk.locator('.ticket-card', { hasText: 'A ticket to open' }).click();
  const ticket = await where(desk);
  await palette(desk, 'Places chat', /Places chat/);
  await desk.waitForURL(/[?&]s=/);
  await desk.goBack();
  await same(desk, ticket, 'first Back: the ticket');
  await desk.goBack();
  await same(desk, board, 'second Back: the Board');
  assert.equal(await filter.inputValue(), 'ticket to');
  await desk.goBack();
  assert.equal((await where(desk)).marked, 'Home', 'third Back: where you were before the Board');
  await desk.goForward();
  await same(desk, board, 'Forward: the Board again');
  assert.equal(await filter.inputValue(), 'ticket to');
});

// what can be used without a mouse has a name a screen reader can say
const unnamed = (page) => page.evaluate(() => [...document.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="switch"], [role="separator"][tabindex], [role="combobox"]')]
  .filter((el) => el.checkVisibility() && !el.closest('[inert], [aria-hidden="true"]') && el.getAttribute('aria-hidden') !== 'true')
  .filter((el) => !(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.textContent.trim() || el.getAttribute('title') || el.labels?.length || el.getAttribute('placeholder')))
  .map((el) => el.outerHTML.slice(0, 160)));
const focused = (page) => page.evaluate(() => (document.activeElement === document.body ? '' : document.activeElement.getAttribute('aria-label') || document.activeElement.textContent.trim()));

await check('every control on every page has a name', async () => {
  for (const page of [desk, phone]) for (const place of PLACES) {
    await page.goto(`${BASE}/${place}`);
    await where(page);
    assert.deepEqual(await unnamed(page), [], `${place || 'Home'} at ${page.viewportSize().width}`);
  }
});

await check('by keyboard: the rail and the lists lead everywhere, and focus stays on what you pressed', async () => {
  await desk.goto(BASE);
  for (const name of ['Chats', 'Files', 'Apps', 'Board', 'Connectors', 'Settings', 'Home']) {
    await rail(desk, name).focus();
    await desk.keyboard.press('Enter');
    assert.equal((await where(desk)).marked, name);
    assert.equal(await focused(desk), name);
  }
  for (const [name, row] of [['Board', 'Pipelines'], ['Connectors', 'Skills'], ['Settings', 'Appearance']]) {
    await rail(desk, name).press('Enter');
    const item = desk.locator('[data-sidebar="content"]').getByRole('button', { name: row, exact: true });
    await item.focus();
    await desk.keyboard.press('Enter');
    assert.match((await where(desk)).row, new RegExp(row));
    assert.equal(await focused(desk), row);
  }
  await desk.goto(`${BASE}/${graphPage}`);
  const button = graph(desk).getByRole('button', { name: 'Full view' });
  await button.press('Enter');
  const full = desk.getByRole('dialog', { name: 'Pipeline run' });
  await full.waitFor();
  assert.ok(await full.evaluate((el) => el.contains(document.activeElement)), 'focus moves into the full view');
  await desk.keyboard.press('Escape');
  await full.waitFor({ state: 'detached' });
  assert.equal(await focused(desk), 'Full view', 'and back to its button');
});

await check('both looks, light and dark, on both sizes', async () => {
  for (const [size, options] of Object.entries(SIZES)) for (const look of ['obsidian', 'classic', 'graphite']) for (const theme of ['light', 'dark']) {
    const page = await open({ ...options, reducedMotion: 'reduce' }, { 'homebot-theme': theme, 'homebot-look': look });
    for (const [name, place] of [['board', '?app=_tasks'], ['settings', '?set=appearance'], ['connectors', '?set=connectors'], ['graph', graphPage]]) {
      await page.goto(`${BASE}/${place}`);
      await where(page);
      const shown = await page.evaluate(() => [document.documentElement.classList.contains('dark'), document.documentElement.dataset.look || 'classic', document.documentElement.scrollWidth <= innerWidth]);
      assert.deepEqual(shown, [theme === 'dark', look, true], `${name} ${size} ${look} ${theme}`);
      await page.screenshot({ path: `${SHOTS}/places-${name}-${size}-${look}-${theme}.png` });
    }
    await page.context().close();
  }
});

await post(`/agents/api/pipelines/${run.id}/stop`, {});
await post('/agents/api/pipelines', { project: 'places', steps: [] });
clean();
await browser.close();
if (errors.length) console.log('page errors:', errors);
assert.deepEqual([failed, errors], [[], []]);
