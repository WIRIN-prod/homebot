// Against a real Postgres: TEST_DATABASE_URL=postgres://postgres:testonly@127.0.0.1:15435/postgres npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createStore as storeOn } from '../store.js';
import { createDb, migrate } from '../db.js';

const url = process.env.TEST_DATABASE_URL;
const createStore = (at) => storeOn(createDb(at));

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

// each of these gets a database of its own, dropped afterwards
async function fresh(t) {
  const name = `t${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = async (sql) => { const c = new pg.Client({ connectionString: url }); await c.connect(); try { await c.query(sql); } finally { await c.end(); } };
  await admin(`create database ${name}`);
  t.after(() => admin(`drop database ${name} with (force)`));
  const at = new URL(url);
  at.pathname = `/${name}`;
  return at.href;
}
const owner = async (at, sql) => { const c = new pg.Client({ connectionString: at }); await c.connect(); try { return (await c.query(sql)).rows; } finally { await c.end(); } };

test('an empty database gets every table and one organisation, once, even when two processes start together', { skip: !url }, async (t) => {
  const at = await fresh(t);
  const [a, b] = [createDb(at), createDb(at)];
  await Promise.all([a.ready(), b.ready()]);
  await a.close(); await b.close();
  const again = createDb(at);
  await again.ready();
  assert.equal((await owner(at, 'select 1 from orgs')).length, 1);
  assert.deepEqual((await owner(at, 'select id from schema_migrations order by id')).map((r) => r.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27]);
  await again.close();
});

test("today's database keeps its chats", { skip: !url }, async (t) => {
  const at = await fresh(t);
  await owner(at, `create table chats (key text primary key, provider text not null, cwd text not null, title text not null,
    created bigint not null, version text not null, gone boolean not null default false, copied timestamptz not null default now());
    create table items (chat text not null references chats on delete cascade, seq int not null,
    id text not null, parent text not null, body json not null, primary key (chat, seq));
    insert into chats (key, provider, cwd, title, created, version) values ('claude:old', 'claude', '/x', 'Old', 1, 'v1');
    insert into items values ('claude:old', 0, 'u', '', '{"id":"u","kind":"user","text":"kept"}')`);
  const store = createStore(at);
  assert.deepEqual(await store.load('claude:old', 'v1'), [{ id: 'u', kind: 'user', text: 'kept' }]);
  await store.close();
});

test('a migration that fails halfway leaves nothing of itself and runs again once fixed', { skip: !url }, async (t) => {
  const at = await fresh(t);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-migrations-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const dir = pathToFileURL(`${folder}/`);
  fs.writeFileSync(path.join(folder, '001_a.sql'), 'create table a (n int);');
  fs.writeFileSync(path.join(folder, '002_b.sql'), 'create table b (n int); insert into a values (1); select nope();');
  await assert.rejects(migrate(at, dir), /002_b\.sql/);
  assert.deepEqual(await owner(at, "select to_regclass('b') as b, (select count(*)::int from a) as n"), [{ b: null, n: 0 }]);
  fs.writeFileSync(path.join(folder, '002_b.sql'), 'create table b (n int);');
  await migrate(at, dir);
  assert.deepEqual((await owner(at, 'select id from schema_migrations order by id')).map((r) => r.id), [1, 2]);
});

test('the service sees only its own organisation and person, and cannot switch that off', { skip: !url }, async (t) => {
  const at = await fresh(t);
  const db = createDb(at);
  await db.ready();
  const [{ id: org }] = await owner(at, 'select id from orgs');
  const [{ id: other }] = await owner(at, "insert into orgs (name) values ('Other') returning id");
  const person = async (o, email, role) => {
    const [{ id }] = await owner(at, `insert into users (org_id, email) values ('${o}', '${email}') returning id`);
    await owner(at, `insert into memberships (org_id, user_id, role) values ('${o}', '${id}', '${role}');
      insert into auth_sessions (token_hash, org_id, user_id, expires) values (decode(md5('${email}'), 'hex'), '${o}', '${id}', now())`);
    return id;
  };
  const admin = await person(org, 'a@example.test', 'admin');
  const member = await person(org, 'm@example.test', 'member');
  const stranger = await person(other, 's@example.test', 'admin');
  const seen = (who, table) => db.as(who, async (c) => (await c.query(`select * from ${table}`)).rows.length);
  assert.equal(await seen({ org, user: member }, 'users'), 2);
  assert.equal(await seen({ org, user: member }, 'auth_sessions'), 1);
  assert.equal(await seen({ org, user: admin }, 'auth_sessions'), 2);
  assert.equal(await seen({ org, user: stranger }, 'auth_sessions'), 0, "another organisation's admin is nobody here");
  assert.equal((await db.query('select 1 from users')).length, 0, 'nobody named, nothing seen');
  await assert.rejects(db.as({ org, user: admin }, (c) => c.query(`insert into teams (org_id, name) values ('${other}', 'x')`)), /row-level security/);
  await assert.rejects(db.query('alter table users disable row level security'), /must be owner/);
  await assert.rejects(db.query('set role postgres'), /permission denied/);
  await assert.rejects(db.query('select * from schema_migrations'), /permission denied/);
  await db.close();
});

test('with no database, or none reachable, nobody is let in', async () => {
  for (const [at, why] of [[undefined, /Set DATABASE_URL/], ['postgres://nobody:x@127.0.0.1:1/none', /cannot be reached/]]) {
    let ran = false;
    await assert.rejects(createDb(at).as({ org: 'x' }, () => { ran = true; }), (e) => e.status === 503 && why.test(e.message));
    assert.equal(ran, false);
  }
});
