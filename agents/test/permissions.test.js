// Every route of the three services has a permission, and every role gets from it what the table says.
// The server tests need TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createConfig } from '../config.js';
import { fakeRun } from '../fake.js';
import { createOpencodeConfig } from '../opencode-config.js';
import { allowed, may, OPEN, PERMISSIONS, roleOf, ROLES } from '../permissions.js';
import { createServer } from '../server.js';
import { readIdentity, signIdentity, IDENTITY_HEADER } from '../../lib/auth.js';
import { run, setup, url } from './two-orgs.js';

test('the table refuses what it does not list, and the organisation’s viewer stays one in any team', () => {
  assert.equal(may('admin', 'no.such'), false);
  assert.equal(may(undefined, 'see'), false);
  assert.equal(roleOf({ org: 'viewer', teams: ['admin'] }), 'viewer');
  assert.equal(roleOf({ org: 'member', teams: ['viewer', 'admin'] }), 'teamAdmin');
  assert.equal(roleOf({ org: 'member', teams: [] }), 'member');
  assert.equal(roleOf({ org: undefined, teams: ['admin'] }), null);
  for (const role of ROLES) assert.ok(allowed(role).every((p) => may(role, p)) && allowed(role).includes('see'));
  // nobody below holds what the one above does not
  for (let i = 1; i < ROLES.length; i += 1) assert.deepEqual(allowed(ROLES[i]).filter((p) => !may(ROLES[i - 1], p)), [], ROLES[i]);
});

// --- the agent service

const everything = (dir) => {
  const none = async () => ({});
  return {
    // present, so that their routes are there; never the real ones of this machine
    opencode: { status: () => ({ state: 'missing' }), installed: () => false, install: none, restart: none, client: none, home: dir },
    opencodeConfig: createOpencodeConfig({ home: dir, env: {} }),
    config: createConfig({ home: dir, run: fakeRun(dir) }),
    home: dir,
  };
};
const temp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perm-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

const built = (t) => {
  const stub = {};
  return createServer({ hub: { guardApps() {} }, workspace: stub, key: 'k'.repeat(16), auth: stub, db: stub, teams: stub, apps: { old: {} }, gate: stub, tasks: stub, pipelines: stub, drafts: stub, ticketDrafts: stub, ...everything(temp(t)) });
};

test('every route of the agent service has a permission', (t) => {
  const { routes } = built(t);
  assert.ok(routes.length > 90, `${routes.length} routes`);
  for (const r of routes) assert.ok(PERMISSIONS.includes(r.permission) || OPEN.includes(r.permission), `${r.method} ${r.path}: ${r.permission}`);
  // and no path is answered beside the list
  const source = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.equal(source.match(/url\.pathname/g).length, 1, 'url.pathname is read once, to find the route');
});

test('a route cannot be registered without a permission', (t) => {
  const { register: on } = built(t);
  assert.throws(() => on('GET', '/api/loose', undefined, () => {}), /no permission/);
  assert.throws(() => on('GET', '/api/loose', 'made.up', () => {}), /no permission/);
});

const ADMIN_ONLY = ['providers', 'people', 'cost.all', 'server', 'prices', 'audit', 'data'];

test('every route against every role, as the table says', { skip: !url }, async (t) => {
  t.mock.method(console, 'error', () => {}); // stand-ins fail behind a permission: only the refusals matter here
  const dir = temp(t);
  const s = await setup(t, { board: true, apps: true, server: everything(dir) });
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'admin' });
  await run(s.dbUrl, "update memberships set role = 'viewer' where user_id = $1", [s.vic.id]);
  const who = { admin: s.admin, teamAdmin: s.dave, member: s.ann, viewer: s.vic };
  const refused = { teamAdmin: [], member: [], viewer: [] };
  for (const r of s.server.routes) {
    if (r.permission === 'public') continue; // one of them signs out
    const route = r.path.replace(/:\w+/g, 'x');
    for (const [role, person] of Object.entries(who)) {
      const answer = await s.ask(person, route, r.method === 'POST' ? {} : undefined);
      const stream = answer.headers.get('content-type')?.startsWith('text/event-stream');
      const body = stream ? {} : await answer.json().catch(() => ({}));
      if (stream) await answer.body.cancel();
      const expected = r.permission === 'tool' || may(role, r.permission);
      const got = !(answer.status === 403 && body.permission === r.permission);
      assert.equal(got, expected, `${role} ${r.method} ${r.path} (${r.permission}): ${answer.status} ${body.error}`);
      if (!got) refused[role].push(`${r.method} ${r.path}`);
    }
  }
  // what the administrator alone may do, and all a viewer may send
  const posts = (list) => list.filter((x) => x.startsWith('POST '));
  const needs = (permissions) => s.server.routes.filter((r) => permissions.includes(r.permission)).map((r) => `${r.method} ${r.path}`);
  assert.deepEqual(refused.member.sort(), needs([...ADMIN_ONLY, 'team.members', 'budgets', 'chats.others']).sort());
  assert.deepEqual(refused.teamAdmin.sort(), needs(ADMIN_ONLY).sort());
  assert.deepEqual(posts(s.server.routes.filter((r) => !['public', 'tool'].includes(r.permission)).map((r) => `${r.method} ${r.path}`).filter((x) => !refused.viewer.includes(x))).sort(),
    posts(needs(['account', 'see'])).sort());
  assert.deepEqual(posts(needs(['see'])), [], 'nothing is changed with the permission to look');
});

