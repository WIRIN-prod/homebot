// What the cost screens read: who sees which figures, and that money of different sureness is never added up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { project, setup, url } from './two-orgs.js';

const MODEL = 'claude-sonnet-5-6';

test('a member sees their own and their team projects’ totals, a team administrator their team, an administrator all', { skip: !url }, async (t) => {
  const s = await setup(t);
  await s.status(s.ann, '/api/projects', { projects: [project('redp', s.folder('red'), s.red)] });
  const add = (who, tokens, more = {}) => s.server.spend.add({ by: who.id, team: '', project: '', ticket: '', chat: `claude:${who.email}`, agent: 'claude', account: 'server', ...more },
    [{ model: MODEL, source: `${Math.random()}`, output: tokens }]);
  const red = { team: s.red, project: 'redp' };
  add(s.ann, 100_000); // private: $1.00 estimated
  add(s.dave, 200_000, red);
  add(s.dave, 1000, { ...red, ticket: 't_1', chat: 'claude:step' });
  add(s.dave, 400_000, { team: s.red }); // in the team, in no project
  add(s.bob, 800_000, { team: s.blue, project: '=cmd' });
  await s.server.spend.saved();
  await s.sql(`insert into usage (org_id, user_id, agent, model, output, cost, sure, source)
    select org_id, id, 'codex', 'm', 10, 5, 'exact', 'x' from users where id = $1`, [s.ann.id]);
  await s.sql(`insert into usage (org_id, user_id, agent, model, output, sure, source)
    select org_id, id, 'codex', 'm', 10, 'unknown', 'y' from users where id = $1`, [s.ann.id]);

  const report = (who, query) => s.json(who, `/api/usage/report?${query}`);
  const tokens = async (who) => (await report(who, 'by=agent')).total.tokens;
  assert.equal(await tokens(s.admin), 1_501_020);
  assert.equal(await tokens(s.ann), 301_020, 'own, and what was done in the team’s project');
  assert.equal(await tokens(s.vic), 0, 'a viewer sees their own only');
  assert.equal(await tokens(s.bob), 800_000);
  assert.equal(await tokens(s.eve), 0);

  const mine = (await report(s.ann, 'by=agent')).total;
  assert.equal(mine.exact, 5);
  assert.ok(Math.abs(mine.estimate - 3.01) < 1e-9, `${mine.estimate}`);
  assert.equal(mine.unknown, 1);

  const byPerson = (await report(s.ann, 'by=person')).groups;
  assert.deepEqual(byPerson.map((g) => [g.key, g.label]).sort(), [['', 'Others in your teams'], [s.ann.id, 'ann@example.test']]);
  assert.doesNotMatch(JSON.stringify(byPerson), new RegExp(`dave|${s.dave.id}`), 'who in the team is not told to a member');
  assert.equal((await report(s.ann, `by=model&chat=claude:${s.dave.email}`)).total.tokens, 0, 'nor their chats');
  assert.equal((await report(s.ann, 'by=model&days=0&chat=claude:step')).total.tokens, 1000, 'a ticket’s chat is the team’s');
  assert.equal((await report(s.ann, 'by=model&days=0&ticket=t_1&ticket=t_2')).total.tokens, 1000);

  assert.equal((await s.ask(s.admin, '/api/teams/members', { team: s.red, person: s.dave.id, role: 'admin' })).status, 200);
  assert.equal(await tokens(s.dave), 601_000, 'the whole team');
  assert.equal(await tokens(s.admin), 1_501_020);

  const csv = await s.ask(s.admin, '/api/usage/report?by=project&format=csv');
  assert.match(csv.headers.get('content-type'), /^text\/csv/);
  const text = await csv.text();
  assert.match(text, /^"day","project",/);
  assert.match(text, /"'=cmd"/, 'a spreadsheet runs no name as a formula');
  assert.equal(await s.status(s.ann, '/api/usage/report?by=nothing'), 400);

  const { places } = await s.json(s.dave, '/api/budgets');
  assert.deepEqual(places.map((p) => p.scope).sort(), ['person', 'person', 'person', 'project']);
  assert.deepEqual((await s.json(s.ann, '/api/budgets')).places, []);
  assert.equal(await s.status(s.admin, '/api/budgets', { scope: 'team', team: s.red, period: 'day', tokens: 5 }), 200);
  assert.equal((await s.json(s.admin, '/api/budgets')).budgets[0].label, 'Team Red');
});
