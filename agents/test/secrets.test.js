// The secret store. All but the first test need TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hide, hideKnown, remember } from '../hide.js';
import { createNotices } from '../notices.js';
import { rotateKey } from '../rotate-key.js';
import { decrypt, encrypt, keyId } from '../secrets.js';
import { run, setup, url } from './two-orgs.js';

const VALUE = 'FAKE-value-"quoted" 9f3a/+';

test('a row opens only as itself, and what is hidden is hidden', () => {
  const master = crypto.randomBytes(32);
  const row = { id: 'i', org_id: 'o', kind: 'team', owner: 't', name: 'TOKEN' };
  const sealed = { ...row, ...encrypt(master, row, VALUE) };
  assert.equal(decrypt(master, sealed), VALUE);
  assert.equal(sealed.master, keyId(master));
  assert.ok(!sealed.value.includes(Buffer.from('FAKE-value')));
  for (const moved of ['id', 'org_id', 'kind', 'owner', 'name']) assert.throws(() => decrypt(master, { ...sealed, [moved]: 'x' }), moved);
  for (const field of ['value', 'data_key']) {
    const bytes = Buffer.from(sealed[field]);
    bytes[bytes.length - 1] ^= 1;
    assert.throws(() => decrypt(master, { ...sealed, [field]: bytes }), field);
  }
  assert.throws(() => decrypt(crypto.randomBytes(32), sealed), 'another key');

  remember(VALUE);
  for (const form of [VALUE, JSON.stringify(VALUE), encodeURIComponent(VALUE)]) assert.ok(!hide(`got ${form}`).includes('9f3a'), form);
  const token = `ghp_${'a1'.repeat(20)}`;
  assert.equal(hide(token), '•••', 'a key by its look');
  assert.equal(hideKnown(token), token, 'code an agent reads is not guessed at');
  const notices = createNotices();
  notices.add({ kind: 'failed', title: VALUE, text: `failed with ${VALUE}` });
  assert.ok(!JSON.stringify(notices.list()).includes('9f3a'));
});

const audit = (s) => run(s.dbUrl, "select action, result, user_id, target from audit where action like 'secret.%' order by id");

async function withSecrets(t) {
  t.mock.method(console, 'error', () => {});
  const s = await setup(t);
  const store = s.server.secrets, file = path.join(s.dir, 'master.key');
  const cwd = s.folder('red');
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [{ id: 'red', label: 'red', cwd, team: s.red }] }), 200);
  assert.equal(await s.status(s.admin, '/api/teams/members', { team: s.red, person: s.dave.id, role: 'admin' }), 200);
  return { ...s, store, file, cwd };
}

