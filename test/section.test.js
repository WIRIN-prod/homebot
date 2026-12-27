import test from 'node:test';
import assert from 'node:assert/strict';
import { fitRoute, recall, remember, sectionOf } from '../lib/section.js';

const at = (r) => ({ path: null, file: '', term: '', s: '', chat: '', app: '', new: '', memory: '', tab: '', project: '', set: '', ticket: '', ...r });

test('the address names one section', () => {
  for (const [route, section] of [[{}, 'home'], [{ tab: 'overview' }, 'home'], [{ path: '' }, 'files'], [{ file: 'a.md' }, 'files'], [{ path: 'x', s: 'c1' }, 'files'], [{ file: 'a.md', app: '_tasks' }, 'files'],
    [{ s: 'c1' }, 'chats'], [{ term: 't' }, 'chats'], [{ chat: 'p' }, 'chats'], [{ new: '1' }, 'chats'], [{ memory: '/x' }, 'chats'],
    [{ app: '_tasks', ticket: 't_1' }, 'board'], [{ app: '_apps' }, 'apps'], [{ app: 'weather' }, 'apps'],
    [{ set: 'connectors' }, 'connectors'], [{ set: 'skills' }, 'connectors'], [{ set: 'plugins' }, 'connectors'], [{ set: 'providers' }, 'settings'], [{ tab: 'settings' }, 'settings'], [{ set: 'history' }, 'chats']]) {
    assert.equal(sectionOf(at(route)), section, JSON.stringify(route));
  }
});
test('on a phone the board is its tab, not a screen over Apps', () => {
  assert.deepEqual(fitRoute(at({ app: '_tasks', ticket: 't_1' }), true), at({ tab: 'board', ticket: 't_1' }));
  assert.deepEqual(fitRoute(at({ app: 'weather' }), true), at({ app: 'weather' }));
});
test('on a desktop the phone links open the matching place', () => {
  assert.deepEqual(fitRoute(at({ tab: 'board', ticket: 't_1' }), false), at({ app: '_tasks', ticket: 't_1' }));
  assert.deepEqual(fitRoute(at({ tab: 'apps' }), false), at({ app: '_apps' }));
  assert.deepEqual(fitRoute(at({ tab: 'settings' }), false), at({ tab: 'settings' }));
  assert.deepEqual(fitRoute(at({ set: 'connectors' }), false), at({ set: 'connectors' }));
  assert.deepEqual(fitRoute(at({ project: 'notes' }), false), at({ project: 'notes' }));
});
test('on a desktop a tab or settings screen under something open is dropped, so closing it does not bring it back', () => {
  assert.deepEqual(fitRoute(at({ tab: 'apps', s: 'c1' }), false), at({ s: 'c1' }));
  assert.deepEqual(fitRoute(at({ tab: 'settings', set: 'history', chat: 'p' }), false), at({ chat: 'p' }));
});
test('the old History address is under Projects on a phone, not Settings', () => {
  for (const narrow of [true, false]) assert.deepEqual(fitRoute(at({ tab: 'settings', set: 'history' }), narrow), at({ set: 'history' }));
});
test('the chats and terminals had open, newest first', () => {
  let list = remember([], at({ s: 'a' }));
  list = remember(list, at({ term: 't' }));
  list = remember(list, at({ app: 'weather' })); // not a chat: nothing to remember
  list = remember(list, at({ s: 'a' }));
  assert.deepEqual(list, [['s', 'a'], ['term', 't']]);
  assert.deepEqual(recall(list, (kind) => kind === 'term'), { term: 't' });
  assert.equal(recall(list, () => false), null);
  assert.equal(recall('junk', () => true), null);
  for (let i = 0; i < 20; i++) list = remember(list, at({ chat: String(i) }));
  assert.equal(list.length, 10);
});
test('the old names of the pop-up’s tabs lead to their settings screens', () => {
  for (const narrow of [true, false]) {
    assert.equal(fitRoute(at({ set: 'mcp' }), narrow).set, 'connectors');
    assert.equal(fitRoute(at({ set: 'skills' }), narrow).set, 'skills');
    assert.equal(fitRoute(at({ set: 'security' }), narrow).set, 'security');
    assert.equal(sectionOf(fitRoute(at({ set: 'mcp' }), narrow)), 'connectors');
  }
});
