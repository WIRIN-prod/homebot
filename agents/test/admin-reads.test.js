// Administrators reading other people's chats, and the audit log's list, export and retention.
// Needs TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAudit } from '../audit-check.js';
import { createAudit } from '../audit.js';
import { filtersOf } from '../audit-log.js';
import { project, run, setup, url } from './two-orgs.js';

const reads = async (s) => (await run(s.dbUrl, "select * from audit where action = 'chat.read' order by id"));
const forget = (s) => run(s.dbUrl, "delete from audit where action = 'chat.read'");

// ann: a chat in team Red's project that she has not shared, and one of her own. bob leads Blue, dave leads Red.
async function chats(t) {
  const s = await setup(t);
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'admin' });
  await s.teams.setMember(s.admin.who, { team: s.blue, person: s.bob.id, role: 'admin' });
  const red = s.folder('red'), own = s.folder('own');
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [project('red', red, s.red), project('own', own)] }), 200);
  const team = await s.chat(s.ann, 'red', red, 'walrus in the team'), private_ = await s.chat(s.ann, 'own', own, 'walrus of my own');
  await s.workspace.saved();
  await forget(s).catch(() => {});
  return { s, team, private_ };
}

test('each way of reading another’s chat makes exactly one record, and without one it stays shut', { skip: !url }, async (t) => {
  t.mock.method(console, 'error', () => {});
  const { s, team, private_ } = await chats(t);
  const ways = (id) => ['events', 'last', 'older', 'inside'].map((w) => `/api/chats/${id}/${w}`);
  for (const [reader, ids] of [[s.admin, [team.id, private_.id]], [s.dave, [team.id]]]) {
    for (const id of ids) {
      for (const way of ways(id)) {
        const before = (await reads(s)).length;
        assert.equal(await s.status(reader, way), 200, `${reader.email} ${way}`);
        const after = await reads(s);
        assert.equal(after.length, before + 1, `${reader.email} ${way}`);
        const row = after.at(-1);
        assert.deepEqual([row.user_id, row.target, row.result], [reader.id, `chat=${id} whose=${s.ann.id}`, 'allowed']);
      }
    }
    const before = (await reads(s)).length;
    const found = (await s.json(reader, '/api/chats/others?q=walrus')).chats;
    assert.deepEqual(found.map((c) => c.id).sort(), [...ids].sort(), reader.email);
    assert.deepEqual((await reads(s)).slice(before).map((r) => r.target).sort(), ids.map((id) => `chat=${id} whose=${s.ann.id} via=search`).sort());
    // the list says which there are and none of their words, so it is not a reading
    const listed = (await s.json(reader, '/api/chats/others')).chats;
    assert.deepEqual(listed.map((c) => c.id).sort(), [...ids].sort());
    assert.ok(!JSON.stringify(listed).includes('walrus'));
    assert.equal((await reads(s)).length, before + ids.length);
    // and nothing of theirs turns up among one's own
    assert.deepEqual((await s.json(reader, '/api/chats/search?q=walrus')).chats, []);
  }
  // their own chat is no reading, and they write in it as before
  assert.equal(await s.status(s.ann, `/api/chats/${team.id}/older`), 200);
  assert.deepEqual((await s.json(s.ann, '/api/chats/others')).chats ?? [], []);

  await run(s.dbUrl, 'revoke insert on audit from homebot_app');
  const count = (await reads(s)).length;
  for (const way of [...ways(team.id), '/api/chats/others?q=walrus']) {
    const r = await s.ask(s.admin, way);
    assert.equal(r.status, 503, way);
    assert.ok(!(await r.text()).includes('walrus'), way);
  }
  assert.equal((await reads(s)).length, count);
});

test('no administrator reads another organisation’s or another team’s chats, and none writes in them', { skip: !url }, async (t) => {
  const { s, team, private_ } = await chats(t);
  // another organisation's administrator, another team's lead, a member, a viewer; a team's lead for what is outside its projects
  for (const [who, id] of [[s.eve, team.id], [s.eve, private_.id], [s.bob, team.id], [s.bob, private_.id], [s.vic, team.id], [s.dave, private_.id]]) {
    for (const way of ['events', 'last', 'older', 'inside']) assert.equal(await s.status(who, `/api/chats/${id}/${way}`), 404, `${who.email} ${way}`);
  }
  for (const who of [s.eve, s.bob]) {
    assert.deepEqual((await s.json(who, '/api/chats/others')).chats, [], who.email);
    assert.deepEqual((await s.json(who, '/api/chats/others?q=walrus')).chats, [], who.email);
  }
  assert.equal(await s.status(s.ann, '/api/chats/others'), 403, 'a member has no such screen');
  assert.equal((await reads(s)).length, 0);

  for (const reader of [s.admin, s.dave]) {
    for (const [route, body] of [[`/api/chats/${team.id}/stop`, {}], [`/api/chats/${team.id}/answer`, { askId: 'x', decision: 'allow' }], [`/api/chats/${team.id}/control`, { action: 'compact' }], [`/api/chats/${team.id}/unqueue`, { queueId: 'x' }], [`/api/chats/${team.id}/restart`, {}]]) {
      assert.equal(await s.status(reader, route, body), 403, `${reader.email} ${route}`);
    }
    for (const [route, body] of [[`/api/sessions/${team.sid}/send`, { text: 'x' }], [`/api/sessions/${team.sid}/close`, {}]]) assert.ok([403, 404].includes(await s.status(reader, route, body)), route);
    assert.ok([403, 404].includes(await s.status(reader, '/api/sessions', { chat: team.id })));
  }

  // out of the team, the project's chats are out of its lead's reach
  assert.equal(await s.status(s.admin, '/api/projects', { projects: s.workspace.projects().map((p) => (p.id === 'red' ? { ...p, team: '' } : p)) }), 200);
  await s.workspace.saved();
  assert.equal(await s.status(s.dave, `/api/chats/${team.id}/older`), 404);
});

