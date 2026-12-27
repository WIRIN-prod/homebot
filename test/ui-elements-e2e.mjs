// The UI elements the model fills in (show_* tools), against the staging stack (test/stage.sh up), with stand-in agents.
// Failures are collected, so one run shows all of them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = 'https://localhost:18444';
const STAGE = process.env.STAGE_DIR || '/tmp/homebot-stage';
const SHOTS = process.env.SHOTS || STAGE;
const FOLDER = `${STAGE}/docs/a b`;
const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
// a picture in the chat folder (served by /api/raw) and one in uploads (outside the library on the stage)
fs.writeFileSync(`${FOLDER}/dot.png`, DOT); fs.chmodSync(`${FOLDER}/dot.png`, 0o644);
fs.mkdirSync(`${STAGE}/uploads`, { recursive: true }); fs.writeFileSync(`${STAGE}/uploads/up.png`, DOT);

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const errors = [], outside = [], failed = [];
const check = async (name, fn) => {
  try { await fn(); console.log('ok -', name); }
  catch (e) { failed.push(name); console.log('NOT OK -', name, '::', e.stack.split('\n').slice(0, 4).join(' | ')); }
};

await check('the app page has a security policy that keeps pictures, fonts and requests on the site', async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const policy = (await page.goto(BASE)).headers()['content-security-policy'] || '';
  for (const part of ["img-src 'self' data: blob:", "font-src 'self' data:", "connect-src 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'self'"]) assert.ok(policy.includes(part), `${part} in: ${policy}`);
  // the browser itself refuses an outside picture, whatever drew it
  const refused = await page.evaluate(() => new Promise((done) => {
    document.addEventListener('securitypolicyviolation', (e) => done(`${e.effectiveDirective} ${e.blockedURI}`));
    new Image().src = 'https://attacker.invalid/csp.png';
    setTimeout(() => done('not refused'), 2000);
  }));
  assert.equal(refused, 'img-src https://attacker.invalid/csp.png');
  await context.close();
});

