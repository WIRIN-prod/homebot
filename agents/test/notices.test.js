import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotices } from '../notices.js';

test('notices keep their order, get growing ids, and only the newest stay', () => {
  const notices = createNotices({ limit: 3, now: () => 1000 });
  for (const title of ['a', 'b', 'c', 'd']) notices.add({ kind: 'failed', title, text: 'x'.repeat(400), url: '/?app=a' });
  assert.deepEqual(notices.list().map((n) => [n.id, n.title]), [[1001, 'b'], [1002, 'c'], [1003, 'd']]);
  assert.deepEqual(notices.list()[0], { id: 1001, at: 1000, kind: 'failed', title: 'b', text: 'x'.repeat(300), url: '/?app=a' });
});

test('ids go on growing after a restart', () => {
  const before = createNotices({ now: () => 1000 }), after = createNotices({ now: () => 2000 });
  before.add({ kind: 'failed', title: 'a', url: '/' });
  after.add({ kind: 'failed', title: 'b', url: '/' });
  assert.ok(after.list()[0].id > before.list()[0].id);
});
