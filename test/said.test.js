import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLong, said } from '../lib/said.js';

test('an error shown to a person carries its request id', () => {
  assert.equal(said({ error: 'No.', request: 'abc' }, 'x'), 'No. (request abc)');
  assert.equal(said({}, 'Could not.'), 'Could not.');
});

test('the request id does not by itself fold a short message away', () => {
  assert.equal(isLong(said({ error: 'x'.repeat(110), request: '0123456789abcdef0123456789abcdef' })), false);
  assert.equal(isLong(said({ error: 'x'.repeat(121) })), true);
});
