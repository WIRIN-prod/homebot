// Which workspace a request is answered by, and what it carries there.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createPlaces, envOf, host, idOf } from '../places.js';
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
  // a viewer reads there and changes nothing, also through a project of their own inside that folder
  const inside = path.join(tree, 'sub');
  fs.mkdirSync(inside);
  assert.equal(await s.status(s.vic, '/api/projects', { projects: [...(await s.json(s.vic, '/api/workspace')).projects, project('vics', inside)] }), 200);
  for (const route of ['commit', 'push', 'pull', 'switch']) assert.equal(await s.status(s.vic, `/api/git/${route}`, { cwd: inside }), 403, route);
  asked.length = 0;
  assert.equal(await s.status(s.dave, '/api/shell', { command: 'pwd', cwd: tree }), 403);
  assert.deepEqual(asked, []);
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'admin' });
  assert.equal((await run(s.dave, tree)).output, 'project redp');
  // another team's, or another person's, is not there at all
  for (const cwd of [own, tree]) assert.equal(await s.status(s.bob, '/api/shell', { command: 'pwd', cwd }), 404);
});

test('terminals are the signed-in person’s own, or a team project’s for who leads the team', { skip: !url }, async (t) => {
  // one stand-in terminal server, told which workspace each connection came through by its key
  const seen = [], sockets = new Set();
  let answers = 'application/json', hold = false;
  const tmux = http.createServer((req, res) => { seen.push(`${req.method} ${req.url} ${req.headers.authorization} ${req.headers.cookie || req.headers['x-homebot-key'] || 'no secrets'}`); res.writeHead(200, { 'content-type': answers }); res.end(JSON.stringify([{ name: req.headers.authorization }])); });
  tmux.on('upgrade', (req, socket) => { sockets.add(socket); socket.on('error', () => {}); socket[hold ? 'write' : 'end'](`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Own: header\r\nSet-Cookie: a=b\r\n\r\n${req.headers.authorization}`); });
  await new Promise((ok) => tmux.listen(0, '127.0.0.1', ok));
  t.after(() => { for (const x of sockets) x.destroy(); tmux.closeAllConnections(); tmux.close(); });
  const asleep = new Set(), woken = [], halted = [];
  const spaces = {
    isolated: true,
    stop: async (who) => { woken.push(`stop ${who.user}`); },
    halt: async (id) => { halted.push(id); },
    of: (who, team) => {
      const name = team ? `project-${team.project}` : who.user;
      return { team, terminalKey: name, awake: async () => {},
        terminals: async ({ wake = true } = {}) => {
          if (asleep.has(name)) { if (!wake) throw Object.assign(new Error('asleep'), { status: 409 }); woken.push(name); asleep.delete(name); }
          return net.connect(tmux.address().port, '127.0.0.1');
        } };
    },
  };
  const s = await setup(t, { board: true, server: { spaces } });
  const web = s.folder('web');
  assert.equal(await s.status(s.admin, '/api/projects', { projects: [project('redp', web, s.red)] }), 200);
  const port = s.server.address().port, key = 'k'.repeat(16);
  const headers = (p, more) => ({ 'x-homebot-key': key, authorization: 'Bearer host-key', origin: 'https://home.test', host: 'home.test', ...(p ? { cookie: p.cookie } : {}), ...more });
  const ask = (p, at, method = 'GET', more) => new Promise((ok, no) => {
    http.request({ port, host: '127.0.0.1', path: at, method, headers: headers(p, more) }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; }).on('end', () => ok({ status: res.statusCode, body: JSON.parse(body) }));
    }).on('error', no).end();
  });
  const open = (p, at) => new Promise((ok, no) => {
    const req = http.request({ port, host: '127.0.0.1', path: at, headers: headers(p, { connection: 'Upgrade', upgrade: 'websocket' }) });
    req.on('upgrade', (res, socket, head) => {
      assert.deepEqual(Object.keys(res.headers).sort(), ['connection', 'sec-websocket-accept', 'upgrade'], 'the headers are Homebot’s own');
      let got = String(head);
      socket.on('data', (d) => { got += d; }).on('end', () => ok(got)).on('error', no);
    }).on('response', (res) => { res.resume(); ok(res.statusCode); }).on('error', no).end();
  });

  // the same name, id and address from two people reach two terminal servers, each with that workspace's own key
  for (const at of ['/terminal/api/sessions', '/terminal/api/windows/main/0/capture']) {
    for (const p of [s.ann, s.bob]) assert.deepEqual((await ask(p, at)).body, [{ name: `Bearer ${p.id}` }], at);
  }
  assert.ok(seen.every((line) => line.endsWith('no secrets')), 'neither the cookie nor Homebot’s key goes on');
  for (const p of [s.ann, s.bob]) assert.equal(await open(p, '/terminal/ws?s=main'), `Bearer ${p.id}`);
  // a team project's: not for another team, not for a member who does not lead it, not one that is not there
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'member' });
  for (const p of [s.bob, s.dave]) {
    assert.equal((await ask(p, '/terminal/p/redp/api/sessions')).status, 404);
    assert.equal(await open(p, '/terminal/p/redp/ws?s=main'), 404);
  }
  assert.equal((await ask(s.admin, '/terminal/p/nothing/api/sessions')).status, 404);
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'admin' });
  assert.deepEqual((await ask(s.dave, '/terminal/p/redp/api/sessions')).body, [{ name: 'Bearer project-redp' }]);
  assert.equal(await open(s.dave, '/terminal/p/redp/ws?s=main'), 'Bearer project-redp');
  // signed out, from elsewhere, or by tmuxlab's own ways in
  assert.equal((await ask(null, '/terminal/api/sessions')).status, 401);
  assert.equal((await ask(s.ann, '/terminal/api/sessions', 'POST', { origin: 'https://evil.test' })).status, 403);
  assert.equal(await open(null, '/terminal/ws?s=main'), 401);
  const before = seen.length;
  for (const [method, at] of [['GET', 'devices'], ['POST', 'devices'], ['POST', 'share'], ['POST', 'token/rotate'], ['GET', 'proof?id=x'], ['POST', 'ports/3000/open']]) assert.equal((await ask(s.ann, `/terminal/api/${at}`, method)).status, 403, at);
  assert.equal(seen.length, before, 'none of them reached a terminal server');
  // what a workspace answers cannot run as a page of Homebot's
  const raw = (p, at, more) => new Promise((ok, no) => { http.request({ port, host: '127.0.0.1', path: at, headers: headers(p, more) }, (res) => { res.resume(); ok(res); }).on('error', no).end(); });
  answers = 'text/html';
  const inert = await raw(s.ann, '/terminal/api/x');
  assert.equal(inert.headers['content-type'], 'application/octet-stream');
  assert.equal(inert.headers['x-content-type-options'], 'nosniff');
  assert.equal(inert.headers['content-security-policy'], "sandbox; default-src 'none'");
  assert.equal((await raw(s.ann, '/terminal/api/x', { 'sec-fetch-dest': 'document' })).statusCode, 403);
  answers = 'application/json';
  // an open one ends when its team is archived
  const held = await new Promise((ok, no) => {
    hold = true;
    const req = http.request({ port, host: '127.0.0.1', path: '/terminal/p/redp/ws?s=main', headers: headers(s.dave, { connection: 'Upgrade', upgrade: 'websocket' }) });
    req.on('upgrade', (res, socket) => ok(socket)).on('error', no).end();
  });
  const ended = new Promise((ok) => held.on('close', ok).on('error', () => {}).resume());
  assert.equal(await s.status(s.admin, '/api/teams/archive', { id: s.red }), 200);
  await ended;
  assert.equal(await s.status(s.admin, '/api/teams/archive', { id: s.red, archived: false }), 200);
  hold = false;
  // the list being asked for leaves a sleeping workspace asleep; anything else wakes it
  asleep.add(s.ann.id);
  assert.deepEqual((await ask(s.ann, '/terminal/api/sessions')).body, []);
  assert.deepEqual(woken, []);
  assert.deepEqual((await ask(s.ann, '/terminal/api/workspace')).body, { workspace: true });
  await ask(s.ann, '/terminal/api/restore');
  assert.deepEqual(woken, [s.ann.id]);
  // removing a person stops their workspace
  assert.equal(await s.status(s.admin, '/api/people/remove', { id: s.bob.id, data: 'keep' }), 200);
  assert.ok(woken.includes(`stop ${s.bob.id}`));
  // and whoever loses the right to run things in a team project's workspace has it stopped, so nothing of theirs goes on
  const team = idOf('p', s.admin.who.org, 'redp');
  const stops = async (work) => { halted.length = 0; await work(); return halted.includes(team); };
  const member = (role) => () => s.status(s.admin, '/api/teams/members', { team: s.red, person: s.dave.id, role });
  assert.equal(await stops(member('admin')), false, 'gaining rights stops nothing');
  assert.equal(await stops(member('member')), true, 'no longer leads');
  assert.equal(await stops(member('viewer')), true, 'may now only look');
  await member('member')();
  assert.equal(await stops(() => s.status(s.admin, '/api/teams/members/remove', { team: s.red, person: s.dave.id })), true);
  await member('member')();
  assert.equal(await stops(() => s.status(s.admin, '/api/people/role', { id: s.dave.id, role: 'viewer' })), true);
  await s.status(s.admin, '/api/people/role', { id: s.dave.id, role: 'member' });
  assert.equal(await stops(() => s.status(s.admin, '/api/people/remove', { id: s.dave.id, data: 'keep' })), true);
  assert.equal(await stops(() => s.status(s.admin, '/api/teams/archive', { id: s.red })), true);
});
