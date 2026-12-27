// Every way into the agent service, tried as the wrong person. The routes come from the server's own list, so a new one is
// tried without anyone remembering to: it must refuse, or be named below as answering each person with their own things.
// Needs TEST_DATABASE_URL, like auth.test.js. The same through Caddy: test/stage.sh boundaries.
//
// Something new that is someone's (a workspace, part 6): make it in `belongings`, give it a canary (a word starting "zq"),
// add its id to what `named` sends, its state to `held`, and an EXAMPLES line for each route that has it in the path.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { createConfig } from '../config.js';
import { fakeRun } from '../fake.js';
import { createOpencodeConfig } from '../opencode-config.js';
import { readIdentity, IDENTITY_HEADER } from '../../lib/auth.js';
import { project, run, setup, url } from './two-orgs.js';

const CANARY = /zq[a-z]+/g;
const KEY = 'k'.repeat(16), HOME = { origin: 'https://home.test', 'x-forwarded-host': 'home.test' };

// routes no session is asked for. A new one fails here until someone has said why anyone may call it.
const PUBLIC = ['* /gate', 'GET /api/busy', 'GET /open-app', 'POST /hook/:app/:token', 'GET /auth', 'GET /api/auth/state', 'GET /healthz', 'GET /readyz',
  ...['login', 'setup', 'logout', 'invitation', 'join', 'forgot', 'reset', 'two-step', 'two-step/start', 'two-step/confirm'].map((a) => `POST /api/auth/${a}`)];

// routes that answer anyone, each with their own things. Everything else must refuse a request naming someone else's.
const OWN = [
  // lists, cut to what the person sees
  'GET /api/workspace', 'GET /api/chats', 'GET /api/chats/search', 'GET /api/notices', 'GET /api/tasks', 'GET /api/apps', 'GET /api/apps/overview',
  'GET /api/chats/others', 'GET /api/audit', 'GET /api/audit/export', 'GET /api/teams', 'GET /api/defaults', 'GET /api/pipelines', 'GET /api/build', 'GET /api/git', 'GET /api/secrets', 'GET /api/budgets', 'GET /api/quick',
  // your own account, and your own organisation's people and teams
  // exports are each person's own; deletions and retention are of your own organisation
  'GET /api/exports', 'GET /api/deletions', 'GET /api/workspaces', 'GET /api/space-rules', 'GET /api/retention', 'POST /api/retention',
  'GET /api/account', 'GET /api/two-step', 'GET /api/account/agents', 'POST /api/account/name', 'POST /api/account/sessions/end-others', 'POST /api/account/notice', 'GET /api/people', 'GET /api/people/access', 'POST /api/two-step/require', 'POST /api/teams', 'POST /api/invitations',
  // your own project list, upload, and the drafts beside a form
  'POST /api/projects', 'POST /api/uploads', 'GET /api/ticket-draft', 'POST /api/ticket-draft', 'GET /api/workflows/options', 'GET /api/workflows/:id/draft', 'POST /api/workflows/:id/draft', 'POST /api/workflows/:id/chat',
  // the server's own, the same whoever asks in the first organisation; a second one is refused them (below)
  // (with workspaces on, each reads their own: workspace-routes.test.js)
  'GET /library/files', 'GET /library/read', 'GET /library/raw', 'GET /library/asset', 'GET /library/page', 'GET /library/search',
  'GET /api/opencode/status', 'GET /api/usage', 'GET /api/usage/history', 'GET /api/usage/report', 'GET /api/prices', 'POST /api/prices', 'GET /api/opencode/providers', 'GET /api/opencode/providers/known', 'GET /api/opencode/providers/uses',
  ...['opencode', 'mcp', 'opencode/settings', 'opencode/loaded', 'skills', 'plugins', 'plugins/search'].map((n) => `GET /api/config/${n}`),
  'POST /api/config/opencode/check', 'POST /api/config/reload', 'POST /api/opencode/install', 'POST /api/opencode/restart',
];

