// With workspaces on: whose workspace the files, uploads and set-up routes reach. Needs TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { project, setup, url } from './two-orgs.js';

// stands in for places.js: says in every answer which workspace it was
function stand(asked) {
  const of = (who, team = null) => {
    const id = team ? `p:${team.project}` : `u:${who.user}`;
    return {
      id, team,
      library: async (ask) => { asked.push([id, ask]); return { status: 200, data: { in: id, path: ask.path } }; },
      setup: async (what, method, ...args) => {
        asked.push([id, `${what}.${method}`, ...args]);
        if (method === 'mcpList') return { servers: [], error: '' };
        return what === 'memory' ? { memories: [], instructions: [] } : method === 'mcpRows' ? [] : { in: id };
      },
      shell: async (command, cwd) => ({ in: id, cwd }),
      upload: async (name) => { asked.push([id, name]); return `/home/homebot/homebot-uploads/0a0a0a0a-${name}`; },
    };
  };
  return { isolated: true, of, stop: async () => {} };
}

test('a person reaches their own workspace and their teams’, and no other', { skip: !url }, async (t) => {
  const asked = [];
  const s = await setup(t, { apps: true, server: { spaces: stand(asked) } });
  await s.json(s.admin, '/api/projects', { projects: [project('red-app', s.folder('red'), s.red), project('blue-app', s.folder('blue'), s.blue)] });
  const list = (p, space = '') => s.ask(p, `/library/files?path=a&space=${space}`);

  assert.equal((await (await list(s.ann)).json()).in, `u:${s.ann.id}`);
  assert.equal((await (await list(s.bob)).json()).in, `u:${s.bob.id}`);
  assert.equal((await (await list(s.ann, 'red-app')).json()).in, 'p:red-app');
  const before = asked.length;
  for (const kind of ['files', 'read', 'raw', 'asset', 'page', 'search']) {
    for (const [who, space] of [[s.bob, 'red-app'], [s.ann, 'blue-app'], [s.eve, 'red-app'], [s.ann, `u:${s.bob.id}`], [s.ann, s.bob.id], [s.vic, 'red-app']]) {
      assert.ok([403, 404].includes(await s.status(who, `/library/${kind}?path=a&q=ab&space=${encodeURIComponent(space)}`)), `${who.email} ${kind} ${space}`);
    }
  }
  assert.equal(asked.length, before, 'no workspace was asked');

  // an upload goes to your own, and only a file in the upload folder is attached
  const { path: file } = await s.json(s.ann, '/api/uploads?name=a.txt', {});
  assert.equal(asked.at(-1)[0], `u:${s.ann.id}`);
  const made = await s.json(s.ann, '/api/sessions', { provider: 'claude', cwd: s.folder('mine'), project: '' });
  for (const files of [['/etc/passwd'], ['/home/homebot/homebot-uploads/../.claude/x'], ['/home/homebot/homebot-uploads//x'], [5], 'x']) {
    assert.equal(await s.status(s.ann, `/api/sessions/${made.session?.id}/send`, { text: 'hi', files }), 400, JSON.stringify(files));
  }
  assert.equal(await s.status(s.ann, `/api/sessions/${made.session.id}/send`, { text: 'hi', files: [file] }), 200);
  // bob cannot attach ann’s, though the name is one a workspace would take
  const his = await s.json(s.bob, '/api/sessions', { provider: 'claude', cwd: s.folder('his'), project: '' });
  assert.equal(await s.status(s.bob, `/api/sessions/${his.session.id}/send`, { text: 'hi', files: [file] }), 400);
});

test('your own home folder needs no chat in it before a command runs there', { skip: !url }, async (t) => {
  const s = await setup(t, { server: { spaces: stand([]) } });
  const run = (who, cwd) => s.ask(who, '/api/shell', { command: 'ls', cwd });
  assert.equal((await (await run(s.ann, '/home/homebot')).json()).in, `u:${s.ann.id}`);
  assert.equal((await run(s.ann, '/home/homebot/unused')).status, 404);
  assert.equal((await (await run(s.bob, '/home/homebot')).json()).in, `u:${s.bob.id}`); // each their own
});

test('set-up and memory are those of the workspace chosen, changed by its person or its team’s administrator', { skip: !url }, async (t) => {
  const asked = [];
  const s = await setup(t, { server: { spaces: stand(asked) } });
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'admin' });
  await s.json(s.admin, '/api/projects', { projects: [project('red-app', s.folder('red'), s.red)] });
  const last = () => asked.at(-1)[0];
  const mcp = { name: 'x', type: 'stdio', command: 'x', agents: ['claude'], scope: 'user' };

  // your own is yours to change, all projects included, though you administer nothing
  assert.equal(await s.status(s.ann, '/api/config/mcp', mcp), 200);
  assert.deepEqual([last(), asked.at(-1)[1]], [`u:${s.ann.id}`, 'config.mcpAdd']);
  assert.equal(await s.status(s.ann, '/api/config/plugins', { action: 'install', id: 'a@b' }), 200);
  // a team project's: read by members, changed by who leads the team
  assert.equal(await s.status(s.ann, '/api/config/skills?space=red-app'), 200);
  assert.equal(last(), 'p:red-app');
  assert.equal(await s.status(s.ann, '/api/config/mcp?space=red-app', mcp), 403);
  assert.equal(await s.status(s.dave, '/api/config/mcp?space=red-app', mcp), 200);
  assert.equal(last(), 'p:red-app');
  const before = asked.length;
  for (const who of [s.bob, s.vic, s.eve]) {
    assert.ok([403, 404].includes(await s.status(who, '/api/config/skills?space=red-app')), who.email);
    assert.ok([403, 404].includes(await s.status(who, '/api/config/mcp?space=red-app', mcp)), who.email);
  }
  assert.equal(asked.length, before);
  // memory is where its folder is
  const cwd = s.folder('mine');
  await s.json(s.ann, '/api/sessions', { provider: 'claude', cwd, project: '' });
  assert.equal(await s.status(s.ann, `/api/memory?cwd=${encodeURIComponent(cwd)}`), 200);
  assert.deepEqual(asked.at(-1), [`u:${s.ann.id}`, 'memory.read', cwd]);
  assert.equal(await s.status(s.ann, '/api/memory', { cwd, rule: 'global', body: 'x' }), 200);
  assert.deepEqual([last(), asked.at(-1)[1]], [`u:${s.ann.id}`, 'memory.write']);
  assert.equal(await s.status(s.bob, `/api/memory?cwd=${encodeURIComponent(cwd)}`), 404);
});