for (const [label, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' }]]) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
  // the desktop runs in the light theme, the phone in the dark one (the app's default)
  if (label === 'desktop') await context.addInitScript(() => localStorage.setItem('homebot-theme', 'light'));
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('request', (r) => { if (!r.url().startsWith(BASE) && !r.url().startsWith('data:')) outside.push(r.url()); });
  await page.goto(BASE);
  const post = (path, body) => page.evaluate(([p, b]) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json().catch(() => ({}))), [path, body]);
  await post('/api/auth/login', { email: 'stage@example.test', password: 'stage-passphrase-0123' });
  const { session } = await post('/agents/api/sessions', { provider: 'claude', cwd: FOLDER });
  await page.goto(`${BASE}/?s=${session.id}`);
  const pane = page.locator('.chat-pane');
  const send = async (text, reply) => {
    await pane.getByRole('textbox', { name: 'Message' }).fill(text);
    await pane.getByLabel('Send', { exact: true }).click();
    await pane.locator('.msg-agent', { hasText: reply }).waitFor();
  };

  await check(`${label}: show all draws each element`, async () => {
    await send('show all', 'Here it all is.');
    await pane.locator('.ui-diagram svg').waitFor();
    assert.equal(await pane.locator('.ui-table tbody tr').count(), 3);
    await pane.locator('.ui-chart svg').waitFor();
    await pane.locator('.ui-card', { hasText: 'Build finished' }).waitFor();
    assert.equal(await pane.locator('.ui-image').count(), 2);
    await pane.locator('.ui-image').first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/ui-elements-${label}.png` });
    await pane.locator('.ui-card').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/ui-elements-card-${label}.png` });
    await pane.locator('.ui-image').first().click();
    const shown = page.locator('[data-slot=dialog-content] img');
    await shown.waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/ui-elements-dialog-${label}.png` });
    assert.ok(await shown.evaluate((i) => i.complete && i.naturalWidth > 0), 'the picture loaded full screen');
    await page.keyboard.press('Escape');
    await shown.waitFor({ state: 'detached' });
  });
  await check(`${label}: a refused picture shows the error in its step and no image`, async () => {
    await send('show bad', 'That picture could not be shown.');
    assert.equal(await pane.locator('.ui-image').count(), 2);
    // the turn's fold closes when it ends and says what failed; open it
    const fold = pane.locator('.msg-steps > button[aria-expanded="false"]', { hasText: '1 failed' }).last();
    await fold.click();
    await pane.locator('.msg-tool.error [data-slot=trace-collapsible-trigger]').last().click();
    assert.match(await pane.locator('.msg-tool.error pre').last().innerText(), /Image not found/);
  });
  await check(`${label}: files, uploads, uneven data and odd items`, async () => {
    await send('show odd', 'Odd ones shown.');
    const file = pane.locator('.ui-image img[src^="/api/raw"]');
    await file.waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('.ui-image img[src^="/api/raw"]')].every((i) => i.complete && i.naturalWidth > 0));
    await pane.locator('.ui-image-off', { hasText: 'From uploads' }).waitFor();
    assert.equal(await pane.locator('.ui-error', { hasText: 'This element couldn’t be shown' }).count(), 2);
    assert.equal(await pane.locator('.ui-chart svg').count(), 3);
    assert.ok(!(await pane.locator('.ui-chart svg').nth(2).innerHTML()).includes('NaN'), 'huge values still draw');
    assert.equal(await pane.locator('.ui-table').last().locator('tbody tr').count(), 2);
    assert.equal(await pane.locator('.ui-card', { hasText: 'Extra links' }).locator('a[href^="https://example.invalid"]').count(), 1, 'a web link the user may open');
  });
  await check(`${label}: extra keys and outside pictures in diagrams load nothing from elsewhere`, async () => {
    await pane.locator('.ui-card', { hasText: 'Extra links' }).waitFor();
    await page.waitForTimeout(1500); // diagrams draw after a moment
    assert.deepEqual(outside.filter((u) => u.includes('attacker')), [], `fetched from elsewhere: ${JSON.stringify(outside)}`);
    const bad = await page.evaluate(() => [...document.querySelectorAll('img, image, a, link, use, source, [style*="url("]')].flatMap((el) =>
      ['src', 'href', 'xlink:href', 'srcset', 'style'].map((a) => el.getAttribute(a)).filter(Boolean).map((v) => `${el.tagName} ${v}`))
      .filter((v) => /attacker|javascript:/i.test(v) || (/^(IMG|image|LINK|SOURCE|use) /.test(v) && /\/\//.test(v) && !v.includes(location.host))));
    assert.deepEqual(bad, []);
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
    assert.equal(await pane.locator('.ui-diagram .mermaid-wrap', { hasText: 'outside' }).count(), 4, 'every such diagram shown as source');
  });
  await check(`${label}: a wide table scrolls inside itself, the page does not`, async () => {
    const box = pane.locator('.ui-table').last().locator('[data-slot=table-container]');
    if (label === 'phone') assert.ok(await box.evaluate((b) => b.scrollWidth > b.clientWidth + 50), 'the table scrolls sideways');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways page scroll');
    assert.ok(await pane.locator('[data-slot=message-scroller-viewport]').evaluate((v) => v.scrollWidth <= v.clientWidth), 'no sideways chat scroll');
    await page.screenshot({ path: `${SHOTS}/ui-elements-odd-${label}.png` });
  });

  // the act elements: open in the chat until the next message you send; a tap sends the answer as that message
  const box = pane.getByRole('textbox', { name: 'Message' });
  const said = (text) => page.evaluate((t) => [...document.querySelectorAll('.chat-pane .msg-user .chat-text')].filter((b) => b.innerText.trim() === t).length, text);
  const replies = (text) => pane.locator('.msg-agent', { hasText: text }).count();
  const ask = async (text, sel) => {
    await box.fill(text);
    await pane.getByLabel('Send', { exact: true }).click();
    const el = pane.locator(sel).last();
    await el.getByText('Waiting for your answer').waitFor();
    await pane.locator('.msg-agent', { hasText: 'Shown above' }).last().waitFor(); // the turn ended: the tool did not wait
    return el;
  };
  await check(`${label}: a choice stays open, survives a reload, and a double tap sends one message`, async () => {
    let choice = await ask('ask choice', '.ui-choice');
    assert.equal(await box.getAttribute('placeholder'), 'Sending a message answers the question above');
    const [a, b] = await Promise.all(['GitHub', 'GitLab'].map((o) => choice.getByRole('button', { name: o, exact: true }).boundingBox()));
    if (label === 'phone') assert.ok(b.y >= a.y + a.height - 1 && Math.abs(a.x - b.x) < 2, `choices stack on a phone: ${JSON.stringify([a, b])}`);
    else assert.ok(Math.abs(a.y - b.y) < 2, 'choices sit side by side on a desktop');
    await choice.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/ui-ask-open-${label}.png` });
    await page.reload();
    choice = pane.locator('.ui-choice').last();
    await choice.getByText('Waiting for your answer').waitFor();
    await choice.getByRole('button', { name: 'GitHub', exact: true }).dblclick();
    await pane.locator('.msg-agent', { hasText: 'You said: GitHub' }).waitFor();
    await choice.getByText('Answered: GitHub').waitFor();
    await page.waitForTimeout(500);
    assert.equal(await said('GitHub'), 1, 'one message from the double tap');
    assert.equal(await replies('You said: GitHub'), 1);
    assert.ok(await choice.getByRole('button', { name: 'GitLab', exact: true }).isDisabled(), 'closed');
    assert.notEqual(await box.getAttribute('placeholder'), 'Sending a message answers the question above');
  });
  await check(`${label}: confirm sends its own label; a form keeps Send off until its required field is filled`, async () => {
    const confirm = await ask('ask confirm', '.ui-confirm');
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
    await pane.locator('.msg-agent', { hasText: 'You said: Delete' }).waitFor();
    await confirm.getByText('Answered: Delete').waitFor();
    const form = await ask('ask form', '.ui-form');
    const submit = form.getByRole('button', { name: 'Send', exact: true });
    assert.ok(await submit.isDisabled(), 'Send waits for the required field');
    await form.getByLabel('Name').fill('Robo');
    assert.ok(await submit.isEnabled(), 'Send is ready once Name is filled');
    await submit.click();
    await form.getByText('Answered: Name: Robo').waitFor();
    // the whole of it, not while it is still coming in; textContent, as a message scrolled out of view has no innerText (content-visibility)
    const reply = await pane.locator('.msg-agent', { hasText: 'Use git: Yes' }).textContent();
    for (const part of ['Name: Robo', 'Port: 3000', 'Use git: Yes']) assert.ok(reply.includes(part), `${part} in ${reply}`);
    assert.equal(await said('Name: Robo\nPort: 3000\nUse git: Yes'), 1);
    await form.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/ui-ask-answered-${label}.png` });
  });
  await check(`${label}: answered elements show answered after a reload, disabled`, async () => {
    await page.reload();
    await pane.locator('.ui-choice', { hasText: 'Answered: GitHub' }).waitFor();
    await pane.locator('.ui-confirm', { hasText: 'Answered: Delete' }).waitFor();
    await pane.locator('.ui-form', { hasText: 'Answered: Name: Robo' }).waitFor();
    assert.ok(await pane.locator('.ui-choice').last().getByRole('button', { name: 'GitLab', exact: true }).isDisabled());
    assert.ok(await pane.locator('.ui-confirm').last().getByRole('button', { name: 'Keep', exact: true }).isDisabled());
    assert.equal(await pane.locator('.ui-form').last().getByRole('button', { name: 'Send', exact: true }).count(), 0);
  });
  await check(`${label}: typing something else closes the element as not answered, also after a reload`, async () => {
    const choice = await ask('ask choice', '.ui-choice');
    await box.fill('Use Bitbucket instead');
    await pane.getByLabel('Send', { exact: true }).click();
    await pane.locator('.msg-agent', { hasText: 'You said: Use Bitbucket instead' }).waitFor();
    await choice.getByText('Not answered').waitFor();
    assert.ok(await choice.getByRole('button', { name: 'GitHub', exact: true }).isDisabled());
    await page.reload();
    await pane.locator('.ui-choice').last().getByText('Not answered').waitFor();
  });
  await check(`${label}: a failed send leaves the element open, and one more tap sends it`, async () => {
    const choice = await ask('ask choice', '.ui-choice');
    const sends = '**/agents/api/sessions/*/send';
    await page.route(sends, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Try that again"}' }), { times: 1 });
    const gitlab = choice.getByRole('button', { name: 'GitLab', exact: true });
    await gitlab.click();
    await pane.locator('.chat-error', { hasText: 'Try that again' }).waitFor();
    await choice.getByText('Waiting for your answer').waitFor();
    await gitlab.click();
    await choice.getByText('Answered: GitLab').waitFor();
    await pane.locator('.msg-agent', { hasText: 'You said: GitLab' }).waitFor();
  });
  await check(`${label}: a tap while the agent works waits in the queue without its mark, and Stop takes it back without putting it in the box`, async () => {
    await box.fill('ask choice and wait');
    await pane.getByLabel('Send', { exact: true }).click();
    const choice = pane.locator('.ui-choice').last();
    await choice.getByText('Waiting for your answer').waitFor();
    await choice.getByRole('button', { name: 'GitHub', exact: true }).click();
    const queued = pane.locator('.queued');
    await queued.waitFor();
    assert.equal(await queued.locator('span').nth(1).innerText(), 'GitHub');
    assert.ok(!(await pane.innerText()).includes('answer-to'), 'no mark anywhere in the chat');
    assert.ok(await choice.getByRole('button', { name: 'GitLab', exact: true }).isDisabled(), 'a queued answer does not answer again');
    await pane.getByLabel('Stop', { exact: true }).click();
    await queued.waitFor({ state: 'detached' });
    // the answer was taken back, so the question can be answered again with a tap
    await page.waitForFunction(() => { const b = [...document.querySelectorAll('.chat-pane .ui-choice')].pop()?.querySelectorAll('button'); return b && [...b].some((x) => x.textContent.trim() === 'GitLab' && !x.disabled); });
    assert.equal(await box.inputValue(), '', 'a button’s words are not typed for you');
    await choice.getByRole('button', { name: 'GitLab', exact: true }).click();
    await choice.getByText('Answered: GitLab').waitFor();
  });
  await check(`${label}: Claude's own question is still a waiting ask drawn with the same choices`, async () => {
    await box.fill('which colour');
    await pane.getByLabel('Send', { exact: true }).click();
    const waiting = pane.locator('.chat-ask');
    await waiting.locator('.ui-choice').waitFor();
    await waiting.getByRole('button', { name: /Blue/ }).click();
    await waiting.getByRole('button', { name: 'Send answer' }).click();
    await pane.locator('.msg-agent', { hasText: 'You chose Blue.' }).waitFor();
  });
  await context.close();
}
await check('no page errors and nothing loaded from elsewhere', async () => {
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
});
await browser.close();
if (failed.length) { console.log(`${failed.length} failed`); process.exit(1); }