test('a changed role counts from the next request, and only an administrator changes one', { skip: !url }, async (t) => {
  const s = await setup(t);
  const cwd = s.folder('ann');
  const project = { id: 'mine', label: 'mine', cwd };
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [project] }), 200);
  const mine = await s.chat(s.ann, 'mine', cwd, 'before');
  const can = async () => (await s.json(s.ann, '/api/workspace')).me;
  assert.equal((await can()).role, 'member');

  for (const p of [s.ann, s.dave]) assert.equal(await s.status(p, '/api/people/role', { id: s.ann.id, role: 'admin' }), 403);
  assert.equal(await s.status(s.admin, '/api/people/role', { id: s.ann.id, role: 'owner' }), 400);
  assert.equal(await s.status(s.admin, '/api/people/role', { id: s.admin.id, role: 'member' }), 409, 'not their own');
  assert.equal(await s.status(s.admin, '/api/people/role', { id: s.eve.id, role: 'viewer' }), 404, 'another organisation’s');

  assert.ok((await s.json(s.ann, '/api/schedules', { project: 'mine', provider: 'claude', text: 'later', at: Date.now() + 100_000, repeat: 'daily' })).schedule);
  assert.equal(await s.status(s.admin, '/api/people/role', { id: s.ann.id, role: 'viewer' }), 200);
  assert.equal(s.workspace.view().schedules[0].off, true, 'nothing goes on running for someone who may only look');
  assert.equal((await can()).role, 'viewer', 'the same session, at once');
  assert.match((await can()).why.chat, /look, not change/);
  assert.equal(await s.status(s.ann, `/api/sessions/${mine.sid}/send`, { text: 'after' }), 403);
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [] }), 403);
  assert.equal(await s.status(s.ann, `/api/chats/${mine.id}/older`), 200, 'still theirs to read');
  assert.equal((await s.json(s.ann, '/api/workspace')).sessions[0].readOnly, true);

  assert.equal(await s.status(s.admin, '/api/people/role', { id: s.ann.id, role: 'member' }), 200);
  assert.equal(s.workspace.view().schedules[0].off, undefined);
  assert.equal(await s.status(s.admin, '/api/people/role', { id: s.ann.id, role: 'admin' }), 200);
  assert.equal(await s.status(s.ann, '/api/people'), 200);
});

test('a team’s administrator gives no more than their own role', { skip: !url }, async (t) => {
  const s = await setup(t);
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'admin' });
  assert.equal(await s.status(s.dave, '/api/teams/members', { team: s.red, person: s.bob.id, role: 'admin' }), 200, 'their own role, in their own team');
  assert.equal(await s.status(s.dave, '/api/teams/members', { team: s.blue, person: s.ann.id, role: 'member' }), 404);
  assert.equal(await s.status(s.dave, '/api/invitations', { email: 'x@example.test', role: 'admin' }), 403);
  assert.equal(await s.status(s.dave, '/api/people/role', { id: s.dave.id, role: 'admin' }), 403);
  await run(s.dbUrl, "update memberships set role = 'viewer' where user_id = $1", [s.dave.id]);
  assert.equal(await s.status(s.dave, '/api/teams/members', { team: s.red, person: s.bob.id, role: 'member' }), 403, 'an organisation viewer leads nothing');
});

