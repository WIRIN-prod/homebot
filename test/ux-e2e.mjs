// Run against the local Next production preview with a disposable AUTH_SECRET.
// External requests and service APIs are intercepted, including sign-in attempts.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { signIdentity } from '../lib/auth.js';

const origin = 'http://127.0.0.1:' + Number(process.env.UX_PORT || 4322);
const LONG = 'Migrate customer notifications to the new queue: the producer side, then the consumer side';
// one reply in two parts, with a tool between them
const REPLY = [{ id: '1', kind: 'user', text: 'Fix it' }, { id: '2', kind: 'assistant', text: 'Reading first.' }, { id: '3', kind: 'tool', name: 'Read', status: 'ok', input: {}, title: 'a.js', output: '' },
  { id: '4', kind: 'assistant', text: 'Fixed.' }, { id: '5', kind: 'user', text: 'Thanks' }, { id: '6', kind: 'assistant', text: 'Done.' }];
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  for (const width of [320, 390, 844, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: width === 844 ? 390 : 720 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.startsWith('/_next/')) return route.continue();
      if (req.isNavigationRequest() && url.pathname === '/') {
        if (url.search === '?login') return route.continue();
        const identity = signIdentity({ user: 'demo', org: 'studio', can: [] });
        return route.continue({ headers: { ...req.headers(), 'x-homebot-identity': identity } });
      }
      if (url.pathname === '/api/auth/login') return route.fulfill({ status: 400, json: { error: 'Test error' } });
      if (url.pathname === '/tmux/api/sessions') return route.fulfill({ json: [] });
      const file = { path: 'README.md', name: 'README.md', kind: 'markdown', content: '# Project' };
      // slow, so what the list shows while it waits can be seen
      if (url.pathname === '/agents/api/files') return setTimeout(() => route.fulfill({ json: { files: ['src/basket.js', 'src/checkout.js'].filter((f) => f.includes(url.searchParams.get('q'))) } }).catch(() => {}), 400);
      if (url.pathname === '/agents/api/chats/c1/events') return route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ type: 'snapshot', items: REPLY, asks: [], state: 'idle', mode: 'ask', queue: [] })}\n\n` });
      if (url.pathname === '/api/read') return route.fulfill({ json: file });
      return route.fulfill({ json: { entries: [file], setUp: true, mail: true, errors: [], projects: [],
        sessions: [{ id: 's1', chat: 'c1', name: LONG, provider: 'claude', cwd: '/home/demo', state: 'idle', mode: 'ask', updated: 1 }],
        mine: [], models: [], commands: [], agents: [], ready: ['claude'], chats: [], tickets: [], apps: [],
        tasks: [], boards: {}, scopes: {}, teams: [], me: { why: {}, spaces: [] } } });
    });
    await page.goto(origin + '/?tab=overview');
    if (width < 1000) {
      for (const name of ['Chats', 'More', 'Home']) {
        await page.locator('nav[aria-label=Tabs]').getByText(name, { exact: true }).click();
        await page.locator(`.phone-pager > section:not([inert])[aria-label="${name}"]`).waitFor();
        assert.equal(await page.locator('.phone-pager > section:not([inert])').count(), 1);
      }
    }
    await page.goto(origin + '/?file=README.md');
    const copy = page.getByRole('button', { name: 'Copy file path' });
    await copy.waitFor();
    const bounds = await copy.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
    await page.goto(origin + '/?new=1');
    const input = page.locator('textarea[aria-label=Message]').last();
    await input.fill('/');
    await page.locator('.suggestions [role=option]').first().waitFor();
    await input.press('ArrowDown');
    assert.ok(await input.evaluate(el => document.getElementById(el.getAttribute('aria-activedescendant'))?.getAttribute('aria-selected') === 'true'));
    await input.press('Shift+Tab');
    assert.equal(await input.inputValue(), '/');
    // the files already found stay while a longer name is looked up, so Enter picks one instead of sending half a message
    await input.fill('see @');
    await page.locator('.suggestions [role=option]').nth(1).waitFor();
    await input.pressSequentially('bas');
    assert.deepEqual(await page.locator('.suggestions [role=option]').allInnerTexts(), ['src/basket.js']);
    await input.press('Enter');
    assert.equal(await input.inputValue(), 'see @src/basket.js ');
    // Ctrl+K inside a dialog is still ours, or the browser would leave the page for its address bar
    await input.fill('');
    await input.press('Control+k');
    await page.getByRole('dialog').waitFor();
    assert.equal(await page.evaluate(() => { const e = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }); document.querySelector('[role=dialog] input').dispatchEvent(e); return e.defaultPrevented; }), true);
    await page.goto(origin + '/?s=s1');
    await page.getByText('Done.', { exact: true }).waitFor();
    assert.deepEqual(await page.locator('.msg-who').allInnerTexts(), ['Claude', 'Claude']); // once a reply, not once a part
    const heading = await page.getByRole('heading', { name: LONG }).first().boundingBox();
    assert.ok(heading.height < 32, `a long title stays on one line, not ${heading.height}px`);
    if (width >= 1000) {
      // the session panel and the terminal panel are remembered apart
      await page.getByRole('button', { name: 'Session panel' }).click();
      assert.equal(await page.evaluate(() => localStorage.getItem('homebot-panel') || ''), '');
    } else {
      await page.goto(origin + '/?tab=projects');
      const title = await page.getByRole('heading', { name: 'Chats', exact: true }).boundingBox();
      assert.ok(title.height < 30);
    }
    await page.goto(origin + '/?login');
    await page.locator('#email').fill('example@example.invalid');
    await page.locator('#password').fill('mock-password-only');
    await page.locator('[type=submit]').click();
    await page.locator('#auth-error:focus').waitFor();
    assert.deepEqual(errors, []);
    console.log('passed', width);
    await page.close();
  }
} finally { await browser.close(); }
