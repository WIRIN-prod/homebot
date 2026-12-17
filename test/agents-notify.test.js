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

test('a server notice is shown once per device, and those from before its first look never', async () => {
  const { unshown } = await import('../lib/notify.js');
  const [a, b, c] = [{ id: 1 }, { id: 2 }, { id: 3 }];
  assert.deepEqual(unshown(null, [a, b]), { fresh: [], last: 2 });
  assert.deepEqual(unshown(2, [a, b, c]), { fresh: [c], last: 3 });
  assert.deepEqual(unshown(3, [a, b, c]), { fresh: [], last: 3 });
  assert.deepEqual(unshown(3, []), { fresh: [], last: 3 }); // the service restarted: nothing comes back
  assert.deepEqual(unshown(null, []), { fresh: [], last: 0 }); // opened before any notice: the first one is news
  assert.deepEqual(unshown(0, [a]), { fresh: [a], last: 1 });
});
