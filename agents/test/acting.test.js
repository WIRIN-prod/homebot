// Permissions where no screen is in the way: an agent's tool key, work that starts by itself, and connections held open.
// Needs TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { project, run, setup, url } from './two-orgs.js';

const wait = (ms = 150) => new Promise((ok) => setTimeout(ok, ms));
const until = async (check, what) => { for (let i = 0; i < 200; i += 1) { if (await check()) return; await wait(20); } assert.fail(what); };
const card = { title: 'A card' };

// ann and dave in team Red's project, bob in team Blue's
async function teams(t, options) {
  const s = await setup(t, { board: true, ...options });
  const cwd = { red: s.folder('red'), blue: s.folder('blue') };
  assert.equal(await s.status(s.admin, '/api/projects', { projects: [project('redp', cwd.red, s.red), project('bluep', cwd.blue, s.blue)] }), 200);
  const demote = (p) => s.teams.setMember(s.admin.who, { team: s.red, person: p.id, role: 'viewer' });
  return { ...s, cwd, demote };
}

test('an agent’s key is one chat’s: no other chat, person or route, and nothing once it is closed', { skip: !url }, async (t) => {
  const s = await teams(t);
  const ann = await s.chat(s.ann, 'redp', s.cwd.red, 'ann'), bob = await s.chat(s.bob, 'bluep', s.cwd.blue, 'bob');
  const key = s.hub.toolKey(ann.id);
  assert.notEqual(key, s.hub.toolKey(bob.id));
  assert.equal((await s.tool(ann.id, '/api/ui/show_card', { args: card })).status, 200);

  // the chat is the key's, whatever id is sent: bob's chat is not read or written through ann's
  const seen = [];
  const { ui } = s.hub;
  s.hub.ui = (tid, ...rest) => { seen.push(tid); return ui(tid, ...rest); };
  await s.tool(ann.id, '/api/ui/show_card', { term: s.hub.terminalId(bob.id), args: card });
  assert.deepEqual(seen, [s.hub.terminalId(ann.id)]);

  for (const route of ['/api/workspace', '/api/sessions', '/api/projects', `/api/chats/${ann.id}/older`, '/api/apps', '/api/tasks']) {
    assert.equal((await s.tool(ann.id, route, {})).status, 401, route);
  }
  // neither Homebot's own key, which Caddy adds for any browser, nor a signed-in person's
  assert.equal(await s.status(s.ann, '/api/ui/show_card', { term: s.hub.terminalId(ann.id), args: card }), 401);

  assert.equal(await s.status(s.ann, `/api/sessions/${ann.sid}/close`, {}), 200);
  assert.equal((await s.tool(ann.id, '/api/ui/show_card', { args: card }, key)).status, 401);
});

test('a tool does what the chat’s person may do now, and no more', { skip: !url }, async (t) => {
  const s = await teams(t);
  const ann = await s.chat(s.ann, 'redp', s.cwd.red, 'ann');
  assert.equal((await s.tool(ann.id, '/api/tickets/tool', { tool: 'ticket_list' })).status, 200);
  await s.demote(s.ann);
  for (const [route, body] of [['/api/terminal/run', { command: 'id' }], ['/api/terminal/read', {}], ['/api/ui/show_card', { args: card }],
    ['/api/apps/tool', { tool: 'list' }], ['/api/tickets/tool', { tool: 'ticket_create', args: { title: 'x' } }], ['/api/workflows/tool', { tool: 'workflow_get' }], ['/api/ticket-draft/tool', { tool: 'ticket_draft' }]]) {
    assert.equal((await s.tool(ann.id, route, body)).status, 403, route);
  }
});