test('everyone but a person alone is told once that administrators read chats', { skip: !url }, async (t) => {
  const s = await setup(t);
  assert.equal((await s.json(s.ann, '/api/account')).tellReads, true);
  assert.equal(await s.status(s.ann, '/api/account/notice', {}), 200);
  assert.equal((await s.json(s.ann, '/api/account')).tellReads, false);
  assert.equal((await s.json(s.eve, '/api/account')).tellReads, false, 'alone in their organisation');
});

test('the log is filtered, exported safely and kept as long as it is set to', { skip: !url }, async (t) => {
  const s = await setup(t);
  const record = createAudit(s.db);
  await record({ action: 'team.make', org: s.admin.who.org, user: s.ann.id, target: '=HYPERLINK("x")', address: '10.0.0.1' });

  const all = await s.json(s.admin, '/api/audit');
  assert.ok(all.actions.includes('team.make') && all.days === 365 && all.min === 90);
  const mine = (await s.json(s.admin, `/api/audit?person=${s.ann.id}&action=team.make&result=allowed&from=2000-01-01&to=2999-12-31`)).rows;
  assert.deepEqual(mine.map((r) => [r.person, r.target, r.address]), [[s.ann.email, '=HYPERLINK("x")', '10.0.0.1']]);
  assert.deepEqual((await s.json(s.admin, '/api/audit?to=2000-01-01')).rows, []);
  for (const bad of ['person=x', 'from=2026-02-31', 'result=ok']) assert.equal(await s.status(s.admin, `/api/audit?${bad}`), 400, bad);
  assert.equal(await s.status(s.ann, '/api/audit'), 403);
  assert.ok(!(await s.json(s.eve, '/api/audit')).rows.some((r) => r.action === 'team.make'), 'another organisation’s log is its own');

  const csv = await (await s.ask(s.admin, '/api/audit/export?format=csv&action=team.make')).text();
  assert.ok(csv.startsWith('"id","at","actor"') && csv.includes(`"'=HYPERLINK(""x"")"`), csv);
  const lines = (await (await s.ask(s.admin, '/api/audit/export?format=jsonl')).text()).trim().split('\n').map(JSON.parse);
  assert.ok(lines.some((r) => r.action === 'audit.export' && r.target === 'format=jsonl'), 'the export is recorded');
  assert.equal(await s.status(s.ann, '/api/audit/export'), 403);

  assert.equal(await s.status(s.admin, '/api/audit/retention', { days: 89 }), 400);
  assert.equal(await s.status(s.ann, '/api/audit/retention', { days: 90 }), 403);
  assert.equal(await s.status(s.admin, '/api/audit/retention', { days: 90 }), 200);
  assert.equal((await s.json(s.admin, '/api/audit')).days, 90);
  assert.ok((await s.json(s.admin, '/api/audit?action=audit.retention')).rows.some((r) => r.target === 'days=90'));

  // age everything behind the trigger's back and re-chain, then clear
  await run(s.dbUrl, "update audit set at = at - interval '100 days'");
  await run(s.dbUrl, `do $$ declare a audit; h bytea; o uuid; begin
    for o in select org_id from audit_chain loop
      h := '';
      for a in select * from audit where org_id = o order by id loop
        a.prev := h; h := homebot_audit_hash(a);
        update audit set prev = a.prev, hash = h where id = a.id;
      end loop;
      update audit_chain set last = h where org_id = o;
    end loop;
  end $$`);
  assert.ok((await s.db.query('select homebot_audit_purge() as n'))[0].n > 0);
  const left = (await s.json(s.admin, '/api/audit')).rows;
  assert.deepEqual(left.map((r) => [r.action, r.actor]), [['audit.purge', 'server']]);
  assert.match(left[0].target, /^rows=\d+ days=90$/);
  assert.deepEqual(await checkAudit(s.dbUrl), []);
});

test('a filter is a filter or refused', () => {
  assert.deepEqual(filtersOf(new URLSearchParams('from=2026-01-02&action=chat.read&other=1')), { action: 'chat.read', from: '2026-01-02' });
  assert.throws(() => filtersOf(new URLSearchParams("action=x' or 1=1")), /makes no sense/);
});
