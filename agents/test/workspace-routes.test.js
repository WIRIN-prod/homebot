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
