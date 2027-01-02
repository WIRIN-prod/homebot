// Motion, on both sizes: every move between pages fades the same way, one fade at a time; nothing runs when the device asks
// for reduced motion; a header stays put while its page loads; and a busy button keeps its width. Needs test/stage.sh up.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [];
const check = async (name, fn) => { await fn(); console.log('ok -', name); };
const post = (page, path, body) => page.evaluate(([p, b]) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.status), [path, body]);
async function open(extra, before) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...extra });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await before?.(page);
  await page.goto(BASE);
  assert.equal(await post(page, '/api/auth/login', { email: 'stage@example.test', password: 'stage-passphrase-0123' }), 200);
  await page.reload();
  return page;
}
// what is moving: the page's own animations, and one of each endless kind put there, so a screen with nothing busy still proves something
const moving = (page) => page.evaluate(() => {
  const probe = document.body.appendChild(document.createElement('div'));
  probe.innerHTML = '<i class="animate-spin">a</i><i class="skeleton-shimmer">b</i><i class="session-dot running animate-spin">c</i><i class="shimmer">d</i><i class="push-in">e</i><i class="pane-in">f</i>';
  const found = document.getAnimations().filter((a) => a.playState === 'running').map((a) => `${a.animationName || a.transitionProperty} on ${a.effect?.target?.className}`);
  probe.remove();
  return found;
});

// every transition that starts: its name, its time, and whether it started inside (or around) one still running
const watch = (page) => page.addInitScript(() => {
  window.__moves = [];
  addEventListener('animationstart', (e) => {
    const el = e.target;
    if (!el.matches?.('.pane-in, .push-in, .pop-out')) return;
    const nested = document.getAnimations().some((a) => { const o = a.effect?.target; return a.playState === 'running' && o && o !== el && o.matches('.pane-in, .push-in, .pop-out') && (o.contains(el) || el.contains(o)); });
    window.__moves.push({ name: e.animationName, time: getComputedStyle(el).animationDuration, nested });
  }, true);
});
// what one move started; `act` makes it and `there` says it has landed
async function move(page, act, there) {
  await page.evaluate(() => { window.__moves = []; });
  await act();
  await there.first().waitFor();
  await page.waitForTimeout(400);
  return page.evaluate(() => window.__moves);
}
const FADE = { name: 'fade-in', time: '0.15s', nested: false };
const SLIDE = { name: 'push-in', time: '0.2s', nested: false };
const same = (got, want, where) => { assert.ok(got.length > 0, `${where}: no transition`); for (const m of got) assert.deepEqual(m, want, where); };
// as Back or a link does it: the address changes and Shell reads it
const to = (page, url) => page.evaluate((u) => { history.pushState(history.state, '', u); dispatchEvent(new PopStateEvent('popstate', { state: history.state })); }, url);

const desktopMoves = (page) => {
  const rail = (name) => () => page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  const row = (name) => () => page.locator('[data-slot=sidebar-content]').getByRole('button', { name, exact: true }).click();
  const at = (css) => page.locator(css);
  return [
    ['a new chat', rail('Chats'), at('.new-chat')],
    ['files beside it', rail('Files'), at('.file-grid')],
    ['another folder', () => page.locator('.file-grid').getByRole('button', { name: 'a b' }).click(), page.locator('.file-grid').getByRole('button', { name: "it's ü" })],
    ['apps', rail('Apps'), at('.apps-home')],
    ['runs', () => page.locator('.apps-home').getByRole('button', { name: 'Runs' }).click(), page.getByRole('heading', { name: 'Runs' })],
    ['the board', rail('Board'), at('.tasks-pane')],
    ['workflows', row('Workflows'), page.getByRole('button', { name: 'Back to the board' })],
    ['pipelines', row('Pipelines'), page.locator('.tasks-pane')],
    ['board settings', row('Board settings'), page.locator('.tasks-pane')],
    ['connectors', rail('Connectors'), at('.settings-screen')],
    ['skills', row('Skills'), page.getByRole('region', { name: 'Skills' })],
    ['settings', rail('Settings'), at('.settings-screen')],
    ['another settings row', row('Appearance'), page.getByRole('region', { name: 'Appearance' })],
    ['memory', () => to(page, `/?memory=${encodeURIComponent(`${STAGE}/docs`)}`), page.getByRole('heading', { name: /Memory and rules/ })],
    ['a terminal', () => to(page, '/?term=motion'), at('.term-pane')],
    ['home', rail('Home'), at('.home')],
  ];
};

