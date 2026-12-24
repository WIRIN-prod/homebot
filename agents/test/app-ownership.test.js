// Whose an app and an uploaded file are: two people, two teams and two organisations, through the API, the app's own
// address and the agents' tools. Needs TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { handOver, owned, stopPerson } from '../removal.js';
import { project, setup, url } from './two-orgs.js';

const files = { 'ui/index.html': '<!doctype html><title>x</title>', 'main.py': 'from homebot import app\n' };

async function world(t) {
  const s = await setup(t, { apps: true });
  const cwd = { ann: s.folder('ann'), red: s.folder('red'), bob: s.folder('bob') };
  assert.equal(await s.status(s.admin, '/api/projects', { projects: [project('redp', cwd.red, s.red)] }), 200);
  const own = async (p, id, at) => assert.equal(await s.status(p, '/api/projects', { projects: [...(await s.json(p, '/api/workspace')).projects, project(id, at)] }), 200);
  await own(s.ann, 'annp', cwd.ann);
  await own(s.bob, 'bobp', cwd.bob);
  // an agent's chat of one person's, in one of their projects
  const agent = async (p, on, at) => {
    const made = await s.chat(p, on, at, `apps of ${p.email}`);
    await s.status(p, `/api/sessions/${made.sid}`, { mode: 'auto' });
    const tool = async (name, args) => (await s.json(p, '/api/apps/tool', { term: s.hub.terminalId(made.id), tool: name, args })).text;
    return tool;
  };
  const make = async (tool, id) => {
    assert.match(await tool('test', { id, files }), /"passed": true/);
    assert.match(await tool('create', { id, files }), new RegExp(`"id": "${id}"`));
  };
  const tools = { ann: await agent(s.ann, 'annp', cwd.ann), bob: await agent(s.bob, 'bobp', cwd.bob), red: await agent(s.ann, 'redp', cwd.red), dave: await agent(s.dave, 'redp', cwd.red) };
  await make(tools.ann, 'annapp');
  await make(tools.red, 'redapp');
  const ids = async (p) => (await s.json(p, '/api/apps')).apps.map((a) => a.id).sort();
  // what Caddy asks about a visit to the app's own address
  const port = (id) => s.apps.box.find({ id }).port;
  const visit = async (id, uri, cookie) => s.gate.check({ 'x-forwarded-host': `home.test:${port(id)}`, 'x-forwarded-uri': uri, 'x-forwarded-method': 'GET', ...(cookie ? { cookie } : {}) });
  const open = (p, id) => s.gate.open(new URLSearchParams({ app: id, by: 'port' }), { cookie: p.cookie, 'x-forwarded-host': 'home.test' });
  const enter = async (p, id) => {
    const to = new URL((await open(p, id)).headers.location);
    const done = await visit(id, to.pathname + to.search);
    return { uri: to.pathname + to.search, cookie: done.headers['set-cookie']?.split(';')[0] };
  };
  return { ...s, cwd, tools, make, ids, visit, open, enter };
}

const READS = (id) => [`/api/apps/${id}`, `/api/apps/${id}/canvas`, `/api/apps/${id}/runs/x`];
const CHANGES = ['run', 'secrets', 'settings', 'pause', 'mute', 'hook', 'schedule', 'start', 'back', 'awake', 'anyone', 'devices', 'claude', 'share', 'delete'];

