// What the Admin screens ask for: someone's sessions and running work, workspaces and their rules.
// Needs TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { idOf } from '../places.js';
import { createSpaceRules } from '../space-rules.js';
import { project, setup, url } from './two-orgs.js';

// stands in for places.js: a workspace each for ann and for team Red's project, and one of another organisation's
function stand(made) {
  const space = (id, state = 'running') => ({ id, state, runtime: 'runc', limits: { cpus: 2, memoryMb: 4096, diskGb: 10 }, disk: { used: 0 }, memoryBytes: 5 });
  return {
    isolated: true, list: [], stop: async () => {}, of: () => ({}),
    async all() { return this.list.map((id) => space(id)); },
    halt: async (id) => { made.push(['halt', id]); return space(id, 'asleep'); },
    sleep: async () => ({ slept: false }),
    remake: async (id, who, team) => { made.push(['remake', id, team?.team || '']); },
  };
}

test('an administrator sees where someone is signed in and ends it; nobody else does', { skip: !url }, async (t) => {
  const s = await setup(t);
  const found = await s.json(s.admin, `/api/people/one?id=${s.ann.id}`);
  assert.deepEqual([found.sessions.length, found.chats, found.tickets, found.pipelines], [1, 0, 0, 0]);
  assert.equal(await s.status(s.bob, `/api/people/one?id=${s.ann.id}`), 403);
  assert.equal(await s.status(s.eve, `/api/people/one?id=${s.ann.id}`), 404, 'another organisation');
  assert.equal(await s.status(s.eve, '/api/people/sessions/end', { id: s.ann.id }), 404);
  assert.equal(await s.status(s.admin, '/api/people/sessions/end', { id: s.admin.id }), 409, 'your own are ended under Account');
  assert.equal(await s.status(s.admin, '/api/people/sessions/end', { id: s.ann.id, session: found.sessions[0].id }), 200);
  assert.equal(await s.status(s.ann, '/api/account'), 403, 'signed out');
  assert.equal((await s.json(s.admin, `/api/people/one?id=${s.ann.id}`)).sessions.length, 0);
});

test('workspaces and their rules: an administrator all, a team’s its own', { skip: !url }, async (t) => {
  const made = [], spaces = stand(made);
  const s = await setup(t, { server: { spaces } });
  const org = s.admin.who.org;
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'admin' });
  await s.json(s.admin, '/api/projects', { projects: [project('red-app', s.folder('red'), s.red)] });
  const anns = idOf('u', org, s.ann.id), reds = idOf('p', org, 'red-app');
  spaces.list = [anns, reds, idOf('u', s.eve.who.org, s.eve.id)];
  const seen = async (p) => (await s.json(p, '/api/workspaces')).workspaces.map((w) => w.id).sort();

  assert.deepEqual(await seen(s.admin), [anns, reds].sort());
  assert.deepEqual(await seen(s.dave), [reds]);
  assert.equal(await s.status(s.ann, '/api/workspaces'), 403);
  assert.equal(await s.status(s.dave, '/api/workspaces/stop', { id: anns }), 404);
  assert.equal(await s.status(s.admin, '/api/workspaces/stop', { id: spaces.list[2] }), 404);
  assert.equal(await s.status(s.dave, '/api/workspaces/stop', { id: reds }), 200);
  assert.deepEqual(made.at(-1), ['halt', reds]);

  // a team's administrator holds their team's to a list; the limits and the organisation's rules are not theirs
  made.length = 0;
  assert.equal(await s.status(s.dave, '/api/space-rules', { limits: {}, only: null, allow: [] }), 403);
  assert.equal(await s.status(s.dave, '/api/space-rules', { team: s.blue, only: null }), 403);
  assert.equal(await s.status(s.eve, '/api/space-rules', { team: s.red, only: null }), 404, 'another organisation');
  assert.equal(await s.status(s.admin, '/api/space-rules', { team: s.red, limits: { memoryMb: 1024 } }), 200);
  assert.equal(await s.status(s.dave, '/api/space-rules', { team: s.red, limits: { memoryMb: 100000 }, only: ['1.2.3.4'] }), 200);
  assert.equal(await s.status(s.admin, '/api/space-rules', { limits: { cpus: 1, memoryMb: 2048 } }), 200);
  assert.equal(await s.status(s.admin, '/api/space-rules', { limits: { memoryMb: 1 } }), 400);
  assert.equal(await s.status(s.admin, '/api/space-rules', { only: ['1.2.3.4'] }), 400);
  // each saving made the workspaces it holds for again
  assert.deepEqual(made.filter(([, id]) => id === anns), [['remake', anns, '']], 'a team’s rules leave people’s own');
  assert.equal(made.filter(([, id]) => id === reds).length, 3);

  const rules = createSpaceRules(s.db);
  assert.deepEqual(await rules.choiceFor(s.ann.who, { project: 'red-app', team: s.red }), { limits: { cpus: 1, memoryMb: 1024 }, only: ['1.2.3.4'], allow: [] });
  assert.deepEqual(await rules.choiceFor(s.ann.who, null), { limits: { cpus: 1, memoryMb: 2048 }, only: null, allow: [] });
});

test('a team administrator’s save keeps limits being saved at the same time', { skip: !url }, async (t) => {
  const s = await setup(t);
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'admin' });
  const rules = createSpaceRules(s.db);
  await rules.save(s.admin.who, { team: s.red, limits: { memoryMb: 4096 } }, true);
  const other = new pg.Client({ connectionString: s.dbUrl });
  await other.connect();
  await other.query('begin');
  await other.query(`update space_rules set rules = jsonb_set(rules, '{limits}', '{"memoryMb": 1024}') where team_id = $1`, [s.red]);
  const saving = rules.save(s.dave.who, { team: s.red, limits: { memoryMb: 100000 }, only: ['1.2.3.4'] }, false);
  saving.catch(() => {});
  for (let i = 0; i < 200; i += 1) {
    if ((await other.query("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount) break;
    await new Promise((ok) => setTimeout(ok, 25));
  }
  await other.query('commit');
  await saving;
  await other.end();
  assert.deepEqual((await rules.all(s.admin.who))[s.red], { limits: { memoryMb: 1024 }, only: ['1.2.3.4'], allow: [] });
});
