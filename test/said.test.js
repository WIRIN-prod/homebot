import { test } from 'node:test';
import assert from 'node:assert/strict';
import { said } from '../lib/said.js';

test('an error shown to a person carries its request id', () => {
  assert.equal(said({ error: 'No.', request: 'abc' }, 'x'), 'No. (request abc)');
  assert.equal(said({}, 'Could not.'), 'Could not.');
});
