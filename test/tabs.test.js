import test from 'node:test';
import assert from 'node:assert/strict';
import { activeTabs, addTab, closeTab, groupOf, loadTabs, pruneTabs, routeOf } from '../lib/tabs.js';

test('loadTabs migrates terminal-era strings and survives junk', () => {
  assert.deepEqual(loadTabs('["a","b"]'), [{ kind: 'term', id: 'a' }, { kind: 'term', id: 'b' }]);
  for (const raw of [null, '', 'nope{', '42', '[{"kind":"evil","id":"x"}]']) assert.deepEqual(loadTabs(raw), []);
});
test('addTab dedupes and keeps 12 per group', () => {
  let t = []; for (let i = 0; i < 14; i++) t = addTab(t, { kind: 'term', id: String(i) });
  t = addTab(t, { kind: 'file', id: 'a.md' }); t = addTab(t, { kind: 'term', id: '13' });
  assert.equal(t.filter((x) => groupOf(x.kind) === 'side').length, 12);
  assert.equal(t.filter((x) => x.kind === 'file').length, 1);
});
test('addTab: opened once, at most 12 (terminal-era cases)', () => {
  const a = { kind: 'term', id: 'a' };
  assert.deepEqual(addTab([a], a), [a]);
  assert.deepEqual(addTab([a], { kind: 'term', id: 'b' }), [a, { kind: 'term', id: 'b' }]);
});
test('closeTab picks the neighbour in the same group', () => {
  const t = [{ kind: 's', id: 'a' }, { kind: 'file', id: 'f' }, { kind: 'term', id: 'b' }, { kind: 's', id: 'c' }];
  assert.deepEqual(closeTab(t, t[2], t[2]).next, { kind: 's', id: 'c' });
  assert.deepEqual(closeTab(t, t[3], t[3]).next, { kind: 'term', id: 'b' });
  assert.deepEqual(closeTab(t, t[0], t[3]).next, t[3]);
});
test('closeTab on terminal tabs (terminal-era cases)', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((id) => ({ kind: 'term', id }));
  assert.deepEqual(closeTab([a, b, c], b, b), { tabs: [a, c], next: c });
  assert.deepEqual(closeTab([a, b], b, b), { tabs: [a], next: a });
  assert.deepEqual(closeTab([a, b], a, b), { tabs: [b], next: b });
  assert.deepEqual(closeTab([a], a, a), { tabs: [], next: null });
});
test('pruneTabs drops closed sessions only once loaded, never the active one', () => {
  const t = [{ kind: 'term', id: 'gone' }, { kind: 's', id: 's_1' }, { kind: 'term', id: 'live' }];
  assert.equal(pruneTabs(t, { terms: [], chats: [], loaded: false }, null).length, 3);
  assert.deepEqual(pruneTabs(t, { terms: ['live'], chats: [], loaded: true }, t[1]).map((x) => x.id), ['s_1', 'live']);
});
test('activeTabs and routeOf round-trip', () => {
  const route = { path: null, file: 'a/b.md', term: '', s: 's_1', chat: '', app: '', new: '', memory: '' };
  const { files, side } = activeTabs(route);
  assert.deepEqual(files, { kind: 'file', id: 'a/b.md' }); assert.deepEqual(side, { kind: 's', id: 's_1' });
  assert.deepEqual(routeOf(side), { s: 's_1' });
  assert.deepEqual(activeTabs({ ...route, file: '', path: '' }).files, { kind: 'path', id: '' });
});