const SIZES = {
  desktop: { viewport: { width: 1400, height: 860 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
};

execFileSync('tmux', ['-L', 'tlstage', 'new-session', '-A', '-d', '-s', 'motion']);
try {
  for (const [size, extra] of Object.entries(SIZES)) {
    const page = await open({ ...extra, reducedMotion: 'reduce' });
    if (size === 'desktop') assert.equal(await post(page, '/agents/api/projects', { projects: [{ id: 'docs', label: 'Docs', cwd: `${STAGE}/docs` }] }), 200);
    await check(`${size}: reduced motion leaves nothing running on Home, a chat and the board`, async () => {
      await page.goto(size === 'phone' ? `${BASE}/?tab=overview` : BASE);
      await page.locator(size === 'phone' ? '.phone-pager' : '.home').waitFor();
      assert.deepEqual(await moving(page), [], 'Home');
      await page.goto(`${BASE}/?new=docs`);
      await page.getByRole('textbox', { name: 'Message' }).fill('hello');
      await page.keyboard.press('Escape');
      await page.getByLabel('Send', { exact: true }).click();
      await page.locator('.chat-pane').waitFor();
      assert.deepEqual(await moving(page), [], 'a chat');
      if (size === 'phone') await page.goto(`${BASE}/?tab=board`);
      else { await page.goto(BASE); await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Board/ }).click(); }
      await page.locator('.tasks-pane').first().waitFor();
      assert.deepEqual(await moving(page), [], 'the board');
    });
    await page.context().close();

    const still = await open({ ...extra, reducedMotion: 'reduce' }, watch);
    const moved = await open(extra, watch);
    for (const [name, page, check1] of [['every move between pages fades the same way, one at a time', moved, same], ['with reduced motion none does', still, (got, want, where) => assert.deepEqual(got, [], where)]]) {
      await check(`${size}: ${name}`, async () => {
        await page.goto(BASE);
        if (size === 'desktop') {
          await page.locator('.home').waitFor();
          for (const [where, act, there] of desktopMoves(page)) check1(await move(page, act, there), FADE, where);
          // the chat that stays is not mounted again, and its list does not flash
          await move(page, () => page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Chats/ }).click(), page.locator('.new-chat, .chat-pane, .term-pane'));
          await move(page, () => to(page, `/?new=docs`), page.locator('.new-chat'));
          await page.locator('.new-chat').evaluate((el) => { el.kept = true; });
          await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Files/ }).click();
          await page.locator('.file-grid').waitFor();
          assert.equal(await page.locator('.new-chat').evaluate((el) => el.kept), true, 'the chat stayed');
        } else {
          const tab = (label) => () => page.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name: label }).click();
          const back = () => page.getByRole('button', { name: 'Back', exact: true }).last().click();
          // tabs keep their swipe
          assert.deepEqual(await move(page, tab('Board'), page.locator('.tasks-pane')), [], 'a tab');
          check1(await move(page, () => page.locator('.tasks-pane').getByRole('button', { name: 'Workflows' }).click(), page.getByRole('button', { name: 'Back to the board' })), FADE, 'workflows');
          check1(await move(page, () => page.getByRole('button', { name: 'Back to the board' }).click(), page.locator('.tasks-pane h2')), FADE, 'back to the board');
          await move(page, tab('More'), page.getByRole('button', { name: 'Connectors' }));
          // pushed screens keep their slide
          check1(await move(page, () => page.getByRole('button', { name: 'Connectors' }).click(), page.locator('.settings-screen')), SLIDE, 'a pushed screen');
          check1(await move(page, () => page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Skills' }).click(), page.locator('.settings-screen')), FADE, 'another part');
          await move(page, back, page.getByRole('button', { name: 'Connectors' }));
          await page.goto(`${BASE}/?path=`);
          await page.locator('.file-grid').waitFor();
          check1(await move(page, () => page.locator('.phone-screen .file-grid').getByRole('button', { name: 'a b' }).click(), page.locator('.file-grid').getByRole('button', { name: "it's ü" })), FADE, 'another folder');
        }
      });
      await page.context().close();
    }

    // the page's code is held back, so its placeholder is on screen long enough to measure
    // a phone's Board and Apps are tabs, built with the app: there it is opened cold, and only that page's code (`mark`) is held
    for (const [name, url, header, mark] of [
      ['the board', size === 'phone' ? '/?tab=board' : '/?app=_tasks', '.tasks-pane > header', size === 'phone' && 'Back to the board'],
      ['apps', size === 'phone' ? '/?tab=apps' : '/?app=_apps', '.apps-home > header', size === 'phone' && 'apps-dash'],
      ['the apps overview', '/?app=_overview', '.apps-dashboard > header'],
      ['memory', `/?memory=${encodeURIComponent(`${STAGE}/docs`)}`, 'header:has(h2:text("Memory and rules"))'],
      ['a terminal', '/?term=motion', '.term-pane > header'],
    ]) {
      await check(`${size}: the header of ${name} does not move when the page arrives`, async () => {
        const page = await open(extra);
        if (mark) await (await page.context().newCDPSession(page)).send('Network.setCacheDisabled', { cacheDisabled: true });
        await page.goto(BASE);
        await page.locator(size === 'phone' ? '.phone-pager' : '.home').waitFor();
        await page.waitForLoadState('networkidle');
        let release;
        const held = new Promise((r) => { release = r; });
        await page.route('**/_next/static/**', async (route) => {
          if (!mark) { await held; return route.continue(); }
          const response = await route.fetch();
          if ((await response.text()).includes(mark)) await held;
          await route.fulfill({ response });
        });
        if (mark) await page.goto(BASE + url); else await to(page, url);
        const waiting = page.locator('.placeholder > header').filter({ visible: true }).first();
        await waiting.waitFor();
        await page.waitForTimeout(400); // past the fade and the slide
        const before = await waiting.boundingBox();
        release();
        const real = page.locator(header).filter({ visible: true }).first();
        await real.waitFor();
        await page.waitForTimeout(1500); // its data too
        const after = await real.boundingBox();
        console.log(size, name, before.y, before.height, after.y, after.height);
        assert.deepEqual([after.y, after.height], [before.y, before.height]);
        await page.context().close();
      });
    }

    const busy = await open(extra);
    await check(`${size}: a busy button keeps its width, shows a spinner and keeps its name`, async () => {
      let release;
      const held = new Promise((r) => { release = r; });
      await busy.route('**/account/password', async (route) => { await held; await route.fulfill({ status: 400, json: { error: 'no' } }); });
      await busy.goto(`${BASE}/?set=security`);
      await busy.getByLabel('Current password').fill('stage-passphrase-0123');
      await busy.getByLabel(/New password/).fill('another-passphrase-0123');
      const button = busy.getByRole('button', { name: 'Change password' });
      const before = await button.boundingBox();
      await button.click();
      await busy.locator('button[aria-busy=true] .animate-spin').waitFor();
      assert.equal(await button.isDisabled(), true);
      const after = await button.boundingBox(); // by name, so the name is still there
      assert.deepEqual([after.width, after.height], [before.width, before.height]);
      assert.notDeepEqual(await moving(busy), [], 'without the setting the spinner turns');
      release();
      await busy.locator('button[aria-busy=true]').waitFor({ state: 'detached' });
    });
    await busy.context().close();
  }
  assert.deepEqual(errors, []);
  console.log('ok - no page errors');
} finally {
  await browser.close();
}
