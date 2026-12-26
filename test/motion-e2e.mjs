// Motion, on both sizes: nothing runs when the device asks for reduced motion, and a busy button keeps its width. Needs test/stage.sh up.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [];
const check = async (name, fn) => { await fn(); console.log('ok -', name); };
const post = (page, path, body) => page.evaluate(([p, b]) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.status), [path, body]);
async function open(extra) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...extra });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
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

const SIZES = {
  desktop: { viewport: { width: 1400, height: 860 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
};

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

    const busy = await open(extra);
    await check(`${size}: a busy button keeps its width, shows a spinner and keeps its name`, async () => {
      let release;
      const held = new Promise((r) => { release = r; });
      await busy.route('**/account/password', async (route) => { await held; await route.fulfill({ status: 400, json: { error: 'no' } }); });
      if (size === 'phone') await busy.goto(`${BASE}/?set=security`);
      else {
        await busy.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Customize' }).click();
        await busy.getByRole('tab', { name: 'Account' }).or(busy.getByRole('button', { name: 'Account', exact: true })).first().click();
      }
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