test('who may set, list, use and remove a secret', { skip: !url }, async (t) => {
  const s = await withSecrets(t);
  const { admin, ann, bob, dave, vic, eve, store } = s;
  const mine = { kind: 'person', name: 'TOKEN' }, team = { kind: 'team', owner: s.red, name: 'TOKEN' };
  const project = { kind: 'project', owner: 'red', name: 'TOKEN' }, org = { kind: 'org', name: 'MODEL_KEY' };

  assert.equal(await s.status(ann, '/api/secrets', { ...mine, value: VALUE }), 200);
  assert.equal(fs.statSync(s.file).mode & 0o777, 0o600, 'the first secret makes the key');
  assert.equal(await s.status(dave, '/api/secrets', { ...team, value: 'team-value' }), 200);
  assert.equal(await s.status(dave, '/api/secrets', { ...project, value: 'project-value' }), 200);
  assert.equal(await s.status(admin, '/api/secrets', { ...org, value: 'org-value' }), 200);

  await run(s.dbUrl, "update memberships set role = 'viewer' where user_id = $1", [vic.id]);
  // nobody else's: not another person, not another team, not a mere member, not a viewer, not another organisation
  const refused = [[ann, team], [ann, project], [ann, org], [bob, team], [bob, project], [vic, mine], [vic, team],
    [eve, team], [eve, project], [bob, { ...mine, owner: ann.id }], [admin, { ...mine, owner: ann.id }], [eve, { ...org, owner: admin.who.org }]];
  for (const [who, secret] of refused) {
    for (const [route, body] of [['/api/secrets', { ...secret, value: 'x' }], ['/api/secrets/remove', secret]]) {
      assert.ok([403, 404].includes(await s.status(who, route, body)), `${who.email} ${route} ${JSON.stringify(secret)}`);
    }
  }

  const listed = async (who) => (await s.json(who, '/api/secrets')).secrets.map((x) => `${x.kind} ${x.name}`);
  assert.deepEqual(await listed(ann), ['person TOKEN']);
  assert.deepEqual(await listed(dave), ['project TOKEN', 'team TOKEN']);
  assert.deepEqual(await listed(bob), []);
  assert.deepEqual(await listed(eve), []);
  assert.deepEqual(await listed(admin), ['org MODEL_KEY', 'project TOKEN', 'team TOKEN'], 'not somebody’s own');
  assert.ok(!(await (await s.ask(ann, '/api/secrets')).text()).includes('9f3a'), 'never the value');

  // using one: work done for whoever may
  assert.equal(await store.read(ann.who, mine), VALUE);
  assert.equal(await store.read(ann.who, team), 'team-value');
  assert.equal(await store.read(ann.who, project), 'project-value');
  assert.equal(await store.read(bob.who, org), 'org-value');
  for (const [who, secret] of [[bob, team], [vic, team], [eve, team], [bob, project], [admin, { ...mine, owner: ann.id }], [eve, { ...org, owner: admin.who.org }]]) {
    await assert.rejects(store.read(who.who, secret), /No such secret/, `${who.email} ${secret.kind}`);
  }
  const [{ by, used }] = (await s.json(ann, '/api/secrets')).secrets;
  assert.equal(by, ann.email);
  assert.ok(used);

  // the database says the same by itself
  const seen = (who) => s.db.as(who.who, async (c) => (await c.query('select kind from secrets order by kind')).rows.map((r) => r.kind));
  assert.deepEqual(await seen(bob), ['org']);
  assert.deepEqual(await seen(vic), []);
  assert.deepEqual(await seen(eve), []);
  assert.equal(await s.db.as(ann.who, async (c) => (await c.query("delete from secrets where kind <> 'person'")).rowCount), 0);

  const log = await audit(s);
  assert.ok(log.some((r) => r.action === 'secret.use' && r.result === 'allowed' && r.user_id === ann.id));
  assert.ok(log.some((r) => r.action === 'secret.use' && r.result === 'refused' && r.user_id === bob.id));
  assert.ok(log.some((r) => r.action === 'secret.set' && r.target.endsWith(`kind=team owner=${s.red}`)));
  assert.ok(!JSON.stringify(log).includes('value'));

  // no plain value anywhere in the database, in any of the ways it might be written down
  const tables = await run(s.dbUrl, "select table_name from information_schema.tables where table_schema = 'public'");
  let dump = '';
  for (const { table_name: name } of tables) dump += JSON.stringify(await run(s.dbUrl, `select x::text from ${name} x`));
  assert.ok(dump.includes('MODEL_KEY'), 'the dump has the rows');
  for (const value of [VALUE, 'team-value', 'project-value', 'org-value']) {
    for (const form of [value, Buffer.from(value).toString('hex'), Buffer.from(value).toString('base64')]) assert.ok(!dump.includes(form), value);
  }

  // a value that cannot be recorded is not handed out
  await run(s.dbUrl, 'revoke insert on audit from homebot_app');
  await assert.rejects(store.read(ann.who, mine), /audit log/);
  await run(s.dbUrl, 'grant insert on audit to homebot_app');

  // replaced, removed, and gone with its project or its person
  assert.equal(await s.status(ann, '/api/secrets', { ...mine, value: 'second' }), 200);
  assert.equal(await store.read(ann.who, mine), 'second');
  assert.equal(await s.status(ann, '/api/secrets/remove', mine), 200);
  assert.equal(await s.status(ann, '/api/secrets/remove', mine), 404);
  assert.equal(await s.status(admin, '/api/projects', { projects: [] }), 200);
  await s.workspace.saved();
  assert.deepEqual(await run(s.dbUrl, "select 1 from secrets where kind = 'project'"), []);
  await store.set(ann.who, { ...mine, value: 'x' });
  await store.forget(ann.id);
  assert.deepEqual(await run(s.dbUrl, "select 1 from secrets where kind = 'person'"), []);
});

