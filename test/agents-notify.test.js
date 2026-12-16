const test = require('node:test');
const assert = require('node:assert/strict');

test('a notification headline names the chat: "Done: …" or "Needs you: …"', async () => {
  const { headline } = await import('../lib/notify.js');
  assert.equal(headline({ kind: 'done', agent: 'claude', label: 'Fix the login', session: 'web2' }), 'Done: Fix the login');
  assert.equal(headline({ kind: 'blocked', agent: 'claude', label: 'Fix the login', session: 'web2' }), 'Needs you: Fix the login');
  assert.equal(headline({ kind: 'done', agent: 'claude', session: 'web2' }), 'Done: web2');
});

test('notifications are on by default in the Android app and opt-in in a browser', async () => {
  const { notifyOn } = await import('../lib/notify.js');
  assert.equal(notifyOn({ inApp: true, stored: null }), true);
  assert.equal(notifyOn({ inApp: true, stored: 'on' }), true);
  assert.equal(notifyOn({ inApp: true, stored: 'off' }), false);
  assert.equal(notifyOn({ inApp: false, stored: null }), false);
  assert.equal(notifyOn({ inApp: false, stored: 'on' }), true);
  assert.equal(notifyOn({ inApp: false, stored: 'off' }), false);
});
