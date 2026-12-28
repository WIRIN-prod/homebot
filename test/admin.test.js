const test = require('node:test');
const assert = require('node:assert/strict');

const TABS = ['mcp', 'people', 'teams', 'organisation', 'workspaces', 'members', 'audit', 'data', 'status', 'security'];
const why = (...p) => Object.fromEntries(p.map((x) => [x, 'no']));

test('someone alone has no Admin area and none of what only several people need', async () => {
  const { areas } = await import('../lib/admin.js');
  const got = areas(TABS, { alone: true, why: {}, spaces: [] });
  assert.deepEqual(got.admin, []);
  assert.deepEqual(got.rest, ['mcp', 'people', 'workspaces', 'audit', 'data', 'status', 'security']);
});

test('with a second person an administrator has an Admin area, a team administrator only their part, a member none', async () => {
  const { areas } = await import('../lib/admin.js');
  const admin = areas(TABS, { alone: false, why: {}, spaces: [] });
  assert.deepEqual(admin.rest, ['mcp', 'security']);
  assert.equal(admin.admin.length, 8);
  const lead = areas(TABS, { alone: false, why: why('people', 'audit', 'data', 'server'), spaces: [] });
  assert.deepEqual(lead.admin, ['teams', 'workspaces', 'members']);
  assert.ok(lead.rest.includes('data') && !lead.rest.includes('organisation'));
  const member = areas(TABS, { alone: false, why: why('people', 'team.members', 'chats.others', 'audit', 'data', 'server'), spaces: [] });
  assert.deepEqual(member.admin, []);
  assert.deepEqual(member.rest, ['mcp', 'teams', 'data', 'security']);
});

test('a dangerous action says what it ends, with numbers', async () => {
  const { ends } = await import('../lib/admin.js');
  assert.equal(ends({ sessions: [1, 2, 3], tickets: 2 }), 'This ends 3 sessions and 2 running tickets.');
  assert.equal(ends({ sessions: [1], chats: 1, pipelines: 2 }), 'This ends 1 session, 1 working chat and 2 queued pipeline runs.');
  assert.equal(ends({}), 'They have no session and nothing running now.');
});

test('workspace rules go to the service in its units, and come back the same', async () => {
  const { rulesBody, rulesForm } = await import('../lib/admin.js');
  const rules = { limits: { cpus: 1.5, memoryMb: 2048 }, only: ['1.2.3.4', '10.0.0.0/8'], allow: [{ address: '192.168.1.5', port: 80 }] };
  assert.deepEqual(rulesBody(rulesForm(rules)), rules);
  assert.deepEqual(rulesBody(rulesForm()), { limits: {}, only: null, allow: [] });
});

test('settings: the groups, and the first screen this person may see', async () => {
  const { firstScreen, settingsGroups } = await import('../lib/admin.js');
  const ids = ['connectors', 'providers', 'opencode', 'shared', 'people', 'teams', 'secrets', 'data', 'security', 'about'];
  const boss = { alone: false, why: {}, spaces: [] };
  assert.deepEqual(settingsGroups(ids, boss), [['Agents', ids.slice(0, 4)], ['Admin', ['people', 'teams', 'data']], ['This app', ['secrets', 'security', 'about']]]);
  assert.deepEqual(settingsGroups(ids, { ...boss, alone: true })[2], ['This app', ['people', 'secrets', 'data', 'security', 'about']], 'alone there is no Admin group');
  const withCosts = [...ids, 'costs'];
  assert.ok(settingsGroups(withCosts, boss)[1][1].includes('costs'), 'under Admin for who looks after others');
  for (const me of [{ ...boss, alone: true }, { ...boss, why: { 'team.members': 'no' } }]) assert.ok(settingsGroups(withCosts, me)[2][1].includes('costs'), 'still there for everyone else');
  assert.equal(firstScreen(ids, null), 'connectors');
  assert.equal(firstScreen(ids, boss), 'connectors');
  const no = (...p) => Object.fromEntries(p.map((k) => [k, 'no']));
  assert.equal(firstScreen(ids, { ...boss, why: no('providers', 'people', 'team.members') }), 'connectors');
  assert.equal(firstScreen(ids, { ...boss, why: no('tools', 'providers', 'people', 'team.members', 'secrets', 'data') }), 'teams', 'Teams and Data have something for everyone');
  assert.equal(firstScreen(ids, { ...boss, why: no('tools', 'providers', 'see', 'people', 'team.members', 'secrets') }), 'data');
});
