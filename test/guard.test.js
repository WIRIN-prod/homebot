import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readCapped, sameOrigin, terminalAccess } from '../lib/guard.js';
import { sandboxHeaders } from '../lib/files.js';

const ok = { signedIn: true, password: 'x'.repeat(16), uri: '/api/sessions', method: 'GET', origin: null, host: 'homebot.local:18443' };
const status = (over) => terminalAccess({ ...ok, ...over }).status;

test('SVG and HTML are sandboxed, other files are not', () => {
  for (const e of ['.svg', '.html', '.htm']) assert.match(sandboxHeaders(e)['content-security-policy'], /^sandbox; default-src 'none'/);
  assert.deepEqual(sandboxHeaders('.pdf'), {});
});
test('origin must match host exactly, port included', () => {
  assert.equal(sameOrigin('https://homebot.local:18443', 'homebot.local:18443'), true);
  assert.equal(sameOrigin('https://homebot.local:8443', 'homebot.local:18443'), false);
  assert.equal(sameOrigin('null', 'homebot.local:18443'), false);
  assert.equal(sameOrigin(null, 'homebot.local:18443'), false);
});
test('terminal access', () => {
  assert.equal(status({}), 200);
  assert.equal(status({ signedIn: false }), 401);
  assert.equal(status({ password: 'x'.repeat(15) }), 403);
  assert.equal(status({ uri: '/ws?s=a' }), 403);                      // websocket needs an Origin
  assert.equal(status({ uri: '/ws?s=a', origin: 'https://homebot.local:18443' }), 200);
  assert.equal(status({ method: 'POST' }), 403);                      // writes need an Origin
  assert.equal(status({ method: 'DELETE', origin: 'https://evil.test' }), 403);
  assert.equal(status({ origin: 'https://evil.test' }), 403);         // a wrong Origin is refused even on reads
});

test('a body is read only up to its limit', async () => {
  const post = (body) => new Request('http://x/', { method: 'POST', body });
  assert.equal(await readCapped(post('{"password":"x"}'), 4096), '{"password":"x"}');
  assert.equal(await readCapped(post('x'.repeat(4097)), 4096), null);
  assert.equal(await readCapped(new Request('http://x/'), 4096), '');
});
