// What an organisation and a team share with agents. Needs TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaults } from '../defaults.js';
import { setup, url } from './two-orgs.js';

test('shared defaults are seen by whom they apply to and changed only by who administers them', { skip: !url }, async (t) => {
  const s = await setup(t);
  const defaults = createDefaults(s.db);
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'admin' });
  const server = { command: 'npx', args: ['server'], env: { TOKEN: 'zqtoken' } };
  await defaults.save(s.admin.who, { rules: 'Org rule.', mcp: { wiki: { url: 'https://wiki.test/mcp', headers: { authorization: 'zqhead' } }, tool: server } });
  await defaults.save(s.dave.who, { team: s.red, rules: 'Red rule.', mcp: { tool: { command: 'red-tool' } } });

  assert.deepEqual(await defaults.of(s.ann.who, s.red), { rules: 'Org rule.\n\nRed rule.', mcp: { wiki: { url: 'https://wiki.test/mcp', headers: { authorization: 'zqhead' } }, tool: { command: 'red-tool', args: [], env: {} } } });
  assert.equal((await defaults.of(s.ann.who)).rules, 'Org rule.');
  assert.equal((await defaults.of(s.bob.who, s.red)).rules, 'Org rule.', 'not your team');
  assert.equal((await defaults.of(s.eve.who)).rules, '', 'not your organisation');

  const seen = await defaults.list(s.ann.who);
  assert.deepEqual(seen.map((d) => [d.name, d.write, d.rules]), [['Everyone', false, 'Org rule.'], ['Red', false, 'Red rule.']]);
  assert.ok(!JSON.stringify(seen).includes('zq'), 'no values for who cannot change them');

  for (const [who, body] of [[s.ann, {}], [s.ann, { team: s.red }], [s.dave, {}], [s.dave, { team: s.blue }], [s.eve, { team: s.red }]]) {
    await assert.rejects(defaults.save(who.who, { ...body, rules: 'taken' }), { status: 403 }, who.email);
  }
  for (const mcp of [{ homebot: server }, { 'a b': server }, { x: { command: '-rm' } }, { x: { url: 'file:///etc' } }, { x: {} }, [server]]) {
    await assert.rejects(defaults.save(s.admin.who, { mcp }), { status: 400 }, JSON.stringify(mcp));
  }
  // over HTTP, too
  assert.equal(await s.status(s.ann, '/api/defaults'), 200);
  assert.equal(await s.status(s.ann, '/api/defaults', { rules: 'x' }), 403);
  assert.equal(await s.status(s.dave, '/api/defaults', { team: s.red, rules: 'New.' }), 200);
});
