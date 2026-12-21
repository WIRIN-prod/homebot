// Against a real Postgres: TEST_DATABASE_URL=postgres://postgres:testonly@127.0.0.1:15435/postgres npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../store.js';

const url = process.env.TEST_DATABASE_URL;

test('a chat is kept in order with whatever text it holds, and replaced when copied again', { skip: !url }, async () => {
  const store = createStore(url);
  const key = `claude:store-${Date.now()}`;
  const items = [{ id: 'u1', kind: 'user', text: 'nul \u0000, lone \ud800, emoji 🙂' }, { id: 'g', kind: 'tool', agent: {} }, { id: 'c', kind: 'tool', parent: 'g' }];
  assert.equal(await store.load(key), null);
  await store.save(key, { provider: 'claude', cwd: '/tmp', title: 'A chat', created: 5 }, 'v1', items);
  assert.deepEqual(await store.load(key, 'v1'), items);
  assert.equal(await store.load(key, 'v2'), null, 'an old copy is not used for a changed chat');
  assert.deepEqual(await store.load(key), items, 'but is there when the original is not');
  assert.deepEqual(await store.chat(key), { id: key.slice(7), provider: 'claude', cwd: '/tmp', title: 'A chat', created: 5, version: 'v1', gone: false });
  await store.save(key, { provider: 'claude', cwd: '/tmp', title: 'A chat', created: 5 }, 'v2', items.slice(0, 1));
  assert.equal((await store.load(key, 'v2')).length, 1);
  assert.ok((await store.kept()).includes(key));
  await store.gone(key);
  assert.ok((await store.archived()).some((c) => c.key === key));
  await store.close();
});

test('a database that is not there fails quickly', async () => {
  const store = createStore('postgres://nobody:x@127.0.0.1:1/none');
  await assert.rejects(store.load('claude:x'));
  await store.close();
});

test('search finds what was said, not tool output, and cannot be steered by wildcards', { skip: !url }, async () => {
  const store = createStore(url);
  const key = `claude:find-${Date.now()}`;
  const items = [
    { id: 'u', kind: 'user', text: 'Why is the Docker pull stuck at 99%?' },
    { id: 'a', kind: 'assistant', text: 'A stale layer. Retry with --disable-content-trust.' },
    { id: 't', kind: 'tool', text: 'docker pull output docker pull' },
    { id: 'n', kind: 'user', text: 'nul \u0000 inside docker too' },
  ];
  await store.save(key, { provider: 'claude', cwd: '/home/x', title: 'Stuck pull', created: 7 }, 'v1', items);
  const hits = (await store.search('DOCKER pull')).filter((h) => h.key === key);
  assert.equal(hits.length, 1);
  assert.deepEqual([hits[0].title, hits[0].cwd], ['Stuck pull', '/home/x']);
  assert.match(hits[0].snippet, /Docker pull stuck/);
  assert.equal((await store.search('docker too')).filter((h) => h.key === key).length, 1, 'text with a NUL is still found');
  assert.equal((await store.search('%')).filter((h) => h.key === key).length, 0, 'a % is a percent sign, not a wildcard');
  assert.equal((await store.search('99%')).filter((h) => h.key === key).length, 1);
  assert.deepEqual(await store.search('x'), [], 'one letter is too little to search for');
  // a message an act element sent is found and shown without its mark
  const marked = `claude:mark-${Date.now()}`;
  await store.save(marked, { provider: 'claude', cwd: '/home/x', title: 'Marked', created: 8 }, 'v1', [{ id: 'm', kind: 'user', text: 'Bitbucket please\n\n<answer-to>toolu_x</answer-to>' }]);
  const [hit] = (await store.search('Bitbucket please')).filter((h) => h.key === marked);
  assert.equal(hit.snippet, 'Bitbucket please');
  assert.equal((await store.search('answer-to')).filter((h) => h.key === marked).length, 0);
  await store.close();
});
