import test from 'node:test';
import assert from 'node:assert/strict';
import { createHub } from '../hub.js';

const KEY = 'claude:x';
function setup({ items = [{ id: 'u1', kind: 'user', text: 'hi' }], store } = {}) {
  const source = { items, version: 'v1', reads: 0 };
  const provider = {
    list: async () => (source.version === null ? [] : [{ id: 'x', cwd: '/tmp', title: 't', created: 1, updated: 1 }]),
    version: async () => source.version,
    history: async () => { source.reads++; return source.items; },
  };
  return { source, hub: createHub({ claude: provider }, { cacheMs: 0, store }), provider };
}
function memoryStore() {
  const rows = new Map();
  return {
    rows,
    async load(key, version) { const r = rows.get(key); return r && (version === undefined || r.version === version) ? r.items : null; },
    async save(key, meta, version, items) { rows.set(key, { ...meta, version, items, gone: false }); },
    async chat(key) { const r = rows.get(key); return r ? { id: key.slice(7), provider: r.provider, cwd: r.cwd, title: r.title, created: r.created, version: r.version, gone: r.gone } : null; },
    async gone(key) { rows.get(key).gone = true; },
    async kept() { return [...rows].filter(([, r]) => !r.gone).map(([key]) => key); },
    async archived() { return [...rows].filter(([, r]) => r.gone).map(([key, r]) => ({ key, ...r })); },
  };
}
const open = async (hub) => { let first; (await hub.subscribe(KEY, (e) => { first ||= e; }))(); return first; };
const settled = () => new Promise((r) => setImmediate(r));

test('an unchanged chat is read once; a changed one again', async () => {
  const { source, hub } = setup();
  await open(hub); await open(hub);
  assert.equal(source.reads, 1);
  source.version = 'v2';
  await open(hub);
  assert.equal(source.reads, 2);
  hub.close();
});

test('the database copy is used after a restart, and replaced when the chat changed', async () => {
  const store = memoryStore();
  const first = setup({ store });
  await open(first.hub); await settled();
  assert.equal(store.rows.get(KEY).version, 'v1');
  const second = setup({ store });
  assert.equal((await open(second.hub)).items[0].text, 'hi');
  assert.equal(second.source.reads, 0);
  second.source.version = 'v2'; second.source.items = [{ id: 'u2', kind: 'user', text: 'new' }];
  assert.equal((await open(second.hub)).items[0].text, 'new');
  await settled();
  assert.equal(store.rows.get(KEY).version, 'v2');
  first.hub.close(); second.hub.close();
});

test('with the database down, chats are read from the files', async () => {
  const down = async () => { throw new Error('connect ECONNREFUSED'); };
  const { hub } = setup({ store: { load: down, save: down, chat: down, gone: down, kept: down, archived: down } });
  assert.equal((await open(hub)).items[0].text, 'hi');
  assert.equal((await hub.list()).chats.length, 1);
  assert.equal(await hub.sync(), 0);
  hub.close();
});

test('the newest 100 messages come first, and older ones when asked', async () => {
  const items = Array.from({ length: 250 }, (_, n) => ({ id: `m${n}`, kind: 'user', text: `${n}` }));
  const { hub } = setup({ items });
  const first = await open(hub);
  assert.deepEqual([first.items.length, first.items[0].id, first.older], [100, 'm150', 'm150']);
  const next = await hub.older(KEY, 'm150');
  assert.deepEqual([next.items.length, next.items[0].id, next.older], [100, 'm50', 'm50']);
  const last = await hub.older(KEY, 'm50');
  assert.deepEqual([last.items.length, last.older], [50, '']);
  hub.close();
});

test('chats are copied in the background, only when new or changed', async () => {
  const store = memoryStore();
  const { source, hub } = setup({ store });
  assert.equal(await hub.sync(), 1);
  assert.equal(await hub.sync(), 0);
  source.version = 'v2';
  assert.equal(await hub.sync(), 1);
  assert.equal(source.reads, 2);
  hub.close();
});

test('a chat whose file was deleted stays in history, read-only', async () => {
  const store = memoryStore();
  const { source, hub } = setup({ store });
  await hub.sync();
  source.version = null;
  await hub.sync();
  const [kept] = (await hub.list()).chats;
  assert.deepEqual([kept.id, kept.archived, kept.title], [KEY, true, 't']);
  assert.equal((await open(hub)).items[0].text, 'hi');
  await assert.rejects(hub.send(KEY, 'more'), /deleted/);
  hub.close();
});

test('the line under a chat in the list is plain text, not markdown', async () => {
  const text = '## Done\n\nI **edited** [the note](note.md). ![tracker](https://example.invalid/p.png) Run `npm test` > now';
  const provider = { list: async () => [], open: async ({ emit }) => ({ send() { emit({ type: 'item', item: { id: 'a', kind: 'assistant', text } }); }, close() {} }) };
  const hub = createHub({ claude: { ...provider, open: async (o) => { o.emit({ type: 'id', id: 'x' }); return provider.open(o); } } });
  const key = await hub.create({ provider: 'claude', cwd: '/tmp', text: 'go' });
  assert.equal(hub.state(key).line, 'Done: I edited the note. tracker Run npm test now');
  hub.close();
});