test('a viewer starts nothing: not a message, a schedule, a usage-limit wait or a ticket', { skip: !url }, async (t) => {
  const s = await teams(t);
  const ann = await s.chat(s.ann, 'redp', s.cwd.red, 'ann');
  const ticket = (await s.json(s.ann, '/api/tasks', { project: 'redp', title: 'red work' })).task;
  const due = { project: 'redp', provider: 'claude', text: 'by the clock', at: Date.now() - 1000, repeat: 'daily' };
  assert.equal(await s.status(s.ann, '/api/schedules', due), 200);
  await s.demote(s.ann);

  const sent = [];
  const { create, send } = s.hub;
  s.hub.create = (...a) => { sent.push(a); return create(...a); };
  s.hub.send = (...a) => { sent.push(a); return send(...a); };
  for (const [route, body] of [[`/api/sessions/${ann.sid}/send`, { text: 'hi' }], ['/api/sessions', { provider: 'claude', cwd: s.cwd.red, project: 'redp' }],
    ['/api/schedules', due], [`/api/tasks/${ticket.id}/move`, { column: 'in-progress' }], [`/api/tasks/${ticket.id}/continue`, {}]]) {
    assert.ok([400, 403].includes(await s.status(s.ann, route, body)), route);
  }
  const sessions = s.workspace.view().sessions.length;
  await s.workspace.tick();
  const [schedule] = s.workspace.view().schedules;
  assert.match(schedule.error, /may no longer start/);
  assert.equal(s.workspace.view().sessions.length, sessions, 'nothing is opened for it');
  s.workspace.sessionOf(ann.id).resume = { at: 0 };
  await s.workspace.tick();
  assert.equal(s.workspace.sessionOf(ann.id).resume, undefined);
  await assert.rejects(s.workspace.send(ann.sid, { text: 'a step’s answer' }), (e) => e.status === 403);
  assert.deepEqual(sent, []);
});

test('a stream and a terminal close within a check of the right being lost, however it was lost', { skip: !url }, async (t) => {
  const sockets = new Set();
  const tmux = http.createServer();
  tmux.on('upgrade', (req, socket) => { sockets.add(socket); socket.on('error', () => {}); socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); });
  await new Promise((ok) => tmux.listen(0, '127.0.0.1', ok));
  t.after(() => { for (const x of sockets) x.destroy(); tmux.close(); });
  const s = await teams(t, { server: { streamCheck: 30, terminals: `127.0.0.1:${tmux.address().port}` } });
  const ann = await s.chat(s.ann, 'redp', s.cwd.red, 'ann');
  assert.equal(await s.status(s.ann, `/api/sessions/${ann.sid}`, { shared: true }), 200);

  const terminal = (p) => new Promise((resolve, reject) => {
    const req = http.request({ port: s.server.address().port, host: '127.0.0.1', path: '/terminal/ws?s=main', headers: { connection: 'Upgrade', upgrade: 'websocket', origin: 'https://home.test', host: 'home.test', 'x-homebot-key': 'k'.repeat(16), cookie: p.cookie } });
    req.on('upgrade', (res, socket) => { const it = { status: 101, closed: false }; socket.on('error', () => {}); socket.on('close', () => { it.closed = true; }); socket.resume(); sockets.add(socket); resolve(it); });
    req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode }); });
    req.on('error', reject);
    req.end();
  });
  const stream = async (p) => {
    const res = await s.ask(p, `/api/chats/${ann.id}/events`);
    const it = { status: res.status, closed: false };
    res.text().then(() => { it.closed = true; }, () => { it.closed = true; });
    return it;
  };
  const reading = await stream(s.dave), typing = await terminal(s.dave), mine = await stream(s.ann);
  assert.deepEqual([reading.status, typing.status], [200, 101]);
  assert.equal((await terminal(s.vic)).status, 101, 'vic only views Red, but is a member of the organisation');

  // behind the service's back, so nothing cuts them: only the check does
  await run(s.dbUrl, 'delete from team_members where user_id = $1', [s.dave.id]);
  await until(() => reading.closed, 'the stream of a team they left');
  await wait();
  assert.equal(typing.closed, false, 'their own terminal is theirs still');
  await run(s.dbUrl, "update memberships set role = 'viewer' where user_id = $1", [s.dave.id]);
  await until(() => typing.closed, 'the terminal of one who may only look');
  assert.equal((await terminal(s.dave)).status, 403);
  assert.equal(mine.closed, false);
});
