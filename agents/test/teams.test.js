// Teams, the one way to owned data (row-level security behind it) and the mover. Needs TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { createAuth } from '../auth.js';
import { createDb } from '../db.js';
import { createOwned } from '../owned.js';
import { createTeams } from '../teams.js';
import { moveBack, moveIn } from '../mover.js';
import { createServer } from '../server.js';

const url = process.env.TEST_DATABASE_URL;
const run = async (at, sql, values) => { const c = new pg.Client({ connectionString: at }); await c.connect(); try { return (await c.query(sql, values)).rows; } finally { await c.end(); } };
const NOTES = 'create table notes (id text primary key, org_id uuid not null references orgs, user_id uuid not null, team_id uuid, body jsonb, n int); select homebot_protect(\'notes\')';

// an organisation with an admin, two members and a team; a second organisation with its own
async function setup(t) {
  const name = `t${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await run(url, `create database ${name}`);
  const at = new URL(url);
  at.pathname = `/${name}`;
  const db = createDb(at.href);
  t.after(async () => { await db.close(); await run(url, `drop database ${name} with (force)`); });
  await db.ready();
  const owner = (sql, values) => run(at.href, sql, values); // past row-level security, to set the scene
  await owner(NOTES);
  const org = (await owner('select id from orgs'))[0].id;
  const other = (await owner("insert into orgs (name) values ('Other') returning id"))[0].id;
  const person = async (email, role, o = org) => {
    const [{ id }] = await owner('insert into users (org_id, email) values ($1, $2) returning id', [o, email]);
    await owner('insert into memberships (org_id, user_id, role) values ($1, $2, $3)', [o, id, role]);
    return { org: o, user: id };
  };
  const admin = await person('admin@example.test', 'admin');
  const ann = await person('ann@example.test', 'member');
  const bob = await person('bob@example.test', 'member');
  const eve = await person('eve@other.test', 'admin', other);
  return { db, owner, admin, ann, bob, eve, teams: createTeams(db), notes: createOwned(db, 'notes', 'note'), person };
}
const ids = (rows) => rows.map((r) => r.id).sort();
const status = (code) => (e) => e.status === code;

test('the database itself gives no other person\'s, team\'s or organisation\'s rows', { skip: !url }, async (t) => {
  const { db, admin, ann, bob, eve, teams, notes } = await setup(t);
  const red = await teams.create(admin, { name: 'Red' });
  const blue = await teams.create(admin, { name: 'Blue' });
  await teams.setMember(admin, { team: red.id, person: ann.user, role: 'member' });
  await teams.setMember(admin, { team: blue.id, person: bob.user, role: 'member' });
  await notes.add(ann, { id: 'ann' });
  await notes.add(ann, { id: 'red', team_id: red.id });
  await notes.add(bob, { id: 'bob' });
  await notes.add(bob, { id: 'blue', team_id: blue.id });
  await notes.add(eve, { id: 'eve' });
  // no where clause at all: the check in the code left out
  const all = (who) => db.as(who, async (c) => ids((await c.query('select id from notes')).rows));
  assert.deepEqual(await all(ann), ['ann', 'red']);
  assert.deepEqual(await all(bob), ['blue', 'bob']);
  assert.deepEqual(await all(admin), ['ann', 'blue', 'bob', 'red'], 'an administrator reads their organisation only');
  assert.deepEqual(await all(eve), ['eve']);
  assert.deepEqual(await db.query('select id from notes'), [], 'nobody sees nothing');
  assert.deepEqual(await all({ org: eve.org, user: ann.user }), [], 'an organisation that is not theirs');
  for (const id of ['bob', 'blue', 'eve']) {
    assert.equal((await db.as(ann, (c) => c.query("update notes set n = 1 where id = $1", [id]))).rowCount, 0);
    assert.equal((await db.as(ann, (c) => c.query('delete from notes where id = $1', [id]))).rowCount, 0);
  }
  await assert.rejects(db.as(ann, (c) => c.query('insert into notes (id, org_id, user_id) values ($1, $2, $3)', ['x', bob.org, bob.user])), /row-level security/);
  await assert.rejects(db.as(ann, (c) => c.query('update notes set user_id = $1 where id = $2', [bob.user, 'ann'])), /row-level security/);
});

test('a record that is not yours is not found, and a viewer of a team only reads', { skip: !url }, async (t) => {
  const { admin, ann, bob, eve, teams, notes } = await setup(t);
  const red = await teams.create(admin, { name: 'Red' });
  await teams.setMember(admin, { team: red.id, person: ann.user, role: 'member' });
  await teams.setMember(admin, { team: red.id, person: bob.user, role: 'viewer' });
  await notes.add(ann, { id: 'mine', body: ['a'] });
  await notes.add(ann, { id: 'ours', team_id: red.id });
  for (const who of [bob, eve]) {
    await assert.rejects(notes.get(who, 'mine'), status(404));
    await assert.rejects(notes.change(who, 'mine', { n: 2 }), status(404));
    await assert.rejects(notes.remove(who, 'mine'), status(404));
  }
  assert.equal((await notes.get(bob, 'ours')).id, 'ours');
  await assert.rejects(notes.change(bob, 'ours', { n: 2 }), status(404));
  await assert.rejects(notes.add(bob, { id: 'y', team_id: red.id }), status(404), 'a viewer adds nothing to the team');
  await assert.rejects(notes.add(eve, { id: 'z', team_id: red.id }), status(404), 'another organisation\'s team');
  await assert.rejects(notes.add(ann, { id: 'w', team_id: 'not-an-id' }), status(404));
  await assert.rejects(notes.change(ann, 'mine', { user_id: bob.user }), /cannot be changed/);
  await assert.rejects(notes.change(ann, 'mine', { 'n = 1, n': 2 }), /not a column/);
  assert.equal((await notes.change(ann, 'mine', { n: 3 })).n, 3);
  assert.deepEqual((await notes.get(ann, 'mine')).body, ['a']);
  assert.equal((await notes.add(ann, { id: 'forced', user_id: bob.user, org_id: eve.org })).user_id, ann.user, 'the person asking owns what they add');
  assert.deepEqual(ids(await notes.list(ann)), ['forced', 'mine', 'ours']);
  await notes.remove(ann, 'mine');
  await assert.rejects(notes.get(ann, 'mine'), status(404));
});

test('a connection used again from the pool does not keep the last person', { skip: !url }, async (t) => {
  const { db, ann } = await setup(t);
  const nobody = async () => {
    for (let i = 0; i < 12; i += 1) assert.deepEqual(await db.query('select homebot_user() as u, homebot_org() as o'), [{ u: null, o: null }]);
  };
  await db.as(ann, (c) => c.query('select 1'));
  await nobody();
  await assert.rejects(db.as(ann, () => { throw new Error('halfway'); }), /halfway/);
  await nobody();
  // even the rollback failing: the connection is thrown away, not handed on
  await assert.rejects(db.as(ann, (c) => {
    const query = c.query.bind(c);
    c.query = (sql, ...rest) => (sql === 'rollback' ? Promise.reject(new Error('lost')) : query(sql, ...rest));
    throw new Error('halfway');
  }), /halfway/);
  await nobody();
});

test('teams: made, renamed, archived and staffed, by those who may', { skip: !url }, async (t) => {
  const { db, admin, ann, bob, eve, teams, notes, person } = await setup(t);
  const carol = await person('carol@example.test', 'member');
  await assert.rejects(teams.create(ann, { name: 'Mine' }), status(403));
  await assert.rejects(teams.create(admin, { name: '  ' }), status(400));
  const red = await teams.create(admin, { name: ' Red ' });
  await assert.rejects(teams.create(admin, { name: 'Red' }), status(409));
  await teams.setMember(admin, { team: red.id, person: ann.user, role: 'admin' });

  // a team administrator staffs their team and nothing more
  await teams.setMember(ann, { team: red.id, person: bob.user, role: 'member' });
  await assert.rejects(teams.rename(ann, { id: red.id, name: 'Green' }), status(403));
  await assert.rejects(teams.archive(ann, { id: red.id }), status(403));
  await assert.rejects(teams.setMember(bob, { team: red.id, person: carol.user, role: 'member' }), status(403));
  await assert.rejects(teams.removeMember(bob, { team: red.id, person: ann.user }), status(403));
  // not their team, or not their organisation: not found
  for (const who of [carol, eve]) {
    await assert.rejects(teams.setMember(who, { team: red.id, person: who.user, role: 'admin' }), status(404));
    await assert.rejects(teams.removeMember(who, { team: red.id, person: ann.user }), status(404));
    assert.deepEqual((await teams.list(who)).teams, []);
  }
  await assert.rejects(teams.rename(eve, { id: red.id, name: 'Ours' }), status(404));
  await assert.rejects(teams.setMember(admin, { team: red.id, person: eve.user, role: 'member' }), status(404));
  await assert.rejects(teams.setMember(admin, { team: red.id, person: carol.user, role: 'boss' }), status(400));

  // the database says the same, with the checks in the code left out
  const direct = (who, sql, values) => db.as(who, (c) => c.query(sql, values));
  await assert.rejects(direct(carol, "insert into team_members (org_id, team_id, user_id, role) values ($1, $2, $3, 'admin')", [carol.org, red.id, carol.user]), /row-level security/);
  await assert.rejects(direct(bob, "insert into teams (org_id, name) values ($1, 'Sneaky')", [bob.org]), /row-level security/);
  assert.equal((await direct(bob, "update team_members set role = 'admin' where user_id = $1", [bob.user])).rowCount, 0);
  assert.equal((await direct(carol, "update memberships set role = 'admin' where user_id = $1", [carol.user])).rowCount, 0);
  assert.equal((await direct(carol, 'select * from team_members')).rowCount, 0);

  const seen = await teams.list(bob);
  assert.equal(seen.teams[0].name, 'Red');
  assert.equal(seen.teams[0].manage, false);
  assert.deepEqual(seen.teams[0].members.map((m) => [m.email, m.role]), [['ann@example.test', 'admin'], ['bob@example.test', 'member']]);
  assert.deepEqual(seen.people, []);
  assert.ok((await teams.list(ann)).people.length, 'a team administrator has people to pick from');
  assert.ok((await teams.list(admin)).admin);

  // archived: still read, no longer written
  await notes.add(bob, { id: 'kept', team_id: red.id });
  await teams.rename(admin, { id: red.id, name: 'Crimson' });
  await teams.archive(admin, { id: red.id });
  assert.equal((await notes.get(bob, 'kept')).id, 'kept');
  await assert.rejects(notes.add(bob, { id: 'late', team_id: red.id }), status(404));
  await assert.rejects(teams.setMember(ann, { team: red.id, person: carol.user, role: 'member' }), status(403));
  await assert.rejects(teams.setMember(admin, { team: red.id, person: carol.user, role: 'member' }), status(409));
  await teams.archive(admin, { id: red.id, archived: false });
  await notes.add(bob, { id: 'late', team_id: red.id });

  // out of the team, out of its records, their own included
  await teams.removeMember(ann, { team: red.id, person: bob.user });
  await assert.rejects(notes.get(bob, 'kept'), status(404));
  await assert.rejects(teams.removeMember(ann, { team: red.id, person: bob.user }), status(404));
});

test('removing a person takes them out of their teams; suspending does not', { skip: !url }, async (t) => {
  const { db, owner, admin, ann, bob, teams } = await setup(t);
  const auth = createAuth(db);
  const red = await teams.create(admin, { name: 'Red' });
  for (const who of [ann, bob]) await teams.setMember(admin, { team: red.id, person: who.user, role: 'member' });
  const [{ id }] = await owner("insert into auth_sessions (token_hash, org_id, user_id, expires) values ('\\x01', $1, $2, now() + interval '1 day') returning id", [admin.org, admin.user]);
  await auth.remove({ ...admin, id }, ann.user);
  await auth.remove({ ...admin, id }, bob.user, { suspend: true });
  assert.deepEqual(await owner('select user_id from team_members'), [{ user_id: bob.user }]);
});

test('the mover: there and back, twice over, the original kept', { skip: !url }, async (t) => {
  const { db, owner, admin, ann, notes } = await setup(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mover-'));
  const file = path.join(dir, 'notes.json');
  const original = `${JSON.stringify({ notes: [{ id: 'a', tags: ['x'] }, { id: 'b', text: 'two' }] }, null, 4)}\n`;
  fs.writeFileSync(file, original, { mode: 0o600 });
  const files = [
    { name: 'notes.json', rows: (json) => ({ notes: json.notes.map((note, n) => ({ id: note.id, n, body: note })) }), json: ({ notes: rows }) => ({ notes: rows.sort((a, b) => a.n - b.n).map((r) => r.body) }) },
    { name: 'not-there.json', rows: () => ({}), json: () => ({}) },
  ];
  const copies = () => fs.readdirSync(dir).filter((f) => f.endsWith('.bak')).sort();

  assert.equal(await moveIn(db, dir, files), true);
  assert.equal(fs.readFileSync(file, 'utf8'), original, 'the original is untouched');
  assert.equal(copies().length, 1);
  assert.equal(fs.readFileSync(path.join(dir, copies()[0]), 'utf8'), original);
  assert.deepEqual(await owner('select id, user_id from notes order by id'), [{ id: 'a', user_id: admin.user }, { id: 'b', user_id: admin.user }]);
  await assert.rejects(notes.get(ann, 'a'), status(404));

  await notes.remove(admin, 'b');
  await notes.add(admin, { id: 'c', n: 2, body: { id: 'c' } });
  await moveIn(db, dir, files);
  assert.deepEqual(ids(await notes.list(admin)), ['a', 'c'], 'a second run brings nothing back');
  assert.equal(copies().length, 1);

  await moveBack(db, dir, files);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { notes: [{ id: 'a', tags: ['x'] }, { id: 'c' }] });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(copies().length, 2, 'what was there before writing back is kept too');
  await moveIn(db, dir, files);
  assert.deepEqual(ids(await notes.list(admin)), ['a', 'c']);
});

test('the mover waits for an administrator, and leaves a file it cannot read', { skip: !url }, async (t) => {
  const { db, owner, notes, admin } = await setup(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mover-'));
  fs.writeFileSync(path.join(dir, 'notes.json'), '{"notes": [');
  const files = [{ name: 'notes.json', rows: (json) => ({ notes: json.notes }), json: (x) => x }];
  await assert.rejects(moveIn(db, dir, files), /notes\.json/);
  fs.writeFileSync(path.join(dir, 'notes.json'), '{"notes": [{"id": "a"}, {"id": null}]}');
  await assert.rejects(moveIn(db, dir, files));
  assert.deepEqual(await notes.list(admin), [], 'a file goes in whole or not at all');
  await owner('delete from memberships');
  assert.equal(await moveIn(db, dir, files), false);
});

test('the team routes answer the person signed in', { skip: !url }, async (t) => {
  const { db, admin, ann, teams } = await setup(t);
  const people = { admin, ann };
  const auth = { who: async (headers) => people[headers.cookie] && { ...people[headers.cookie], id: headers.cookie } };
  const server = createServer({ hub: {}, workspace: { projects: () => [] }, key: 'k'.repeat(16), auth, db, teams });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const ask = async (who, route, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { authorization: `Bearer ${'k'.repeat(16)}`, cookie: who } });
    return { status: r.status, ...await r.json() };
  };
  assert.equal((await ask('nobody', '/api/teams')).status, 403);
  assert.equal((await ask('ann', '/api/teams', { name: 'Red' })).status, 403);
  const { id } = await ask('admin', '/api/teams', { name: 'Red' });
  assert.equal((await ask('admin', '/api/teams/rename', { id, name: 'Blue' })).status, 200);
  assert.equal((await ask('ann', '/api/teams/members', { team: id, person: ann.user, role: 'admin' })).status, 403);
  assert.equal((await ask('admin', '/api/teams/members', { team: id, person: ann.user, role: 'member' })).status, 200);
  assert.equal((await ask('ann', '/api/teams')).teams[0].name, 'Blue');
  assert.equal((await ask('admin', '/api/teams/members/remove', { team: id, person: ann.user })).status, 200);
  assert.equal((await ask('admin', '/api/teams/archive', { id })).status, 200);
  assert.equal((await ask('admin', '/api/teams')).teams[0].archived, true);
});
