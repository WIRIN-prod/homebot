// Which workspace a request is answered by, and what it carries there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlaces, envOf, host } from '../places.js';
import { project, setup, url } from './two-orgs.js';

test('off, everything is the host workspace; on, each person and team project has its own, with its own key', () => {
  const who = { org: 'o1', user: 'ana' }, team = { project: 'web', team: 'red' };
  assert.equal(createPlaces().of(who, team), host);
  const places = createPlaces({ isolated: true, secret: 's', manager: async () => {}, attach: async () => {} });
  const ids = [places.of(who), places.of({ org: 'o1', user: 'bo' }), places.of(who, team), places.of({ org: 'o2', user: 'ana' }, team)].map((p) => p.id);
  assert.equal(new Set(ids).size, 4);
  for (const id of ids) assert.match(id, /^[up]-[0-9a-f]{32}$/);
  assert.equal(places.of({ org: 'o1', user: 'dee' }, team).id, ids[2], 'one for the project, whoever asks');
  for (const nobody of [undefined, {}, { org: 'o1' }]) assert.throws(() => places.of(nobody), { status: 503 });
});

test('a command carries its owner’s GitHub token and no other’s', async () => {
  const held = { 'person:ana': 'mine', 'team:red': 'team-red', 'project:api': 'project-api' };
  const at = (who, s) => `${s.kind}:${s.kind === 'person' ? who.user : s.owner}`;
  const read = [];
  const secrets = { has: async (who, s) => at(who, s) in held, read: async (who, s) => { read.push(at(who, s)); return held[at(who, s)]; } };
  const db = { as: async (who, work) => work({ query: async () => ({ rows: [{ name: '', email: `${who.user}@x.test` }] }) }) };
  const env = envOf({ secrets, db });
  assert.equal((await env({ user: 'ana' })).GH_TOKEN, 'mine');
  assert.equal((await env({ user: 'bo' })).GH_TOKEN, null, 'none of their own: nobody else’s');
  assert.equal((await env({ user: 'ana' }, { project: 'web', team: 'red' })).GH_TOKEN, 'team-red');
  assert.equal((await env({ user: 'ana' }, { project: 'api', team: 'red' })).GH_TOKEN, 'project-api');
  assert.deepEqual(read, ['person:ana', 'team:red', 'project:api']);
  assert.equal((await env({ user: 'ana' })).GIT_AUTHOR_EMAIL, 'ana@x.test');
});

test('a request is answered by the workspace of whose chat or project it is', { skip: !url }, async (t) => {
  const asked = [];
  const spaces = {
    isolated: true,
    of: (who, team) => {
      const name = team ? `project ${team.project}` : `person ${who.user}`;
      return { team, shell: async (command, cwd) => { asked.push([name, cwd]); return { output: name, exit: 0, timedOut: false }; }, repo: async () => ({ repo: false, name }) };
    },
  };
  const s = await setup(t, { board: true, server: { spaces } });
  const own = s.folder('own'), web = s.folder('web');
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [project('annp', own)] }), 200);
  assert.equal(await s.status(s.admin, '/api/projects', { projects: [...(await s.json(s.admin, '/api/workspace')).projects, project('redp', web, s.red)] }), 200);
  const run = (by, cwd) => s.json(by, '/api/shell', { command: 'pwd', cwd });
  assert.equal((await run(s.ann, own)).output, `person ${s.ann.id}`);
  // a folder that only a workspace has is not looked for on this server
  assert.equal((await run(s.ann, web)).output, `person ${s.ann.id}`);
  // the board's own folder is the team project's, and its secrets are there: commands are its administrators'
  const tree = s.folder('web-worktree');
  const session = s.workspace.createSession({ provider: 'claude', cwd: tree, project: 'redp', ticket: 't1', by: s.ann.id });
  s.workspace.own(session.id, s.ann.id);
  await s.workspace.saved();
  assert.equal((await s.json(s.dave, `/api/git?cwd=${encodeURIComponent(tree)}`)).name, 'project redp');
  asked.length = 0;
  assert.equal(await s.status(s.dave, '/api/shell', { command: 'pwd', cwd: tree }), 403);
  assert.deepEqual(asked, []);
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'admin' });
  assert.equal((await run(s.dave, tree)).output, 'project redp');
  // another team's, or another person's, is not there at all
  for (const cwd of [own, tree]) assert.equal(await s.status(s.bob, '/api/shell', { command: 'pwd', cwd }), 404);
});
