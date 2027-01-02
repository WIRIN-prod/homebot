import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alike, cut } from '../lib/title.js';

test('a long title is cut between words and says so', () => {
  assert.equal(cut('Fix the login page'), 'Fix the login page');
  assert.equal(cut('one two three four', 12), 'one two…');
  assert.equal(cut('one two thre four', 13), 'one two thre…');
  assert.equal(cut('x'.repeat(70)), `${'x'.repeat(59)}…`);
  assert.equal(cut('a\n b'), 'a b');
  assert.ok(cut('word '.repeat(30)).length <= 60);
});

test('names that start the same way are told apart', () => {
  const a = 'Explain the message queue: consumer', b = 'Explain the message queue: producer';
  assert.deepEqual([...alike([a, b, 'Fix the login page'])], [a, b]);
  assert.equal(alike(['Short', 'Short']).size, 0);
});
