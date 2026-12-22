import test from 'node:test';
import assert from 'node:assert/strict';
import { plain } from '../hub.js';

test('plain: a reply becomes a readable one-line preview', () => {
  const reply = '## Found it\n\nThe check in `hub.js` ran **twice**:\n\n- one on open\n- one on [reload](x.js)\n\n```js\nconst open = 1;\n```\nDone.';
  assert.equal(plain(reply), 'Found it: The check in hub.js ran twice: one on open one on reload Done.');
  assert.equal(plain('1. first\n2) second'), 'first second');
  assert.equal(plain('```\nunclosed code'), 'unclosed code', 'only code: the code, never an empty line');
  assert.equal(plain('```diff\n-a\n+b\n```'), '-a +b');
  assert.equal(plain('#42 is fixed.'), '42 is fixed.', 'a # with no space is not a heading');
  assert.equal(plain('2026. was the year'), '2026. was the year', 'a year is not a list number');
  assert.equal(plain('# Title:'), 'Title:');
  assert.equal(plain('plain text'), 'plain text');
});