test('a change for everyone takes an administrator, one held to a project does not', { skip: !url }, async (t) => {
  t.mock.method(console, 'error', () => {});
  const dir = temp(t);
  const s = await setup(t, { server: everything(dir) });
  const cwd = s.folder('ann');
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [{ id: 'mine', label: 'mine', cwd }] }), 200);
  const stopped = async (route, body) => (await s.json(s.ann, route, body)).permission === 'providers';
  const server = { name: 'x', type: 'stdio', command: 'true', agents: ['claude'] };
  for (const [route, body] of [['/api/config/mcp', server], ['/api/config/mcp', { ...server, agents: ['claude', 'codex'], scope: 'local', cwd }],
    ['/api/config/mcp/remove', { agent: 'claude', name: 'x' }], ['/api/config/mcp/remove', { agent: 'codex', name: 'x', scope: 'local', cwd }],
    ['/api/config/opencode', { text: '{}' }], ['/api/config/opencode/settings', { section: 'mcp' }], ['/api/config/plugins', { action: 'install' }]]) {
    assert.ok(await stopped(route, body), `${route} ${JSON.stringify(body)}`);
  }
  for (const [route, body] of [['/api/config/mcp', { ...server, scope: 'local', cwd }], ['/api/config/mcp/remove', { agent: 'claude', name: 'x', scope: 'local', cwd }], ['/api/config/opencode', { project: cwd, text: '{}' }]]) {
    assert.ok(!await stopped(route, body), `${route} ${JSON.stringify(body)}`);
  }
});

test('the edge says what a role may do: the signed name and Prefect', { skip: !url }, async (t) => {
  const s = await setup(t);
  await run(s.dbUrl, "update memberships set role = 'viewer' where user_id = $1", [s.vic.id]);
  const named = async (p) => readIdentity((await s.ask(p, '/auth?pages')).headers.get(IDENTITY_HEADER), 'i'.repeat(32));
  assert.deepEqual((await named(s.ann)).can, allowed('member'));
  assert.deepEqual((await named(s.vic)).can, allowed('viewer'));
  assert.equal(await s.status(s.ann, '/auth?prefect'), 403);
  assert.equal(await s.status(s.admin, '/auth?prefect'), 200);
  // Caddy asks with these words
  const caddy = fs.readFileSync(new URL('../../Caddyfile', import.meta.url), 'utf8');
  const tmux = caddy.slice(caddy.indexOf('handle_path /tmux/*'), caddy.indexOf('handle_path /agents/*'));
  assert.match(tmux, /rewrite \* \/terminal\{uri\}[\s\S]*reverse_proxy 127\.0\.0\.1:\{\$AGENTS_PORT/);
  assert.doesNotMatch(tmux, /TMUXLAB_UPSTREAM/, 'nothing but the agent service reaches a terminal server');
});

// --- the reader

test('every route of the reader has a permission, and every role gets what the table says', async (t) => {
  // as Next.js resolves them: without extensions
  module.registerHooks({ resolve(specifier, context, next) {
    if (specifier === 'next/server') return next('next/server.js', context);
    try { return next(specifier, context); } catch (e) { if (specifier.startsWith('.')) return next(`${specifier}.js`, context); throw e; }
  } });
  const api = new URL('../../app/api/', import.meta.url);
  const files = fs.readdirSync(api, { recursive: true }).filter((f) => /route\.[jt]sx?$/.test(f));
  assert.ok(files.length >= 2);
  process.env.AUTH_SECRET = 'i'.repeat(32);
  t.after(() => delete process.env.AUTH_SECRET);
  for (const file of files) {
    const found = await import(new URL(file, api));
    const methods = Object.keys(found).filter((k) => /^[A-Z]+$/.test(k));
    assert.ok(methods.length, file);
    for (const method of methods) {
      const { permission } = found[method];
      assert.ok(PERMISSIONS.includes(permission) || permission === 'public', `${method} ${file}: ${permission}`);
      if (permission === 'public') continue;
      const ask = (headers) => found[method](new Request('https://home.test/api?path=no-such', { method, headers }));
      assert.equal((await ask({})).status, 401, file);
      for (const role of ROLES) {
        const identity = signIdentity({ user: 'u', org: 'o', id: 's', can: allowed(role) }, process.env.AUTH_SECRET);
        const { status } = await ask({ [IDENTITY_HEADER]: identity });
        assert.equal(![401, 403].includes(status), may(role, permission), `${role} ${method} ${file} (${permission}): ${status}`);
      }
    }
  }
});