test('a moved row, changed bytes and a missing or wrong key are refused, and nothing is written over', { skip: !url }, async (t) => {
  const s = await withSecrets(t);
  const { ann, bob, store, file } = s;
  const mine = { kind: 'person', name: 'TOKEN' };
  await store.set(ann.who, { ...mine, value: VALUE });
  assert.equal(await store.check(), null);

  await run(s.dbUrl, 'update secrets set owner = $1', [bob.id]);
  await assert.rejects(store.read(bob.who, mine), /was changed/);
  await run(s.dbUrl, 'update secrets set owner = $1, value = set_byte(value, 30, (get_byte(value, 30) + 1) % 256)', [ann.id]);
  await assert.rejects(store.read(ann.who, mine), /was changed/);

  const good = fs.readFileSync(file, 'utf8'), before = await run(s.dbUrl, 'select * from secrets');
  for (const [put, why] of [[null, /missing/], [`${crypto.randomBytes(32).toString('base64')}\n`, /not the one/], ['short\n', /not valid/]]) {
    if (put === null) fs.rmSync(file); else fs.writeFileSync(file, put);
    assert.match(await store.check(), why);
    await assert.rejects(store.set(ann.who, { ...mine, value: 'other' }), why);
    await assert.rejects(store.set(ann.who, { kind: 'person', name: 'MORE', value: 'other' }), why);
    await assert.rejects(store.read(ann.who, mine), why);
    assert.equal(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, put, 'the key file is left alone');
    await assert.rejects(rotateKey(s.dbUrl, file));
  }
  fs.writeFileSync(file, good);
  assert.deepEqual(await run(s.dbUrl, 'select value, data_key, master from secrets'), before.map(({ value, data_key, master }) => ({ value, data_key, master })));
});

test('the master key is replaced, also after stopping halfway, with the store in use', { skip: !url }, async (t) => {
  const s = await withSecrets(t);
  const { ann, store, file } = s;
  const secret = (n) => ({ kind: 'person', name: `S${n}` });
  for (let n = 0; n < 5; n += 1) await store.set(ann.who, { ...secret(n), value: `value-${n}` });
  const old = fs.readFileSync(file, 'utf8').trim();
  const oldRows = await run(s.dbUrl, 'select * from secrets');

  await assert.rejects(rotateKey(s.dbUrl, file, { batch: 2, stopAfter: 1 }), /stopped/);
  const masters = async () => (await run(s.dbUrl, 'select master, count(*)::int as n from secrets group by master order by n')).map((r) => r.n);
  assert.deepEqual(await masters(), [2, 3]);
  const both = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(both.length, 2);
  assert.equal(both[1], old);
  for (let n = 0; n < 5; n += 1) assert.equal(await store.read(ann.who, secret(n)), `value-${n}`, 'both keys open meanwhile');
  await store.set(ann.who, { ...secret(5), value: 'value-5' });

  assert.equal(await rotateKey(s.dbUrl, file, { batch: 2 }), 3);
  assert.equal(fs.readFileSync(file, 'utf8').trim(), both[0], 'the same new key, and only it');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(await masters(), [6]);
  for (let n = 0; n < 6; n += 1) assert.equal(await store.read(ann.who, secret(n)), `value-${n}`);
  const kept = fs.readdirSync(s.dir).filter((f) => f.endsWith('.old'));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(s.dir, kept[0]), 'utf8').trim(), old);
  // the old key opens nothing now
  const [row] = await run(s.dbUrl, 'select * from secrets where name = $1', ['S0']);
  assert.throws(() => decrypt(Buffer.from(old, 'base64'), row));
  assert.equal(decrypt(Buffer.from(old, 'base64'), oldRows.find((r) => r.name === 'S0')), 'value-0', 'though it still opens an old backup');
  assert.ok((await run(s.dbUrl, "select 1 from audit where action = 'secret.rotate-key' and actor = 'server'")).length);
});