test('another person’s, team’s and organisation’s app is not there, through the API', { skip: !url }, async (t) => {
  const s = await world(t);
  assert.deepEqual(await s.ids(s.ann), ['annapp', 'redapp']);
  assert.deepEqual(await s.ids(s.dave), ['redapp']);
  assert.deepEqual(await s.ids(s.vic), ['redapp']);
  assert.deepEqual(await s.ids(s.bob), []);
  assert.deepEqual(await s.ids(s.eve), []);
  assert.deepEqual(await s.ids(s.admin), ['annapp', 'redapp']);
  for (const [p, id] of [[s.bob, 'annapp'], [s.dave, 'annapp'], [s.bob, 'redapp'], [s.eve, 'annapp'], [s.eve, 'redapp']]) {
    for (const route of READS(id)) assert.equal(await s.status(p, route), 404, `${p.email} reads ${route}`);
    for (const action of CHANGES) assert.equal(await s.status(p, `/api/apps/${id}/${action}`, { on: true, name: 'k', value: 'v' }), 404, `${p.email} ${action} ${id}`);
    assert.equal((await s.json(p, '/api/apps/overview')).apps.total, p === s.dave ? 1 : 0, p.email);
  }
  // a viewer of the team reads and changes nothing, and is not told the webhook's address
  assert.equal(await s.status(s.ann, '/api/apps/redapp/hook', { on: true }), 200);
  assert.ok((await s.json(s.dave, '/api/apps/redapp')).hook);
  assert.equal((await s.json(s.vic, '/api/apps/redapp')).hook, undefined);
  for (const action of CHANGES) assert.equal(await s.status(s.vic, `/api/apps/redapp/${action}`, { on: true }), 403, `vic ${action}`);
  // a member of the team changes it, and only whoever leads the team opens it wider
  assert.equal(await s.status(s.dave, '/api/apps/redapp/mute', { muted: true }), 200);
  for (const action of ['anyone', 'devices', 'share']) assert.equal(await s.status(s.dave, `/api/apps/redapp/${action}`, { on: true, devices: [] }), 403, action);
  assert.equal(await s.status(s.ann, '/api/apps/annapp/share', { on: true }), 200, 'her own app is hers to share');
  // Prefect's screens are for the organisation's administrator
  for (const route of ['/api/apps/runs', '/api/apps/flows']) {
    assert.equal(await s.status(s.admin, route), 200);
    for (const p of [s.ann, s.eve]) assert.equal(await s.status(p, route), 403, `${p.email} ${route}`);
  }
  for (const [p, code] of [[s.admin, 200], [s.ann, 403], [s.eve, 403]]) {
    const r = await fetch(`${s.base}/auth?prefect`, { headers: { authorization: `Bearer ${'k'.repeat(16)}`, cookie: p.cookie, 'x-forwarded-uri': '/%70refect/v2/runs', 'x-forwarded-method': 'GET', 'x-forwarded-host': 'home.test' } });
    assert.equal(r.status, code, `${p.email} /prefect`);
  }
});

test('an app’s name is taken for everyone, and nobody is told by whom', { skip: !url }, async (t) => {
  const s = await world(t);
  for (const name of ['test', 'create']) {
    const said = await s.tools.bob(name, { id: 'annapp', files });
    assert.match(said, /taken/, name);
    assert.doesNotMatch(said, /ann@|Red/i, name);
  }
  for (const name of ['get', 'logs', 'run', 'update']) assert.match(await s.tools.bob(name, { id: 'annapp', files }), /no app called/, name);
  assert.deepEqual(JSON.parse(await s.tools.bob('list')), []);
  assert.deepEqual(JSON.parse(await s.tools.bob('secrets')), {});
  assert.match(await s.tools.dave('get', { id: 'redapp' }), /"id": "redapp"/, 'a team app is the team’s');
  assert.match(await s.tools.dave('get', { id: 'annapp' }), /no app called/);
  assert.deepEqual(await s.ids(s.ann), ['annapp', 'redapp']);
});

test('the app’s address opens for its owner or team, and no old cookie or token outlives that', { skip: !url }, async (t) => {
  const s = await world(t);
  for (const p of [s.bob, s.eve, s.dave]) assert.equal((await s.open(p, 'annapp')).status, 404, p.email);
  const hers = await s.enter(s.ann, 'annapp');
  assert.equal((await s.visit('annapp', '/', hers.cookie)).status, 200);
  assert.equal((await s.visit('annapp', hers.uri)).status, 403, 'a token works once');
  for (const p of [s.dave, s.vic]) assert.equal((await s.visit('redapp', '/', (await s.enter(p, 'redapp')).cookie)).status, 200, p.email);

  // a token and a cookie got while in the team are refused once out of it
  const to = new URL((await s.open(s.dave, 'redapp')).headers.location);
  const { cookie } = await s.enter(s.dave, 'redapp');
  assert.equal(await s.status(s.admin, '/api/teams/members/remove', { team: s.red, person: s.dave.id }), 200);
  assert.equal((await s.visit('redapp', to.pathname + to.search)).status, 403, 'the token');
  assert.notEqual((await s.visit('redapp', '/', cookie)).status, 200, 'the cookie');

  // shared with the organisation, and never beyond it
  assert.equal(await s.status(s.ann, '/api/apps/annapp/share', { on: true }), 200);
  assert.equal((await s.visit('annapp', '/', (await s.enter(s.bob, 'annapp')).cookie)).status, 200);
  assert.equal((await s.open(s.eve, 'annapp')).status, 404);
  assert.deepEqual(await s.ids(s.bob), [], 'opening its page is all that gives');
  const bobs = await s.enter(s.bob, 'annapp');
  assert.equal(await s.status(s.ann, '/api/apps/annapp/share', { on: false }), 200);
  assert.notEqual((await s.visit('annapp', '/', bobs.cookie)).status, 200);
  // opened to anyone on the network, the way in by way of Homebot works for them too
  assert.equal(await s.status(s.ann, '/api/apps/annapp/anyone', { on: true }), 200);
  const way = new URL((await s.open(s.bob, 'annapp')).headers.location);
  assert.equal((await s.visit('annapp', way.pathname + way.search)).status, 302);
});

