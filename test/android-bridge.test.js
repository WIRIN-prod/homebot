// android/app/src/main/assets/bridge.js: what the Android app runs before Homebot's scripts.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const script = readFileSync(`${__dirname}/../android/app/src/main/assets/bridge.js`, 'utf8') + "('the-key')";
function run(framed) {
  const calls = [];
  const app = new Proxy({}, { get: (_, name) => (...args) => { calls.push([name, ...args]); return name; } });
  const window = { HomebotBridge: app };
  window.top = framed ? {} : window;
  vm.runInNewContext(script, { window });
  return { native: window.HomebotNative, calls };
}

test('the top page gets the bridge, and each call carries the key', () => {
  const { native, calls } = run(false);
  assert.equal(native.version(), 'version');
  native.notify('t', 'b', 'tag');
  native.notifyAs('board', 't', 'b', 'tag', 'https://x/');
  native.watch(true, 'usage');
  assert.equal(native.noticed(7), 'noticed');
  native.setVolumeScroll(false);
  native.askNotify();
  native.canNotify();
  assert.ok(calls.every(([, key]) => key === 'the-key'));
  assert.deepEqual(calls[1], ['notifyAs', 'the-key', 'finished', 't', 'b', 'tag', null]);
});

test('a frame gets no bridge', () => assert.equal(run(true).native, undefined));
