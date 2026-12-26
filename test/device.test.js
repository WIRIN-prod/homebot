import test from 'node:test';
import assert from 'node:assert/strict';
import { device } from '../lib/device.js';

test('a session is named after its browser and system', () => {
  assert.equal(device('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'), 'Chrome on Linux');
  assert.equal(device('Mozilla/5.0 (Linux; Android 16; Pixel; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0 Mobile Safari/537.36'), 'Homebot app on Android');
  assert.equal(device('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/604.1'), 'Safari on iPhone');
  assert.equal(device('curl/8.5'), 'Unknown device');
});
