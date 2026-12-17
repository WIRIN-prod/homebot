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

test('a chat notice is left out when you look at that chat, when it is closed, and once its question is answered', async () => {
  const { current } = await import('../lib/notify.js');
  const at = (state) => [{ key: 's_1', session: 's_1', state }];
  const asks = { kind: 'blocked', key: 's_1', session: 's_1' }, done = { ...asks, kind: 'done' };
  assert.equal(current(asks, at('blocked'), ''), true);
  assert.equal(current(asks, at('working'), ''), false);
  assert.equal(current(done, at('idle'), 's_2'), true);
  for (const n of [asks, done]) { assert.equal(current(n, at('blocked'), 's_1'), false); assert.equal(current(n, [], ''), false); }
  assert.equal(current({ kind: 'apps', key: 'notice:1' }, [], undefined), true); // about no chat: always
});

test('a kind that is off is not wanted, the main switch turns every kind off, and all are on by default', async () => {
  const { KINDS, channelOf, wanted } = await import('../lib/notify.js');
  const sent = ['done', 'blocked', 'usage', 'board', 'failed'].map((kind) => ({ kind }));
  assert.deepEqual(sent.map(channelOf), KINDS.map(([kind]) => kind)); // every notice has its switch
  const kept = (choice) => sent.filter((n) => wanted(choice, n)).map((n) => n.kind);
  assert.deepEqual(kept({ on: true, off: [] }), ['done', 'blocked', 'usage', 'board', 'failed']);
  assert.deepEqual(kept({ on: true, off: ['finished', 'apps'] }), ['blocked', 'usage', 'board']);
  assert.deepEqual(kept({ on: false, off: [] }), []);
});

test('each kind of notification has its own channel in the Android app, and the app knows them all', async () => {
  const { channelOf } = await import('../lib/notify.js');
  const channels = [
    [{ kind: 'blocked', key: 's_1' }, 'needs_you'], [{ kind: 'blocked', key: 't_1' }, 'needs_you'],
    [{ kind: 'done', key: 's_1' }, 'finished'], [{ kind: 'done', key: '%3' }, 'finished'], [{ kind: 'board', key: 'notice:3' }, 'board'],
    [{ kind: 'failed', key: 'notice:1' }, 'apps'], [{ kind: 'apps', key: 'notice:4' }, 'apps'], [{ kind: 'usage', key: 'notice:2' }, 'usage'],
  ];
  const java = require('node:fs').readFileSync(`${__dirname}/../android/app/src/main/java/com/homebot/app/MainActivity.java`, 'utf8');
  for (const [notice, channel] of channels) {
    assert.equal(channelOf(notice), channel);
    assert.ok(java.includes(`channel(manager, "${channel}", `), channel);
    assert.ok(require('node:fs').existsSync(`${__dirname}/../android/app/src/main/res/raw/${channel}.wav`), channel);
  }
});