// an id for each route that has one in its path
const chats = (action) => ({ id: (v) => v.chat, action });
const sessions = { sid: (v) => v.sid };
const tickets = { id: (v) => v.ticket };
const runs = { id: (v) => v.run };
const apps = { id: (v) => v.app, run: () => 'x' };
const EXAMPLES = [
  [/^\/api\/exports\/:id\//, { id: (v) => v.export }],
  [/^\/api\/chats\/:id\//, chats()], [/^\/api\/sessions\/:sid/, sessions], [/^\/api\/tasks\/:id/, tickets], [/^\/api\/pipelines\/:id/, runs], [/^\/api\/apps\/(runs\/:run|:id)/, apps],
  [/^\/api\/workflows\/:id\//, { id: () => 'software-factory' }], [/^\/api\/ui\/:name$/, { name: () => 'show_card' }],
  [/^\/hook\/:app\/:token$/, { app: (v) => v.app, token: () => 'x'.repeat(43) }],
];
const fill = (at, v) => at.replace(/:(\w+)/g, (_, name) => {
  const make = EXAMPLES.find(([re]) => re.test(at))?.[1][name];
  assert.ok(make, `${at} needs an example id: add it to EXAMPLES`);
  return encodeURIComponent(make(v));
});

// every id of theirs, under every name a route reads one by
const named = (v) => ({ cwd: v.cwd, project: v.project, chat: v.chat, team: v.team, person: v.person, scope: v.scope, board: v.scope, id: v.person, to: v.person, run: v.run, app: v.app, pr: '1', source: 'uncommitted', provider: 'claude' });
// where one of those names means something else
const SENDS = {
  'POST /api/account/sessions/end': (v) => ({ id: v.signIn }),
  'POST /api/invitations/cancel': (v) => ({ id: v.invitation }),
  'POST /api/invitations': () => ({ email: `new${Math.random().toString(36).slice(2)}@example.test`, role: 'member' }),
  'POST /api/teams': () => ({ name: `Team ${Math.random().toString(36).slice(2)}` }),
  'POST /api/teams/rename': (v) => ({ id: v.team, name: 'taken' }),
  'POST /api/teams/archive': (v) => ({ id: v.team }),
  'POST /api/people/role': (v) => ({ id: v.person, role: 'viewer' }),
  'POST /api/people/remove': (v) => ({ id: v.person, data: 'delete' }),
  'POST /api/schedules': (v) => ({ remove: v.schedule }),
  'POST /api/sessions': (v) => ({ chat: v.chat }),
  'POST /api/uploads': () => ({}),
  'POST /api/secrets': (v) => ({ ...v.secret, value: 'taken' }),
  'POST /api/secrets/remove': (v) => v.secret,
  // their own list, with the other's project written into it
  'POST /api/projects': (v, mine) => ({ projects: [...mine, project(v.project, v.cwd)] }),
};

const everything = (dir) => {
  const none = async () => ({});
  return {
    // there so that their routes are; never the real ones of this machine
    opencode: { status: () => ({ state: 'missing' }), installed: () => false, install: none, restart: none, client: none, home: dir },
    opencodeConfig: createOpencodeConfig({ home: dir, env: {} }),
    config: createConfig({ home: dir, run: fakeRun(dir) }),
    home: dir,
  };
};

async function world(t, options = {}) {
  t.mock.method(console, 'error', () => {}); // stand-ins fail behind some refusals
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bounds-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = await setup(t, { board: true, apps: true, server: { ...everything(dir), ...options } });
  // a person for each role: admin and eve (administrators), bob (leads Blue), ann and dave (members), vic (viewer)
  await s.teams.setMember(s.admin.who, { team: s.blue, person: s.bob.id, role: 'admin' });
  await run(s.dbUrl, "update memberships set role = 'viewer' where user_id = $1", [s.vic.id]);
  // one connection for the looks at what is held: there are thousands
  const db = new pg.Client({ connectionString: s.dbUrl });
  await db.connect();
  db.on('error', () => {}); // the database is dropped with it
  t.after(() => db.end());
  return { ...s, sql: async (text, values) => (await db.query(text, values)).rows };
}

// what is somebody's: ann's alone, and team Red's. Every word starting "zq" in here must reach nobody else.
async function belongings(s) {
  const settled = async () => { for (let i = 0; i < 200 && s.workspace.view().sessions.some((x) => x.state === 'working'); i += 1) await new Promise((ok) => setTimeout(ok, 20)); };
  const folder = (name) => { const f = s.folder(name); fs.writeFileSync(path.join(f, `zq${name}file.md`), `zq${name}content`); return f; };
  const mine = async (who) => (await s.json(who, '/api/workspace')).projects;
  const make = async (by, projectId, team, word) => {
    const cwd = folder(word);
    const made = { ...project(projectId, cwd, team), label: `zq${word}label` };
    assert.equal(await s.status(by, '/api/projects', { projects: [...await mine(by), made] }), 200);
    const chat = await s.chat(s.ann, projectId, cwd, `zq${word}chat`);
    assert.ok((await s.json(s.ann, '/api/schedules', { project: projectId, provider: 'claude', text: `zq${word}later`, at: Date.now() + 1_000_000, repeat: 'daily' })).schedule);
    const { task } = await s.json(s.ann, '/api/tasks', { project: projectId, title: `zq${word}ticket` });
    assert.equal(await s.status(by, '/api/pipelines', { project: projectId, steps: [{ id: 'test', name: `zq${word}step`, command: 'true', group: 'check' }] }), 200);
    const { run: pipelineRun } = await s.json(s.ann, '/api/pipelines/start', { project: projectId });
    // a quick command of the project's, and one of ann's own
    for (const own of [{ project: projectId }, {}]) assert.equal(await s.status(s.ann, '/api/quick', { ...own, label: `zq${word}quick`, kind: 'terminal', text: `zq${word}command` }), 200);
    s.notices.add({ kind: 'board', title: `zq${word}notice`, url: '/', project: projectId, ...(team ? {} : { to: s.ann.id }) });
    // an app of an agent's in that project
    assert.equal(await s.status(s.ann, `/api/sessions/${chat.sid}`, { mode: 'auto' }), 200);
    const app = `${word}app`, files = { 'ui/index.html': `<!doctype html><title>zq${word}page</title>`, 'main.py': 'from homebot import app\n' };
    for (const tool of ['test', 'create']) await s.tool(chat.id, '/api/apps/tool', { tool, args: { id: app, name: `zq${word}app`, files } });
    assert.ok(s.apps.box.find({ id: app }), app);
    await settled();
    const schedule = s.workspace.view().schedules.find((x) => x.text === `zq${word}later`).id;
    return { cwd, project: projectId, chat: chat.id, sid: chat.sid, ticket: task.id, run: pipelineRun.id || pipelineRun, schedule, app, person: s.ann.id, team: s.red, scope: team || s.ann.id };
  };
  const invited = await s.json(s.admin, '/api/invitations', { email: 'zqinvited@example.test', role: 'member' });
  const signIn = (await s.json(s.ann, '/api/account')).sessions[0].id;
  const invitation = (await s.json(s.admin, '/api/people')).invitations[0].id;
  assert.ok(invited && signIn && invitation);
  const ann = { ...await make(s.ann, 'annp', undefined, 'ann'), signIn, invitation, secret: { kind: 'person', owner: s.ann.id, name: 'zqannsecret' } };
  const red = { ...await make(s.admin, 'redp', s.red, 'red'), signIn, invitation, secret: { kind: 'team', owner: s.red, name: 'zqredsecret' } };
  for (const [by, { secret }] of [[s.ann, ann], [s.admin, red]]) assert.equal(await s.status(by, '/api/secrets', { ...secret, value: 'kept' }), 200);
  for (const [by, v, body] of [[s.ann, ann, {}], [s.admin, red, { kind: 'team', id: s.red }]]) {
    assert.equal(await s.status(by, '/api/exports', body), 200);
    await s.server.data.exports.idle();
    v.export = (await s.json(by, '/api/exports')).exports[0].id;
  }
  await s.workspace.saved();
  return { ann, red };
}

// all of it as it stands, to see that nothing was changed
async function held(s, { ann, red }) {
  await s.workspace.saved();
  const w = s.workspace.view();
  const theirs = (p) => p === 'annp' || p === 'redp';
  const board = s.tasks.view();
  return JSON.parse(JSON.stringify({
    projects: w.projects.filter((p) => theirs(p.id)), sessions: w.sessions.filter((x) => theirs(x.project)), schedules: w.schedules.filter((x) => theirs(x.project)),
    tickets: board.tasks.filter((x) => theirs(x.project)), boards: [ann.scope, red.scope].map((x) => board.boards[x]),
    pipelines: s.pipelines.view(),
    apps: [ann.app, red.app].map((id) => s.apps.box.find({ id })),
    files: [ann.cwd, red.cwd].map((d) => fs.readdirSync(d).map((f) => [f, fs.readFileSync(path.join(d, f), 'utf8')])),
    people: await s.sql('select u.id, u.name, u.email, m.role from users u join memberships m on m.user_id = u.id where u.id = any($1) order by u.id', [[s.ann.id, s.dave.id, s.admin.id]]),
    teams: await s.sql('select t.id, t.name, m.user_id, m.role from teams t left join team_members m on m.team_id = t.id where t.id = $1 order by m.user_id', [s.red]),
    signIns: await s.sql('select count(*)::int as n from auth_sessions where user_id = $1', [s.ann.id]),
    invitations: await s.sql("select id, email, role from invitations where email = 'zqinvited@example.test'"),
    secrets: await s.sql('select kind, owner, name, updated from secrets order by name'),
    appRows: await s.sql('select id, user_id, team_id, shared from apps where id = any($1) order by id', [[ann.app, red.app]]),
  }));
}

// one request, as whoever; an open stream is not waited for
async function call(s, person, method, at, body) {
  const r = await fetch(s.base + at, { method, redirect: 'manual', headers: { authorization: `Bearer ${KEY}`, ...HOME, cookie: person.cookie }, body: method === 'POST' ? JSON.stringify(body) : undefined });
  if (r.headers.get('content-type')?.startsWith('text/event-stream')) { await r.body.cancel(); return { status: r.status, text: 'an open stream' }; }
  return { status: r.status, text: await r.text() };
}

const methodOf = (r) => (r.method === 'POST' ? 'POST' : 'GET');
const sessionRoutes = (s) => s.server.routes.filter((r) => !['public', 'tool'].includes(r.permission));

// every route as `person`, naming `theirs`
async function attempt(s, person, who, theirs, all, only = () => true, canary = CANARY) {
  const before = await held(s, all);
  // a canary the request itself carried may come back: in an error, not as anything learned
  for (const r of sessionRoutes(s).filter(only)) {
    const name = `${methodOf(r)} ${r.path}`, method = methodOf(r);
    const sends = SENDS[name]?.(theirs, JSON.parse((await call(s, person, 'GET', '/api/workspace')).text).projects) ?? named(theirs);
    const at = fill(r.path, theirs) + (method === 'GET' ? `?${new URLSearchParams({ ...named(theirs), q: 'zq' })}` : `?board=${encodeURIComponent(theirs.scope)}`);
    const { status, text } = await call(s, person, method, at, sends);
    const what = `${who}: ${name} → ${status} ${text.slice(0, 300)}`;
    assert.ok(status < 500, what);
    assert.ok(status >= 400 || OWN.includes(name), `not refused. ${what}`);
    assert.deepEqual(text.match(canary) ?? [], [], `told what is not theirs. ${what}`);
    if (method === 'POST') assert.deepEqual(await held(s, all), before, `changed something. ${what}`);
  }
}

test('the lists of what needs no session, and of what answers everyone, hold only routes there are', { skip: !url }, async (t) => {
  const s = await world(t);
  const all = s.server.routes.map((r) => `${r.method} ${r.path}`);
  assert.deepEqual(s.server.routes.filter((r) => r.permission === 'public').map((r) => `${r.method} ${r.path}`).sort(), [...PUBLIC].sort());
  assert.deepEqual([...OWN, ...Object.keys(SENDS)].filter((name) => !all.includes(name)), []);
});

test('no session, another key or a tool’s key opens no route', { skip: !url }, async (t) => {
  const s = await world(t);
  const { ann } = await belongings(s);
  const toolKey = s.hub.toolKey(ann.chat);
  for (const r of s.server.routes.filter((x) => x.permission !== 'public')) {
    const tool = r.permission === 'tool', method = methodOf(r), at = s.base + fill(r.path, ann);
    const ask = async (headers) => { const x = await fetch(at, { method, headers, body: method === 'POST' ? '{}' : undefined }); await x.body?.cancel(); return x.status; };
    const what = `${method} ${r.path}`;
    assert.equal(await ask({ ...HOME, cookie: s.ann.cookie }), 401, `no key: ${what}`);
    assert.equal(await ask({ ...HOME, authorization: 'Bearer not-the-key-at-all', cookie: s.ann.cookie }), 401, `wrong key: ${what}`);
    if (tool) assert.equal(await ask({ ...HOME, authorization: `Bearer ${KEY}`, cookie: s.ann.cookie }), 401, `Homebot’s key on a tool: ${what}`);
    else {
      // the file library answers 401, as the reader it took over from did
      assert.equal(await ask({ ...HOME, authorization: `Bearer ${KEY}` }), r.path.startsWith('/library/') ? 401 : 403, `signed out: ${what}`);
      assert.equal(await ask({ ...HOME, authorization: `Bearer ${toolKey}`, cookie: s.ann.cookie }), 401, `a tool’s key: ${what}`);
    }
  }
});

test('nobody gets at what is another person’s, team’s or organisation’s, on any route', { skip: !url }, async (t) => {
  const s = await world(t);
  // what each outsider is told by the lists while there is nothing to tell: counts and all
  const outsiders = { bob: s.bob, eve: s.eve };
  const LISTS = sessionRoutes(s).filter((r) => r.method === 'GET' && !r.path.includes(':') && OWN.includes(`GET ${r.path}`)).map((r) => r.path);
  const told = async (person) => Object.fromEntries(await Promise.all(LISTS.map(async (at) => {
    const { status, text } = await call(s, person, 'GET', at);
    return [at, `${status} ${text.replace(/"request":"[0-9a-f-]{36}"/g, '"request"').replace(/\d{12,}|\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'when')}`];
  })));
  const before = {};
  for (const [who, p] of Object.entries(outsiders)) before[who] = await told(p);

  const all = await belongings(s);
  for (const [who, p] of Object.entries(outsiders)) {
    const after = await told(p);
    for (const at of LISTS.filter((x) => !['/api/people', '/api/people/access', '/api/audit', '/api/audit/export'].includes(x))) assert.equal(after[at], before[who][at], `${who}: ${at} changed with what is not theirs`);
  }
  // the canaries are really there for whoever may see them, or the checks below would prove nothing
  assert.match((await call(s, s.ann, 'GET', '/api/workspace')).text, /zqannlabel[\s\S]*zqredlabel/);
  assert.match((await call(s, s.dave, 'GET', '/api/tasks')).text, /zqredticket/);

  for (const [who, p] of Object.entries(outsiders)) for (const [whose, v] of Object.entries(all)) await attempt(s, p, `${who} at ${whose}’s`, v, all);
  // the same team does not make ann's own things dave's, and a viewer of it changes nothing of the team's
  const annOnly = (s2) => ({ ...s2, ann: s2.ann });
  const redSeen = (r) => r.method === 'POST';
  const hidden = async (who, p) => {
    const w = (await call(s, p, 'GET', '/api/workspace')).text + (await call(s, p, 'GET', '/api/tasks')).text + (await call(s, p, 'GET', '/api/apps')).text + (await call(s, p, 'GET', '/api/chats/search?q=zq')).text;
    assert.deepEqual(w.match(/zqann[a-z]*/g) ?? [], [], who);
  };
  for (const [who, p] of [['dave', s.dave], ['vic', s.vic]]) await hidden(who, p);
  await attemptPrivate(s, s.dave, 'dave at ann’s own', annOnly(all).ann, all);
  await attemptPrivate(s, s.vic, 'vic at ann’s own', all.ann, all);
  await attempt(s, s.vic, 'vic, a viewer, at red’s', all.red, all, redSeen);
});

// someone of the same team at ann's own things: what names her team's board or their own is theirs to use
async function attemptPrivate(s, person, who, theirs, all) {
  const { team, ...rest } = theirs;
  await attempt(s, person, who, { ...rest, team: s.blue }, all, (r) => !/^\/api\/teams/.test(r.path), /zqann[a-z]*/g);
}

test('an agent’s tools reach nothing that is not its chat’s person’s', { skip: !url }, async (t) => {
  const s = await world(t, { poll: 2000 });
  const all = await belongings(s);
  // what each tool route can be asked for by name. A new tool route fails until it is here.
  const TOOLS = {
    '/api/terminal/run': () => [{ command: 'true' }],
    '/api/terminal/read': () => [{}],
    '/api/ui/:name': (v) => [{ args: { title: 'mine', path: path.join(v.cwd, `zq${v.project.slice(0, -1)}file.md`) } }],
    '/api/apps/tool': (v) => [...['list', 'secrets'].map((tool) => ({ tool })), ...['get', 'logs', 'run', 'update', 'delete', 'test', 'create'].map((tool) => ({ tool, args: { id: v.app, files: { 'main.py': 'x' } } }))],
    '/api/tickets/tool': (v) => [{ tool: 'ticket_list', args: { project: v.project } }, { tool: 'ticket_update', args: { id: v.ticket, title: 'taken' } }, { tool: 'ticket_create', args: { title: 'in', parent: v.ticket, project: v.project } }, { tool: 'ticket_report', args: { notes: 'x' } }, { tool: 'ticket_ask', args: { questions: [{ question: 'x?' }] } }],
    '/api/workflows/tool': (v) => ['workflow_options', 'workflow_get', 'workflow_propose'].map((tool) => ({ tool, args: { project: v.project, board: v.scope, workflow: 'software-factory' } })),
    '/api/ticket-draft/tool': (v) => ['ticket_draft', 'ticket_propose'].map((tool) => ({ tool, args: { project: v.project, title: 'x' } })),
  };
  const cwd = s.folder('bobs');
  assert.equal(await s.status(s.bob, '/api/projects', { projects: [project('bobp', cwd)] }), 200);
  const bobs = await s.chat(s.bob, 'bobp', cwd, 'mine');
  assert.equal(await s.status(s.bob, `/api/sessions/${bobs.sid}`, { mode: 'auto' }), 200);
  const eves = s.folder('eves');
  assert.equal(await s.status(s.eve, '/api/projects', { projects: [project('evep', eves)] }), 200);
  const hers = await s.chat(s.eve, 'evep', eves, 'mine');
  assert.equal(await s.status(s.eve, `/api/sessions/${hers.sid}`, { mode: 'auto' }), 200);

  const before = await held(s, all);
  for (const r of s.server.routes.filter((x) => x.permission === 'tool')) {
    assert.ok(TOOLS[r.path], `${r.path} needs its calls: add it to TOOLS`);
    for (const [who, chat] of [['bob', bobs], ['eve', hers]]) {
      for (const [whose, v] of Object.entries(all)) {
        for (const body of TOOLS[r.path](v)) {
          // another chat's terminal id, and theirs by name, in the body: neither is believed
          const sent = { ...body, term: s.hub.terminalId(v.chat), chat: v.chat };
          let answer = await s.tool(chat.id, fill(r.path, v), sent);
          // what waits for the person's yes gets it: the refusal must not rest on their saying no
          if (answer.body.waiting) {
            let asks;
            (await s.hub.subscribe(chat.id, (e) => { asks ||= e.asks; }))();
            assert.equal(await s.status(who === 'bob' ? s.bob : s.eve, `/api/chats/${chat.id}/answer`, { askId: asks[0].id, decision: 'allow' }), 200);
            answer = await s.tool(chat.id, fill(r.path, v), { ...sent, askId: answer.body.askId });
          }
          const what = `${who}’s agent at ${whose}’s: ${r.path} ${body.tool || ''} → ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`;
          assert.ok(answer.status < 500, what);
          assert.ok(!answer.body.waiting, what);
          assert.deepEqual(JSON.stringify(answer.body).match(CANARY) ?? [], [], `told what is not theirs. ${what}`);
        }
        assert.deepEqual(await held(s, all), before, `${who}’s agent changed something of ${whose}’s through ${r.path}`);
      }
    }
  }
});

test('a second organisation gets nothing that is this server’s own', { skip: !url }, async (t) => {
  const s = await world(t);
  const cwd = s.folder('eves');
  assert.equal(await s.status(s.eve, '/api/projects', { projects: [project('evep', cwd)] }), 200);
  const SERVERS = ['terminal', 'files', 'tools', 'providers', 'cost.all', 'server'];
  for (const r of sessionRoutes(s).filter((x) => SERVERS.includes(x.permission))) {
    const method = methodOf(r);
    const { status } = await call(s, s.eve, method, `${fill(r.path, { app: 'x', chat: 'claude:x' })}?cwd=${encodeURIComponent(cwd)}`, { cwd, command: 'id', project: cwd });
    assert.equal(status, 403, `${method} ${r.path} (${r.permission})`);
  }
  assert.equal(await s.status(s.eve, '/api/usage?provider=claude'), 403, 'what is left of the server’s subscription');
  // the signed name is all the reader, and so the file library, goes by
  const signed = await s.ask(s.eve, '/auth?pages');
  const { can } = readIdentity(signed.headers.get(IDENTITY_HEADER), 'i'.repeat(32));
  assert.deepEqual(can.filter((p) => SERVERS.includes(p)), []);
  assert.ok(can.includes('chat'));
  assert.equal(await s.status(s.eve, '/auth?prefect'), 403);
});

test('a terminal’s WebSocket opens only for its person’s own page', { skip: !url }, async (t) => {
  const sockets = new Set();
  const tmux = http.createServer();
  tmux.on('upgrade', (req, socket) => { sockets.add(socket); socket.on('error', () => {}); socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); });
  await new Promise((ok) => tmux.listen(0, '127.0.0.1', ok));
  t.after(() => { for (const x of sockets) x.destroy(); tmux.close(); });
  const s = await world(t, { terminals: `127.0.0.1:${tmux.address().port}` });
  const open = (person, more = {}, at = '/terminal/ws?s=main') => new Promise((resolve, reject) => {
    const req = http.request({ port: s.server.address().port, host: '127.0.0.1', path: at, headers: { connection: 'Upgrade', upgrade: 'websocket', origin: 'https://home.test', host: 'home.test', 'x-homebot-key': KEY, ...(person ? { cookie: person.cookie } : {}), ...more } });
    req.on('upgrade', (res, socket) => { socket.on('error', () => {}); sockets.add(socket); socket.destroy(); resolve(101); });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(await open(s.ann), 101);
  assert.equal(await open(null), 401, 'signed out');
  assert.equal(await open(s.vic), 403, 'a viewer');
  assert.equal(await open(s.eve), 403, 'another organisation: the terminals are this server’s');
  assert.equal(await open(s.ann, { 'x-homebot-key': 'not-the-key-at-all' }), 401);
  assert.equal(await open(s.ann, { origin: 'https://evil.test' }), 403);
  assert.equal(await open(s.ann, {}, '/api/workspace'), 404);
});

// Known and waiting for workspaces (part 6): agents, terminals and ! commands run as one server user, so anyone who has
// them can read any folder, and a project may name any folder. Part 6 replaces this with tests that they cannot.
test.todo('part 6: a project or a terminal cannot reach another workspace’s files, processes or keys');