test('an app’s notices follow its owner, and existing apps move over as they are', { skip: !url }, async (t) => {
  const s = await world(t);
  s.apps.notify('redapp', { title: 'from red' });
  s.apps.notify('annapp', { title: 'from ann' });
  await s.workspace.saved();
  const seen = async (p) => (await s.json(p, '/api/workspace')).notices.map((n) => n.title).filter((x) => /from/.test(x)).length;
  assert.deepEqual([await seen(s.ann), await seen(s.dave), await seen(s.bob), await seen(s.eve)], [2, 1, 0, 0]);
  // made before there were owners: the first administrator's, with its data, settings and webhook untouched
  assert.match(await s.tools.ann('test', { id: 'olden', files }), /"passed": true/);
  await s.apps.box.create({ id: 'olden', files });
  await s.apps.box.setHook('olden', true);
  const before = s.apps.box.find({ id: 'olden' });
  assert.ok((await s.ids(s.admin)).includes('olden'));
  assert.ok(!(await s.ids(s.ann)).includes('olden'));
  assert.equal(s.owners.of('olden').user, s.admin.id);
  assert.deepEqual(s.apps.box.find({ id: 'olden' }), before);
});

test('removing a person stops their apps and hands them on or deletes them; the team’s stay', { skip: !url }, async (t) => {
  const s = await world(t);
  const parts = { live: { cut: () => {} }, workspace: s.workspace, apps: s.apps, owners: s.owners };
  assert.equal(owned(s.ann.id, parts) >= 1, true);
  await stopPerson(s.ann.id, parts);
  assert.equal(s.apps.box.find({ id: 'annapp' }).paused, true);
  assert.notEqual(s.apps.box.find({ id: 'redapp' }).paused, true);
  await handOver(s.ann.id, s.bob.id, parts);
  assert.deepEqual(await s.ids(s.bob), ['annapp']);
  await handOver(s.bob.id, '', parts);
  assert.equal(s.apps.box.find({ id: 'annapp' }), null);
  assert.ok(s.apps.box.find({ id: 'redapp' }));
});

test('a chat can only be given its owner’s files', { skip: !url }, async (t) => {
  const s = await world(t);
  const up = async (p) => (await s.json(p, '/api/uploads?name=note.txt', { a: 1 })).path;
  const anns = await up(s.ann), admins = await up(s.admin);
  assert.equal(path.dirname(anns), s.uploads);
  const give = async (p, on, cwd, file) => {
    const { session } = await s.json(p, '/api/sessions', { provider: 'claude', cwd, project: on });
    return s.status(p, `/api/sessions/${session.id}/send`, { text: 'here', files: [file] });
  };
  assert.equal(await give(s.ann, 'annp', s.cwd.ann, anns), 200);
  assert.equal(await give(s.bob, 'bobp', s.cwd.bob, anns), 400);
  assert.equal(await give(s.dave, 'redp', s.cwd.red, anns), 400);
  assert.equal(await give(s.ann, 'annp', s.cwd.ann, admins), 400);
  assert.equal(await give(s.admin, 'redp', s.cwd.red, anns), 400, 'not the administrator either');
});
