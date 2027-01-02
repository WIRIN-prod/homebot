// Run against the local Next production preview with a disposable AUTH_SECRET.
// External requests and service APIs are intercepted, including sign-in attempts.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { signIdentity } from '../lib/auth.js';

const origin = 'http://127.0.0.1:' + Number(process.env.UX_PORT || 4322);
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
      if (url.pathname === '/api/read') return route.fulfill({ json: file });
      return route.fulfill({ json: { entries: [file], setUp: true, mail: true, errors: [], projects: [], sessions: [],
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
