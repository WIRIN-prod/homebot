import test from 'node:test';
import assert from 'node:assert/strict';
import { arrows } from '../lib/arrows.js';

test('arrows move between the visible rows and stop at the ends', () => {
  const focused = [], row = (id, shown = true) => ({ id, matches: () => true, getClientRects: () => (shown ? [1] : []), focus: () => focused.push(id) });
  const rows = [row('a'), row('b', false), row('c')], list = { querySelectorAll: () => rows };
  const press = (key, target, more = {}) => { let stopped = false; arrows('x')({ key, target, currentTarget: list, preventDefault: () => { stopped = true; }, ...more }); return stopped; };
  assert.equal(press('ArrowDown', rows[0]), true); // over the hidden one
  assert.equal(press('ArrowDown', rows[2]), false);
  assert.equal(press('End', rows[0]), true);
  assert.equal(press('ArrowDown', rows[0], { altKey: true }), false);
  assert.equal(press('a', rows[0]), false);
  assert.deepEqual(focused, ['c', 'c']);
});
