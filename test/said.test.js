import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLong, requestOf, said } from '../lib/said.js';

test('an error is its sentence; its request id is kept beside it', () => {
  assert.equal(said({ error: 'No.', request: 'abc' }, 'x'), 'No.');
  assert.equal(requestOf('No.'), 'abc');
  said({ error: 'No.' }, 'x');
  assert.equal(requestOf('No.'), undefined, 'the newest answer had none');
  assert.equal(said({}, 'Could not.'), 'Could not.');
});

test('a long message folds away', () => {
  assert.equal(isLong(said({ error: 'x'.repeat(110), request: '0123456789abcdef0123456789abcdef' })), false);
  assert.equal(isLong(said({ error: 'x'.repeat(121) })), true);
});
