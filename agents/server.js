// The agent service: runs on the host, listens on this machine only, and serves nothing without the key
// that Homebot's Caddy adds after checking you are signed in.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createHub } from './hub.js';
import { createConfig } from './config.js';
import { claudeProvider } from './claude.js';
import { codexProvider } from './codex.js';
import { createOpencode } from './opencode-server.js';
import { createOpencodeConfig } from './opencode-config.js';
import { createSettings } from './opencode-settings.js';
import { guard, trust } from './opencode-trust.js';
import { TOOL_ROUTES, toolKey, writeBridge, mcpBridge } from './homebot-tools.js';
import { opencodeProvider } from './opencode.js';
import { createProviders } from './opencode-providers.js';
import { board, fakeFlow, fakeProvider, fakeRun } from './fake.js';
import { createWorkspace } from './workspace.js';
import { createStore } from './store.js';
import { createDb } from './db.js';
import { readHistory } from './history-worker.js';
import { CHAT, CHAT_RE, fail, isFolder, MODES } from './check.js';
import { changes, findFiles, saveUpload, uploaded } from './folder.js';
import { readMemory, writeMemory } from './memory.js';
import { latestBuild } from './build.js';
import { shell } from './terminal.js';
import { createApps, HOOK_BODY } from './apps.js';
import { createAppApi } from './app-api.js';
import { listenAsk } from './ask.js';
import { createHelpers } from './helpers.js';
import { createDrafts } from './workflow-drafts.js';
import { createTicketDrafts } from './ticket-drafts.js';
import { createTasks } from './tasks.js';
import { createPipelines } from './pipelines.js';
import { fakeApps } from './fake-apps.js';
import { notify } from './notify.js';
import { checkBranch } from './branch-check.js';
import { createNotices } from './notices.js';
import { createAccess, EVERYTHING, mayWork, mergeProjects, ownersOnly } from './access.js';
import { createTables } from './tables.js';
import { createAppBox } from './app-box.js';
import { createGate } from './gate.js';
import { createAuth } from './auth.js';
import { appsFor, createAppOwners } from './app-owners.js';
import { createTeams } from './teams.js';
import { createLive, handOver, owned, stopPerson } from './removal.js';
import { terminalProxy } from './terminal-proxy.js';
import { createMail, siteAddress } from './mail.js';
import { COOKIE_NAME, IDENTITY_HEADER, signIdentity } from '../lib/auth.js';
import { sameOrigin, terminalAccess } from '../lib/guard.js';
import { forApp } from '../lib/notify.js';
import { usageHistory } from './usage-history.js';
import { addWorktree, commitAll, createPullRequest, diffOf, mergePullRequest, prDetail, pullBranch, openPulls, pullRequest, pushBranch, repo, suggestMessage, switchBranch } from './git.js';

const digest = (s) => crypto.createHash('sha256').update(s).digest();

async function body(req, limit = 1_000_000, tooLong = fail(413, 'That message is too long.')) {
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > limit) throw tooLong; }
  try { return JSON.parse(text || '{}'); } catch { throw fail(400, 'Bad request.'); }
}
// the act element (its tool call id) a message answers, if it came from one
const answers = (id) => { if (id === undefined) return undefined; if (typeof id !== 'string' || !/^[\w.:-]{1,200}$/.test(id)) throw fail(400, 'Bad answer.'); return id; };
const message = (text) => { if (typeof text !== 'string' || !text.trim() || text.length > 100_000) throw fail(400, 'Write a message first.'); return text; };
async function bytes(req, limit = 20_000_000, tooLong = 'Files can be up to 20 MB.') {
  const parts = [];
  let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw fail(413, tooLong); parts.push(chunk); }
  return Buffer.concat(parts);
}
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const within = (at, root) => at === root || at.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
// the top folder the web app browses: DOCS_DIR, from the same .env file Compose reads, with Compose's default
function setting(name, env = process.env, file = new URL('../.env', import.meta.url)) {
  if (env[name]) return env[name];
  try { return parseEnv(fs.readFileSync(file, 'utf8'))[name]; } catch { return undefined; }
}
export const libraryRoot = (env, file) => setting('DOCS_DIR', env, file) || '/home/w1';
const UPLOADS = path.join(os.homedir(), 'homebot-uploads');
const ACTIONS = ['context', 'mcp', 'mcpReconnect', 'mcpToggle', 'compact', 'rewind', 'stopTask', 'reload'];
const mode = (value) => { if (value !== undefined && !MODES.includes(value)) throw fail(400, 'Unknown permission setting.'); return value; };

export function createServer({ hub, workspace, key, auth = null, db = null, teams = null, identityKey = '', uploads = UPLOADS, config = createConfig(), apps = null, appOwners = null, gate = null, tasks = null, pipelines = null, drafts = null, ticketDrafts = null, notices = createNotices(), opencode = null, opencodeConfig = createOpencodeConfig(), opencodeSettings = createSettings({ config: opencodeConfig, oc: opencode }), ready = () => [], helpers = createHelpers({ opencode }), home = os.homedir(), poll = 60_000, streamCheck = 25_000, terminals = '127.0.0.1:7681',library = libraryRoot(), webapps = process.env.HOMEBOT_WEBAPPS || path.join(home, '.config', 'homebot', 'webapps') }) {
  if (!key || key.length < 16) throw new Error('AGENTS_KEY must be at least 16 characters.');
  const expected = digest(`Bearer ${key}`), tools = digest(`Bearer ${toolKey(key)}`);
  const live = createLive(auth, streamCheck);
  // with accounts, the database says who may see what: without it nothing owned is served
  const access = !auth ? async () => EVERYTHING : db ? createAccess({ db, workspace, stored: workspace.stored, saved: workspace.saved, appOwners }) : async () => { throw fail(503, 'Who may see this cannot be checked without the database.'); };
  const providers = opencode &&createProviders({ oc: opencode, config: opencodeConfig, tasks });
  const send = (res, status, data) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)); };

  // a tool call that waits for the person answers "still waiting" after `poll`, and the tool server asks again with the same askId,
  // so no fetch or MCP client in between ever sees a request with no answer for minutes
  const waits = new Map();
  async function longPoll(res, askId, start) {
    let w = askId && waits.get(askId);
    if (askId && !w) throw fail(404, 'That question is no longer waiting (the agent service restarted). Ask again.');
    if (!w) {
      askId = crypto.randomUUID(); // never reused, not even after a restart, so no poll can pick up another chat's answer
      w = { result: start().then((text) => ({ text }), (error) => ({ error })) };
      waits.set(askId, w);
      w.result.then(() => setTimeout(() => waits.delete(askId), 600_000).unref()); // an answer nobody came back for is dropped
    }
    let timer;
    const r = await Promise.race([w.result, new Promise((resolve) => { timer = setTimeout(resolve, poll); })]);
    clearTimeout(timer);
    if (!r) return send(res, 200, { waiting: true, askId });
    waits.delete(askId);
    if (r.error) throw r.error;
    send(res, 200, { text: r.text });
  }

  // apps write their own folders, so nothing of yours runs in them
  const apart = (cwd) => !within(real(cwd), real(webapps));
  // a request may name only the folder of a project, chat or ticket (or one inside it), or the library's top folder itself
  // the projects, open chats and tickets this person sees; write: only those they may also change things in
  const places = (me, write = false) => {
    const w = workspace.view();
    return [...w.projects.filter(write ? me.useProject : me.seeProject), ...w.sessions.filter((s) => (write ? me.writeChat : me.seeChat)(s.chat, s)),
      ...(tasks?.view?.().tasks || []).filter((t) => (write ? me.useWork : me.seeWork)(t.project))].filter((x) => x.cwd);
  };
  const known = (cwd, me, write) => {
    if (!apart(cwd)) return false;
    const at = real(cwd);
    return at === real(library) || places(me, write).some((x) => within(at, real(x.cwd)));
  };
  const there = (cwd) => { if (!isFolder(cwd)) throw fail(400, 'That folder does not exist.'); return cwd; };
  const folder = (cwd, me, write) => { if (!known(there(cwd), me, write)) throw fail(404, 'No project or chat uses that folder.'); return cwd; };
  const ownFolder = (cwd) => { if (typeof cwd === 'string' && cwd && !apart(cwd)) throw fail(400, 'That folder belongs to an app.'); };

  // the folders you work in, for what is set up per project
  const folders = (me) => { const w = workspace.view(); return [...new Set([...w.projects.filter(me.useProject), ...w.sessions.filter((s) => me.writeChat(s.chat, s))].map((x) => x.cwd).filter((c) => c && isFolder(c) && apart(c)))]; };
  async function settings(req, res, url, name, me) {
    if (req.method === 'GET') {
      if (name === 'opencode') return send(res, 200, { ...opencodeConfig.read(url.searchParams.get('project') || '', folders(me)), folders: folders(me), settings: opencodeConfig.settings });
      if (name === 'mcp') {
        const found = await config.mcpList(folders(me));
        return send(res, 200, { ...found, servers: [...found.servers, ...opencodeSettings.mcpRows(folders(me))], folders: folders(me) });
      }
      if (name === 'opencode/settings') return send(res, 200, { ...opencodeSettings.view(url.searchParams.get('project') || '', folders(me)), folders: folders(me) });
      if (name === 'opencode/loaded') return send(res, 200, await opencodeSettings.loaded(url.searchParams.get('project') || '', folders(me)));
      if (name === 'skills') return send(res, 200, { skills: config.skills(folders(me)) });
      if (name === 'plugins') return send(res, 200, await config.plugins());
      if (name === 'plugins/search') return send(res, 200, { plugins: await config.pluginSearch((url.searchParams.get('q') || '').slice(0, 100)) });
    } else if (req.method === 'POST') {
      const b = await body(req);
      if (name.startsWith('mcp') && b.cwd && b.agent !== 'opencode' && !b.agents?.includes?.('opencode')) folder(b.cwd, me, true); // the CLI is started there
      if (name === 'opencode') return send(res, 200, opencodeConfig.save(b.project || '', b.text, b.revision, folders(me)));
      if (name === 'opencode/check') return send(res, 200, opencodeConfig.check(b.project || '', b.text, folders(me)));
      if (name === 'opencode/add') return send(res, 200, opencodeConfig.add(b.project || '', b.text, b.key, folders(me)));
      if (name === 'opencode/undo') return send(res, 200, opencodeConfig.undo(b.project || '', b.revision, folders(me)));
      if (name === 'opencode/edit') return send(res, 200, opencodeConfig.edit(b.project || '', b.path, b.value, folders(me)));
      if (name === 'opencode/settings') { opencodeSettings.save(b, folders(me)); return send(res, 200, {}); }
      if (name === 'opencode/trust') { // only from this button: nothing an agent sends trusts a folder
        if (!folders(me).includes(b.project)) throw fail(404, 'No project or chat uses that folder.');
        trust(b.project);
        return send(res, 200, {});
      }
      if (name === 'mcp') {
        if (!Array.isArray(b.agents) || !b.agents.includes('opencode')) { await config.mcpAdd(b); return send(res, 200, {}); }
        const others = b.agents.filter((a) => a !== 'opencode');
        opencodeSettings.mcpAdd(b, folders(me), true); // refused before anything is added anywhere
        if (others.length) await config.mcpAdd({ ...b, agents: others });
        opencodeSettings.mcpAdd(b, folders(me));
        return send(res, 200, {});
      }
      if (name === 'mcp/remove') {
        if (b.agent === 'opencode') opencodeSettings.save({ section: 'mcp', op: 'remove', name: b.name, project: b.cwd }, folders(me));
        else await config.mcpRemove(b);
        return send(res, 200, {});
      }
      if (name === 'mcp/check') return send(res, 200, { servers: await config.mcpCheck(String(b.cwd || '')) });
      if (name === 'plugins') { await config.pluginDo(b); await hub.reload(); return send(res, 200, {}); }
      if (name === 'reload') return send(res, 200, { chats: await hub.reload() });
    }
    throw fail(404, 'Not found.');
  }

  // an agent's app tools act as whoever its chat is, and what they make is their team's in a team's project
  if (auth && apps) hub.guardApps(async (key) => {
    const chat = key && workspace.chatOwner(key);
    if (!chat) throw fail(409, 'Apps are not available to this chat yet.');
    await appOwners?.adopt();
    const user = chat.by || (await db.query('select user_id from homebot_first_owner()'))[0]?.user_id;
    const org = (await db.query('select homebot_org_of($1) as id', [user]))[0].id;
    if (!org) throw fail(403, 'Whoever this chat is may no longer use Homebot.');
    const who = { org, user };
    return appsFor(apps, await access(who), appOwners, { who, team: workspace.view().projects.find((p) => p.id === workspace.sessionOf(key)?.project)?.team });
  });

  // a project the person may not start a chat or a ticket in is, to them, not there
  const useProject = (mine, id) => { if (id && workspace.view().projects.some((p) => p.id === id && !mine.useProject(p))) throw fail(400, 'No such project.'); };
  const onBoard = (chat) => !!(tasks?.owns(chat) || drafts?.owns(chat) || ticketDrafts?.owns(chat));
  const boardOnly = (s) => !!(s.ticket || s.workflow || s.newTicket);
  // the board's tickets, and what waits for your OK to deploy: its ticket needs you, or the run itself when it was started by hand
  const boardNews = () => {
    const list = tasks?.news() || [];
    const projects = new Map((tasks?.view?.().tasks || []).map((t) => [t.id, t.project]));
    for (const { project, ...w } of pipelines?.waiting() || []) {
      projects.set(w.id, projects.get(w.id) ?? project);
      const t = list.find((x) => x.id === w.id);
      if (t) Object.assign(t, { state: 'needs', line: w.line }); else list.push(w);
    }
    return { list, projects };
  };
  const boardFor = (me) => { const { list, projects } = boardNews(); return list.filter((t) => me.seeWork(projects.get(t.id))); };

  // a ticket or a run as this person may act on it: not theirs to see is the same as not there
  const myWork = (me, project, write, what) => {
    if (!me.seeWork(project)) throw fail(404, `No such ${what}.`);
    if (write && !me.useWork(project)) throw fail(403, `You may see this ${what}, not change it.`);
  };
  // a board's workflows, columns and types
  const myBoard = (me, scope, write) => {
    const listed = scope === '' || scope === me.user || workspace.view().projects.some((p) => workspace.boardOf(p.id) === scope);
    if (!listed || !me.seeBoard(scope)) throw fail(404, 'No such board.');
    if (write && !me.useBoard(scope)) throw fail(403, 'You may see this board, not change it.');
    return scope;
  };
  // every board this person may see, each with a name, and which one each project's tickets are on
  async function boards(me, who) {
    const view = tasks.view(), own = workspace.personKey(me.user);
    const names = new Map(who && teams ? (await teams.list(who)).teams.map((t) => [t.id, t.name]) : []);
    const all = Object.fromEntries([...new Set([own, ...Object.keys(view.boards)])].filter(me.seeBoard)
      .map((scope) => [scope, { ...tasks.boardView(scope), name: names.get(scope) || (scope === own ? 'My board' : scope === '' ? 'The owner’s board' : 'Another person’s board') }]));
    const scopes = Object.fromEntries(workspace.view().projects.filter(me.seeProject).map((p) => [p.id, workspace.boardOf(p.id)]));
    return { ...view, ...tasks.boardView(own), own, boards: all, scopes, tasks: view.tasks.filter((t) => me.seeWork(t.project)) };
  }

  // an open chat or a chat by its key, as this person may act on it: not theirs to see is the same as not there
  const myChat = (me, id, write) => {
    if (!me.seeChat(id)) throw fail(404, 'No such chat.');
    if (write && !me.writeChat(id)) throw fail(403, 'This is someone else’s chat: you can read it, not write in it.');
  };
  const mySession = (me, id) => {
    const s = workspace.view().sessions.find((x) => x.id === id);
    if (!s || !me.seeChat(s.chat, s)) throw fail(404, 'That session is closed.');
    if (!me.writeChat(s.chat, s)) throw fail(403, 'This is someone else’s chat: you can read it, not write in it.');
    return s;
  };
  // what a page is told of an open chat: whether they may write in it, and whether they may share it
  const shown = (me, s) => {
    if (!me.user) return s;
    const project = workspace.view().projects.find((p) => p.id === s.project);
    const write = me.writeChat(s.chat, s);
    return { ...s, ...(write ? {} : { readOnly: true, ask: undefined, resume: undefined }), ...(s.team ? { shared: true } : {}), ...(me.mine(s) && project?.team && !boardOnly(s) ? { canShare: true } : {}) };
  };
  const chatsFor = (me, chats) => chats.filter((c) => !onBoard(c.id) && me.seeChat(c.id)).map((c) => (me.writeChat(c.id) ? c : { ...c, readOnly: true }));

  // signing in: what Caddy lets through without a session, so these check for themselves that Homebot's own page asks
  async function signIn(req, res, action) {
    if (req.method === 'GET' && action === 'state') return send(res, 200, { setUp: await auth.setUp(), mail: auth.mails, step: await auth.owes(req.headers) });
    if (req.method !== 'POST' || !['login', 'setup', 'logout', 'invitation', 'join', 'forgot', 'reset', 'two-step', 'two-step/start', 'two-step/confirm'].includes(action)) throw fail(404, 'Not found.');
    if (!sameOrigin(req.headers.origin, req.headers['x-forwarded-host'] ?? req.headers.host)) throw fail(403, 'That request did not come from Homebot.');
    const cookie = (value, age) => res.setHeader('set-cookie', `${COOKIE_NAME}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`);
    if (action === 'logout') {
      const ended = await auth.signOut(req.headers);
      if (ended) live.cut((it) => it.session === ended.id);
      cookie('', 0); return send(res, 200, {});
    }
    // Caddy replaces any client-sent X-Forwarded-For, so the first entry is the real peer
    const from = { address: String(req.headers['x-forwarded-for'] || 'local').split(',')[0].trim(), agent: req.headers['user-agent'] || '' };
    const b = await body(req, 4096, fail(413, 'That request is too large.')) || {};
    if (action === 'invitation') return send(res, 200, await auth.invitation(b));
    if (action === 'forgot') return send(res, 200, await auth.forgot(b, from));
    if (action === 'reset') { await auth.reset(b); return send(res, 200, {}); } // signs nobody in: the new password does
    if (action === 'two-step/start') return send(res, 200, await auth.startTwoStep(req.headers));
    if (action === 'two-step/confirm') return send(res, 200, await auth.confirmTwoStep(b, req.headers, from));
    const { token, maxAge, step } = await (action === 'setup' ? auth.firstAdmin(b, from) : action === 'join' ? auth.join(b, from) : action === 'two-step' ? auth.verifyCode(b, req.headers, from) : auth.signIn(b, from));
    if (action === 'join') await auth.signOut(req.headers); // whoever else was signed in here
    cookie(token, maxAge);
    send(res, 200, { step: step ?? null });
  }

  // Caddy's forward_auth, for every way in but apps' own addresses (/gate). ?prefect: its screens. ?pages: the reader, which also shows the
  // sign-in page, so it is let through without a name.
  async function whoIs(req, res, pages, prefect) {
    let who = null;
    try { who = await auth.who(req.headers); } catch (e) { if (!pages) throw e; }
    if (!pages) {
      const h = (name) => req.headers[name];
      // Prefect's screens show every app it runs, whosever
      if (who && prefect && !(await access(who)).runsServer) throw fail(403, 'Only an organisation administrator can see Prefect.');
      const { status, error } = terminalAccess({ signedIn: !!who, uri: h('x-forwarded-uri') || '', method: h('x-forwarded-method') || 'GET', origin: h('origin'), host: h('x-forwarded-host') ?? h('host') });
      if (error) throw fail(status, error);
    }
    res.writeHead(200, who ? { [IDENTITY_HEADER]: signIdentity(who, identityKey) } : {});
    res.end();
  }

  // your own account: name, password, and where you are signed in
  async function account(req, res, action, who) {
    if (req.method === 'GET' && !action) return send(res, 200, await auth.account(who));
    if (req.method !== 'POST' || !['name', 'password', 'sessions/end', 'sessions/end-others'].includes(action)) throw fail(404, 'Not found.');
    const b = await body(req, 4096, fail(413, 'That request is too large.'));
    const others = () => live.cut((it) => it.user === who.user && it.session !== who.id);
    if (action === 'name') await auth.setName(who, b);
    if (action === 'password') { await auth.changePassword(who, b, { address: String(req.headers['x-forwarded-for'] || 'local').split(',')[0].trim() }); others(); }
    if (action === 'sessions/end') { await auth.endSession(who, String(b.id)); live.cut((it) => it.session === b.id); }
    if (action === 'sessions/end-others') { await auth.endOtherSessions(who); others(); }
    send(res, 200, {});
  }

  // removing, suspending and restoring people, and what becomes of what they owned. auth.js refuses anyone but an administrator.
  async function person(req, res, action, who) {
    const b = await body(req), id = String(b.id), parts = { live, workspace, tasks, apps, owners: appOwners };
    await appOwners?.adopt();
    if (action === 'restore') { await auth.restore(who, id); workspace.resumeFor?.(id); return send(res, 200, {}); }
    const data = action === 'suspend' ? 'keep' : b.data;
    if (!['keep', 'hand', 'delete'].includes(data) || (action === 'data' && data === 'keep')) throw fail(400, 'Say what happens to what they owned.');
    // everything is checked before anything is done
    const to = data === 'hand' ? String(b.to) : '';
    if (to) await auth.person(who, to === id ? '' : to);
    if (action === 'data') await auth.person(who, id, { removed: true });
    else { await auth.remove(who, id, { suspend: action === 'suspend' }); await stopPerson(id, parts); }
    if (data !== 'keep') await handOver(id, to, parts);
    send(res, 200, {});
  }

  const mayAttach = async (files, mine, who) => (who && appOwners ? appOwners.ownUploads(who, files, mine.owner) : files);

  async function route(req, res) {
    const url = new URL(req.url, 'http://agents'), given = digest(req.headers.authorization || '');
    // the OpenCode plugin's key opens the tool routes and nothing else
    if (!crypto.timingSafeEqual(given, expected) && !(TOOL_ROUTES.test(url.pathname) && crypto.timingSafeEqual(given, tools))) throw fail(401, 'Wrong key.');
    const get = req.method === 'GET', post = req.method === 'POST';
    let asked;
    const me = () => (asked ||= access(who));
    if (gate) { // apps' own addresses: Caddy asks /gate about every request, and sends a sign-in by way of /open-app
      const reply = ({ status, headers, body: text }) => { res.writeHead(status, headers); res.end(text); };
      if (url.pathname === '/gate') return reply(await gate.check(req.headers));
      if (url.pathname === '/open-app' && get) return reply(await gate.open(url.searchParams, req.headers));
    }
    const hook = post && apps && url.pathname.match(/^\/hook\/([^/]+)\/([^/]+)$/); // Caddy's /hooks/*, the one way in without signing in
    if (hook) return send(res, 202, await apps.hooked(hook[1], hook[2], (await bytes(req, HOOK_BODY, 'A webhook call can carry up to 200 kB.')).toString('utf8')));
    if (auth && get && url.pathname === '/auth') return whoIs(req, res, url.searchParams.has('pages'), url.searchParams.has('prefect'));
    if (auth && url.pathname.startsWith('/api/auth/')) return signIn(req, res, url.pathname.slice('/api/auth/'.length));
    // the key says it came by way of Caddy; this says who sent it. Agents' tools come with the key alone.
    let who = null;
    if (auth && !TOOL_ROUTES.test(url.pathname) && !(who = await auth.who(req.headers))) throw fail(403, 'Sign in again.');
    if (auth && url.pathname === '/api/people' && get) {
      const { removed, ...found } = await auth.people(who);
      await appOwners?.adopt();
      return send(res, 200, { ...found, left: removed.map((p) => ({ ...p, owns: owned(p.id, { workspace, tasks, owners: appOwners }) })).filter((p) => p.owns) });
    }
    const act = auth && post && url.pathname.match(/^\/api\/people\/(remove|suspend|restore|data)$/);
    if (act) return person(req, res, act[1], who);
    if (auth && (url.pathname === '/api/account' || url.pathname.startsWith('/api/account/'))) return account(req, res, url.pathname.slice('/api/account/'.length), who);
    if (teams && url.pathname === '/api/teams' && get) return send(res, 200, await teams.list(who));
    const team = teams && post && url.pathname.match(/^\/api\/teams(?:\/(rename|archive|members|members\/remove))?$/);
    if (team) {
      const change = { rename: teams.rename, archive: teams.archive, members: teams.setMember, 'members/remove': teams.removeMember }[team[1]] || teams.create;
      const b = await body(req);
      const done = await change(who, b);
      if (team[1]?.startsWith('members')) live.cut((it) => it.user === b.person); // what they may read changed: their streams are checked anew
      return send(res, 200, done || {});
    }
    if (auth && url.pathname === '/api/people/reset-link' && post) return send(res, 200, await auth.resetLink(who, String((await body(req)).id)));
    if (auth && url.pathname === '/api/people/reset-two-step' && post) { const id = String((await body(req)).id); await auth.resetTwoStep(who, id); live.cut((it) => it.user === id); return send(res, 200, {}); }
    if (auth && url.pathname === '/api/two-step' && get) return send(res, 200, await auth.twoStep(who));
    if (auth && url.pathname === '/api/two-step/require' && post) { await auth.requireTwoStep(who, (await body(req)).on); return send(res, 200, {}); }
    if (auth && ['/api/two-step/off', '/api/two-step/codes'].includes(url.pathname) && post) {
      const from = { address: String(req.headers['x-forwarded-for'] || 'local').split(',')[0].trim() };
      return send(res, 200, await (url.pathname.endsWith('off') ? auth.twoStepOff : auth.recoveryCodes)(who, await body(req), from) || {});
    }
    if (auth && url.pathname === '/api/invitations' && post) return send(res, 200, await auth.invite(who, await body(req)));
    if (auth && url.pathname === '/api/invitations/cancel' && post) { await auth.cancelInvitation(who, String((await body(req)).id)); return send(res, 200, {}); }
    if (url.pathname.startsWith('/api/opencode/') && opencode) {
      const action = url.pathname.slice('/api/opencode/'.length);
      if (get && action === 'status') return send(res, 200, opencode.status());
      if (post && action === 'install') { opencode.install().catch((e) => console.error(e.message)); return send(res, 200, opencode.status()); } // a long download: the page watches the status
      if (post && action === 'restart') { await opencode.restart(); return send(res, 200, opencode.status()); }
      if (get && action === 'providers') return send(res, 200, await providers.list());
      if (get && action === 'providers/known') return send(res, 200, await providers.known());
      if (get && action === 'providers/uses') return send(res, 200, await providers.uses(url.searchParams.get('id') || ''));
      if (post && action.startsWith('providers/')) {
        const b = await body(req), what = action.slice('providers/'.length);
        if (what === 'save') return send(res, 200, await providers.save(b));
        if (what === 'test') return send(res, 200, await providers.test(b));
        if (what === 'models') return send(res, 200, await providers.readModels(b));
        if (what === 'remove') return send(res, 200, await providers.remove(String(b.id || '')));
        if (what === 'default') return send(res, 200, await providers.setDefault(b.model));
        const s = providers.signins; // a pasted code is in b: it goes nowhere but to these
        if (b.directory && !folders().includes(b.directory)) throw fail(404, 'No project or chat uses that folder.');
        if (b.directory) guard(b.directory);
        if (['signin/start', 'signin/status', 'signin/complete', 'signin/cancel'].includes(what)) return send(res, 200, await s[what.slice('signin/'.length)](b));
        if (what === 'accounts/activate') return send(res, 200, await s.activate(String(b.id || '')));
        if (what === 'accounts/remove') return send(res, 200, await s.removeAccount(String(b.id || '')));
      }
    }
    if (url.pathname.startsWith('/api/config/')) return settings(req, res, url, url.pathname.slice('/api/config/'.length), await me());
    if (url.pathname === '/api/chats' && get) { const l = await hub.list(), mine = await me(); return send(res, 200, { ...l, chats: chatsFor(mine, l.chats) }); } // past conversations; a ticket's and a workflow's are on the board
    if (url.pathname === '/api/chats/search' && get) { const mine = await me(), found = await hub.search(url.searchParams.get('q') || '', who); return send(res, 200, { chats: chatsFor(mine, found) }); }
    if (url.pathname === '/api/build' && get) {
      const mine = await me(), p = workspace.view().projects.find((x) => x.id === url.searchParams.get('project') && mine.seeProject(x));
      return send(res, 200, { build: p?.cwd ? latestBuild(p.cwd, p.build) : null });
    }
    if (url.pathname === '/api/workspace' && get) { // the chats of a ticket's run come apart from yours
      const mine = await me(), w = workspace.view();
      const open = w.sessions.filter((s) => mine.seeChat(s.chat, s)).map((s) => shown(mine, s));
      return send(res, 200, { ...w, projects: w.projects.filter(mine.seeProject), schedules: w.schedules.filter(mine.seeSchedule), ready: ready(), sessions: open.filter((s) => !boardOnly(s)), steps: open.filter(boardOnly), tickets: boardFor(mine), notices: notices.list().filter(mine.seeNotice) });
    }
    if (url.pathname === '/api/notices' && get) { // the Android app asks by itself while its page is closed or asleep
      const after = url.searchParams.get('after');
      const board = boardFor(await me()), mine = await me(); // the board first: looking at it is what adds its notices
      const agents = [...board, ...workspace.view().sessions.filter((s) => mine.seeChat(s.chat, s))].map((x) => ({ key: x.id, state: x.state === 'needs' ? 'blocked' : x.state }));
      return send(res, 200, forApp({ after: after === null ? null : Number(after), off: (url.searchParams.get('off') || '').split(',') }, notices.list().filter(mine.seeNotice), agents));
    }
    if (url.pathname === '/api/uploads' && post) {
      const data = await bytes(req);
      const file = saveUpload(uploads, url.searchParams.get('name') || 'file', data);
      if (who) await appOwners?.addUpload(who, file);
      return send(res, 200, { path: file, size: data.length });
    }
    if (url.pathname === '/api/catalog' && get) return send(res, 200, await hub.catalog(url.searchParams.get('provider'), folder(url.searchParams.get('cwd'), await me())));
    if (url.pathname === '/api/usage' && get) return send(res, 200, { windows: await hub.usage(url.searchParams.get('provider')) });
    if (url.pathname === '/api/files' && get) return send(res, 200, { files: await findFiles(folder(url.searchParams.get('cwd'), await me()), (url.searchParams.get('q') || '').slice(0, 200)) });
    if (url.pathname === '/api/changes' && get) return send(res, 200, await changes(folder(url.searchParams.get('cwd'), await me())));
    if (url.pathname === '/api/git' && get) { // asked for whatever folder is on screen: one that is not yours simply shows no git
      const cwd = there(url.searchParams.get('cwd'));
      return send(res, 200, known(cwd, await me()) ? await repo(cwd) : { repo: false });
    }
    if (url.pathname === '/api/memory' && get) { // read-only, and only for folders you work in
      const cwd = path.resolve(url.searchParams.get('cwd') || '/');
      if (!places(await me()).some((x) => path.resolve(x.cwd) === cwd)) throw fail(404, 'No project or chat uses that folder.');
      return send(res, 200, await readMemory(home, cwd));
    }
    if (url.pathname === '/api/memory' && post) { // edit a memory or a rule file, by name from the list above
      const b = await body(req);
      const cwd = path.resolve(String(b.cwd || '/'));
      if (!places(await me(), true).some((x) => path.resolve(x.cwd) === cwd)) throw fail(404, 'No project or chat uses that folder.');
      await writeMemory(home, cwd, { file: b.file ?? null, rule: b.rule == null ? null : String(b.rule), body: b.body, remove: b.remove === true });
      return send(res, 200, await readMemory(home, cwd));
    }
    if (url.pathname === '/api/diff' && get) return send(res, 200, await diffOf(folder(url.searchParams.get('cwd'), await me()), url.searchParams.get('source') || 'uncommitted', url.searchParams.get('sha') || ''));
    if (url.pathname === '/api/git/message' && post) return send(res, 200, { message: await suggestMessage(folder((await body(req)).cwd, await me()), helpers.ask) });
    if (url.pathname === '/api/git/commit' && post) { const b = await body(req); await commitAll(folder(b.cwd, await me(), true), b.message, String(b.state || '')); return send(res, 200, await repo(b.cwd)); }
    if (url.pathname === '/api/git/pr/create' && post) { const b = await body(req); return send(res, 200, { url: await createPullRequest(folder(b.cwd, await me(), true), String(b.branch || '')) }); }
    if (url.pathname === '/api/usage/history' && get) return send(res, 200, await usageHistory(Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 30)), home, opencode));
    if (url.pathname === '/api/git/pr' && get) return send(res, 200, { pr: await pullRequest(folder(url.searchParams.get('cwd'), await me())) });
    if (url.pathname === '/api/git/prs' && get) return send(res, 200, { pulls: await openPulls(folder(url.searchParams.get('cwd'), await me())) });
    if (url.pathname === '/api/git/pr/detail' && get) {
      const cwd = folder(url.searchParams.get('cwd'), await me());
      const found = await prDetail(cwd, url.searchParams.get('pr') || '');
      // a ticket's pull request into main: merging it starts its project's pipeline
      const project = tasks?.projectOfPr(found.url), starts = project && pipelines?.startsOn(project);
      return send(res, 200, { ...found, pipeline: starts && (await repo(cwd)).main === found.base ? starts : '' });
    }
    if (url.pathname === '/api/git/pr/merge' && post) { // on GitHub only: this folder's branch stays as it is
      const b = await body(req);
      const done = await mergePullRequest(folder(b.cwd, await me(), true), { pr: String(b.pr || ''), method: String(b.method || ''), deleteBranch: b.deleteBranch === true, sha: String(b.sha || ''), base: String(b.base || '') });
      tasks?.merged(done.url, done.base);
      return send(res, 200, done);
    }
    if (url.pathname.startsWith('/api/git/') && post && ['switch', 'push', 'pull'].includes(url.pathname.slice(9))) {
      const action = url.pathname.slice(9);
      const b = await body(req);
      const found = await repo(folder(b.cwd, await me(), true));
      const inside = (cwd) => cwd === found.root || cwd?.startsWith(`${found.root}/`);
      // an agent in the middle of editing must not have the files changed under it (a push changes nothing, so it may go)
      if (action !== 'push' && found.repo && workspace.view().sessions.some((s) => (s.state === 'working' || s.state === 'needs') && inside(s.cwd))) throw fail(409, `A chat is working in this folder. ${action === 'switch' ? 'Switch' : 'Pull'} when it has finished.`);
      if (action === 'switch') await switchBranch(b.cwd, String(b.branch || ''));
      else if (action === 'push') await pushBranch(b.cwd, String(b.branch || ''));
      else await pullBranch(b.cwd);
      return send(res, 200, await repo(b.cwd));
    }
    if (url.pathname === '/api/shell' && post) { // `!command` in a chat box
      const b = await body(req);
      if (typeof b.command !== 'string' || !b.command.trim() || b.command.length > 4000) throw fail(400, 'Write a command after the !.');
      return send(res, 200, await shell(b.command, folder(b.cwd, await me(), true)));
    }
    if ((url.pathname === '/api/terminal/run' || url.pathname === '/api/terminal/read') && post) { // the agent's terminal tools
      const b = await body(req);
      return longPoll(res, b.askId, () => hub.terminal(String(b.term), url.pathname.slice(14), { command: typeof b.command === 'string' ? b.command : '', ask: b.ask === true }));
    }
    const ui = url.pathname.match(/^\/api\/ui\/(\w{1,40})$/);
    if (ui && post) { // the agent's UI tools
      const b = await body(req, 3_000_000, fail(400, 'data: images can be up to 2 MB in total per call. Send more calls, or use files from the chat folder.')); // room for 2 MB as base64; the model is told the limit
      return send(res, 200, { text: await hub.ui(String(b.term), ui[1], b.args && typeof b.args === 'object' ? b.args : {}) }); // never waits: an ask_* answer comes as the next message
    }
    if (url.pathname === '/api/apps/tool' && post) { // the agent's app tools
      const b = await body(req);
      return longPoll(res, b.askId, () => hub.appTool(String(b.term), String(b.tool), b.args && typeof b.args === 'object' ? b.args : {}));
    }
    if (url.pathname === '/api/tickets/tool' && post && tasks) { // the agent's ticket tools
      const b = await body(req);
      return longPoll(res, b.askId, () => tasks.tool(hub.chatOf(String(b.term)), String(b.tool), b.args && typeof b.args === 'object' ? b.args : {})); // ticket_create may wait for the person's yes
    }
    if (url.pathname.startsWith('/api/workflows/') && drafts) { // workflows being changed, in the editor and the chat beside it
      const [, , , id, action] = url.pathname.split('/').map(decodeURIComponent);
      // the person's own draft, of a workflow on the board named (their own without one)
      const whose = async (write) => { const mine = await me(), user = workspace.personKey(mine.user); return { user, scope: myBoard(mine, url.searchParams.get('board') ?? user, write) }; };
      if (get && id === 'options') return send(res, 200, await drafts.options((await whose()).scope));
      if (post && id === 'tool') { const b = await body(req); return send(res, 200, { text: await drafts.tool(hub.chatOf(String(b.term)), String(b.tool), b.args && typeof b.args === 'object' ? b.args : {}) }); }
      if (get && action === 'draft') return send(res, 200, drafts.view(id, await whose()));
      if (post && action === 'draft') { const b = await body(req), at = await whose(true); return send(res, 200, b.undo ? drafts.undo(id, at) : b.drop ? drafts.drop(id, at) : drafts.edit(id, b, at)); }
      if (post && action === 'chat') { const b = await body(req); const session = drafts.chat(id, { again: b.again === true }, await whose(true)); if (who) workspace.own(session.id, who.user); return send(res, 200, { session }); }
    }
    if (url.pathname.startsWith('/api/ticket-draft') && ticketDrafts) { // the New ticket form's draft and the chat beside it
      const action = url.pathname.slice('/api/ticket-draft'.length);
      const user = async () => workspace.personKey((await me()).user);
      if (get && !action) return send(res, 200, ticketDrafts.view(await user()));
      if (post && !action) { const b = await body(req); return send(res, 200, b.drop ? ticketDrafts.drop(await user()) : ticketDrafts.edit(b, await user())); }
      if (post && action === '/chat') { const b = await body(req); useProject(await me(), String(b.project || '')); const session = ticketDrafts.chat(String(b.project || ''), { again: b.again === true }, await user()); if (who) workspace.own(session.id, who.user); return send(res, 200, { session }); }
      if (post && action === '/tool') { const b = await body(req); return send(res, 200, { text: await ticketDrafts.tool(hub.chatOf(String(b.term)), String(b.tool), b.args && typeof b.args === 'object' ? b.args : {}) }); }
    }
    if (url.pathname.startsWith('/api/apps') && apps) { // the Apps screen
      const mine = appsFor(apps, await me(), appOwners);
      const parts = url.pathname.split('/').slice(3).map(decodeURIComponent); // [] | [id] | [id, 'run'] ...
      const window = Number(url.searchParams.get('seconds'));
      if (get && !parts.length) return send(res, 200, { apps: await mine.list() });
      if (get && parts[0] === 'overview') return send(res, 200, await mine.overview(window || 86400));
      // Prefect's own screens: the Board's flow and the apps not moved yet
      if (get && parts[0] === 'runs') return send(res, 200, parts[1] ? await mine.old.runDetail(parts[1]) : await mine.old.runs(window || 604800, url.searchParams.get('flow') || ''));
      if (get && parts[0] === 'flows') return send(res, 200, { flows: await mine.old.flows() });
      if (get && parts.length === 3 && parts[1] === 'runs') return send(res, 200, mine.runOf(parts[0], parts[2]));
      if (get && parts.length === 1) return send(res, 200, await mine.get(parts[0]));
      if (get && parts.length === 2 && parts[1] === 'canvas') return send(res, 200, mine.canvas(parts[0], url.searchParams.get('run') || ''));
      if (post && parts.length === 2) {
        const [id, action] = parts, b = await body(req);
        if (action === 'run') return send(res, 200, await mine.run(id, b.parameters, b.flow && String(b.flow)));
        const change = {
          secrets: () => mine.setSecret(id, String(b.name), b.remove ? '' : String(b.value || '') || null),
          settings: () => mine.settings(id, b.settings),
          pause: () => mine.pause(id, b.paused === true),
          mute: () => mine.mute(id, b.muted === true),
          hook: () => mine.hook(id, b.on === true),
          schedule: () => mine.schedule(id, String(b.flow || 'run'), { cron: String(b.cron || ''), timezone: String(b.timezone || 'UTC') }),
          start: () => mine.start(id),
          back: () => mine.back(id, Number(b.version), b.data === 'copy'),
          awake: () => mine.awake(id, b.on === true),
          anyone: () => mine.anyone(id, b.on === true),
          devices: () => mine.devices(id, b.devices ?? null),
          claude: () => mine.claude(id, b.on === true, b.limit),
          ...(mine.share ? { share: () => mine.share(id, b.on === true) } : {}),
          delete: () => mine.remove(id),
        };
        if (Object.hasOwn(change, action)) { await change[action](); return send(res, 200, {}); }
      }
    }
    if (url.pathname.startsWith('/api/pipelines') && pipelines) {
      const [id = '', action = ''] = url.pathname.split('/').slice(3).map(decodeURIComponent);
      const mine = await me();
      // a pipeline's steps and its deploy are for whoever runs the project; a run is its project's
      const mayRun = (project) => { myWork(mine, project, false, 'run'); if (!mine.runsWork(project)) throw fail(403, 'Only whose project it is, or who leads its team, can do that.'); };
      if (get && !id) {
        const project = url.searchParams.get('project') || '';
        if (project) { myWork(mine, project, false, 'project'); return send(res, 200, pipelines.view(project)); }
        const v = pipelines.view();
        return send(res, 200, { pipelines: Object.fromEntries(Object.entries(v.pipelines).filter(([p]) => mine.seeWork(p))), runs: v.runs.filter((r) => mine.seeWork(r.project)) });
      }
      if (post && !id) { const b = await body(req); mayRun(String(b.project || '')); return send(res, 200, { steps: pipelines.savePipeline(String(b.project || ''), b.steps) }); }
      if (post && id === 'start' && !action) { const project = String((await body(req)).project || ''); myWork(mine, project, true, 'project'); return send(res, 200, { run: pipelines.startByHand(project) }); }
      const project = pipelines.projectOf(id);
      myWork(mine, project, post && action !== 'ok', 'run');
      if (get && !action) return send(res, 200, await pipelines.detail(id, { step: url.searchParams.get('step') || '', ok: url.searchParams.has('ok') }));
      if (post && action === 'ok') { mayRun(project); return send(res, 200, { run: await pipelines.ok(id, await body(req)) }); }
      if (post && action === 'stop') return send(res, 200, { run: await pipelines.stop(id) });
      if (post && action === 'again') return send(res, 200, { run: pipelines.again(id) });
    }
    if (url.pathname.startsWith('/api/tasks') && tasks) { // the Tasks screen
      const parts = url.pathname.split('/').slice(3).map(decodeURIComponent); // [] | ['workflows'] | [id, 'stop'] ...
      // each ticket carries the state of its pipeline run
      const runs = pipelines?.byTicket() || {};
      const mine = await me();
      const listed = async () => { const v = await boards(mine, who); return { ...v, tasks: v.tasks.map((t) => ({ ...t, run: runs[t.id] })) }; };
      if (get && !parts.length) return send(res, 200, await listed());
      if (get && parts.length === 1) { myWork(mine, tasks.projectOf(parts[0]), false, 'ticket'); return send(res, 200, { ...tasks.detail(parts[0]), run: runs[parts[0]] }); }
      if (post && !parts.length) { const b = await body(req); useProject(mine, b.project); return send(res, 200, { task: await tasks.add(b, 'you', who?.user) }); }
      if (post && parts[0] === 'workflows') {
        const b = await body(req), scope = myBoard(mine, String(b.scope ?? workspace.personKey(mine.user)), true);
        if (b.remove) { tasks.removeWorkflow(String(b.remove), scope); drafts?.forget(String(b.remove), scope); }
        else drafts?.drop(tasks.saveWorkflow(b.workflow, scope).id, { user: workspace.personKey(mine.user), scope });
        return send(res, 200, await listed());
      }
      if (post && parts[0] === 'board') { const b = await body(req); tasks.saveBoard(b.board, myBoard(mine, String(b.scope ?? workspace.personKey(mine.user)), true)); return send(res, 200, await listed()); }
      if (post && parts.length === 2) {
        const b = await body(req);
        myWork(mine, tasks.projectOf(parts[0]), true, 'ticket');
        // what sets a run going makes it theirs, so that removing them stops it
        if (who && ['move', 'approve', 'answer', 'continue'].includes(parts[1])) tasks.startedBy(parts[0], who.user);
        if (parts[1] === 'edit') {
          const fields = b.fields && typeof b.fields === 'object' ? b.fields : {};
          useProject(mine, fields.project);
          return send(res, 200, { task: tasks.edit(parts[0], fields) });
        }
        if (parts[1] === 'move') return send(res, 200, { task: await tasks.move(parts[0], String(b.column || '')) });
        if (parts[1] === 'approve') return send(res, 200, await tasks.approve(parts[0], String(b.step || '')));
        if (parts[1] === 'answer') return send(res, 200, { task: await tasks.answer(parts[0], String(b.step || ''), b.answers) });
        if (parts[1] === 'continue') return send(res, 200, { task: await tasks.resume(parts[0], b.note ?? '') });
        if (parts[1] === 'stop') { tasks.stop(parts[0]); return send(res, 200, {}); }
        if (parts[1] === 'remove') { tasks.remove(parts[0]); return send(res, 200, {}); }
      }
    }
    if (url.pathname === '/api/schedules' && post) {
      const b = await body(req), mine = await me(), w = workspace.view();
      if (b.remove) {
        if (w.schedules.some((x) => x.id === b.remove && !mine.seeSchedule(x))) throw fail(404, 'That is not scheduled any more.');
        workspace.removeSchedule(String(b.remove));
        return send(res, 200, {});
      }
      if (b.chat) myChat(mine, String(b.chat), true);
      else if (w.projects.some((p) => p.id === b.project && !mine.useProject(p))) throw fail(400, 'Choose a project that has a folder.');
      const schedule = await workspace.addSchedule({ project: String(b.project || ''), provider: String(b.provider || ''), chat: String(b.chat || ''), text: b.text, at: b.at, repeat: b.repeat, mode: b.mode });
      if (who) workspace.ownSchedule(schedule.id, who.user);
      return send(res, 200, { schedule });
    }
    if (url.pathname === '/api/projects' && post) {
      const { projects } = await body(req);
      if (Array.isArray(projects)) for (const p of projects) ownFolder(p?.cwd);
      workspace.saveProjects(mergeProjects(await me(), workspace.view().projects, projects));
      return send(res, 200, {});
    }
    if (url.pathname === '/api/sessions' && post) {
      let b = await body(req);
      if (b.chat && !CHAT_RE.test(b.chat)) throw fail(400, 'Bad request.');
      const mine = await me();
      if (!b.chat) { ownFolder(b.cwd); useProject(mine, b.project); }
      else myChat(mine, b.chat, true);
      if (!b.chat && b.worktree === true) b = { ...b, cwd: await addWorktree(folder(b.cwd, mine, true), String(b.worktreeName || '')) }; // its own branch and folder
      const made = b.chat ? await workspace.reopen(b.chat) : workspace.createSession({ ...b, ticket: '', workflow: '', newTicket: '', setup: null, by: who?.user });
      if (who) workspace.own(made.id, who.user);
      return send(res, 200, { session: made });
    }
    const session = url.pathname.match(/^\/api\/sessions\/(s_\w{1,40})(?:\/(send|close|fork|resume))?$/);
    if (session && post) {
      const [, id, action] = session;
      const b = await body(req), mine = await me();
      mySession(mine, id);
      if (who) workspace.own(id, who.user);
      if (action === 'send') return send(res, 200, await workspace.send(id, { text: message(b.text), mode: mode(b.mode), files: await mayAttach(uploaded(uploads, b.files), mine, who), steer: b.steer === true, decline: b.decline === true, answers: answers(b.answers) }));
      if (action === 'resume') {
        if (!['now', 'cancel'].includes(b.action)) throw fail(400, 'Bad request.');
        await workspace.resume(id, b.action);
        return send(res, 200, {});
      }
      if (action === 'fork') return send(res, 200, { session: await workspace.fork(id, { before: b.before && String(b.before), side: !!b.side, by: who?.user }) });
      if (action === 'close') { workspace.closeSession(id); return send(res, 200, {}); }
      if (b.shared !== undefined) {
        const s = workspace.view().sessions.find((x) => x.id === id);
        if (typeof b.shared !== 'boolean' || boardOnly(s)) throw fail(400, 'Bad request.');
        if (!mine.mine(s)) throw fail(403, 'Only whoever started a chat can share it.');
      }
      if (b.project !== undefined) useProject(mine, b.project);
      const changed = workspace.updateSession(id, b);
      if (b.shared !== undefined) {
        workspace.share(id, b.shared);
        if (!b.shared) live.cut((it) => it.chat === changed.chat && it.user !== who?.user);
      }
      return send(res, 200, { session: changed });
    }
    const m = url.pathname.match(new RegExp(`^/api/chats/(${CHAT})/(events|inside|older|last|stop|answer|unqueue|restart|control)$`));
    if (!m) throw fail(404, 'Not found.');
    const [, id, action] = m;
    myChat(await me(), id, !['events', 'inside', 'older', 'last'].includes(action));
    if (action === 'events' && get) {
      const queued = [];
      let write = (e) => queued.push(e);
      const stop = await hub.subscribe(id, (e) => write(e));
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.flushHeaders();
      write =(e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      queued.forEach(write);
      // a stream does not outlive its sign-in: closed at once when that is ended here, and otherwise within a ping
      const ping = () => res.write(': ping\n\n');
      const timer = !who && setInterval(ping, streamCheck);
      const release = who ? live.hold(who, () => res.end(), ping, id) : () => clearInterval(timer);
      res.on('close', () => { release(); stop(); });
      return;
    }
    if (action === 'last' && get) return send(res, 200, { text: await hub.last(id) });
    if (action === 'older' && get) return send(res, 200, await hub.older(id, url.searchParams.get('before') || ''));
    if (action === 'inside' && get) return send(res, 200, { items: await hub.inside(id, url.searchParams.get('parent') || '') });
    if (!post) throw fail(404, 'Not found.');
    const b = await body(req);
    if (action === 'stop') return send(res, 200, hub.stop(id));
    if (action === 'unqueue') hub.unqueue(id, String(b.queueId));
    if (action === 'restart') await hub.restart(id);
    if (action === 'control') {
      if (!ACTIONS.includes(b.action)) throw fail(400, 'That is not supported.');
      return send(res, 200, { result: await hub.control(id, b.action, b.args) ?? null });
    }
    if (action === 'answer') {
      if (!['allow', 'always', 'deny'].includes(b.decision)) throw fail(400, 'Bad answer.');
      const answers = Object.fromEntries(Object.entries(b.answers || {}).filter(([, v]) => Array.isArray(v) && v.every((x) => typeof x === 'string')));
      hub.answer(id, String(b.askId), { decision: b.decision, answers });
    }
    send(res, 200, {});
  }

  const server = http.createServer((req, res) => route(req, res).catch((e) => {
    if (!e.status) console.error(e);
    if (res.headersSent) return res.end();
    send(res, e.status || 500, { error: e.status ? e.message : `Something went wrong: ${e.message}` });
  }));
  const terminal = terminalProxy({ at: terminals, auth, live, trusted: (given) => crypto.timingSafeEqual(digest(`Bearer ${given || ''}`), expected) });
  server.on('upgrade', (req, socket, head) => terminal(req, socket, head).catch((e) => { console.error(e); socket.destroy(); }));
  return server;
}

// the workspace and notices as the tables hold them; without a database, the JSON file as before
async function stored(db, url, file) {
  if (!url) return { tables: null, initial: null, board: {}, notices: [], owners: [] };
  // nothing may be read from the old file once the tables are in use, so wait for the database
  for (;;) {
    try { await db.ready(); break; } catch (e) { console.error(`database: ${e.message}`); await new Promise((r) => setTimeout(r, 3000)); }
  }
  const tables = createTables(db, path.dirname(file));
  const initial = await tables.load('workspace.json');
  const board = {}; // after the workspace: what is on the board is filed as its project is
  for (const name of ['tasks.json', 'pipelines.json', 'workflow-drafts.json', 'ticket-drafts.json']) board[name] = await tables.load(name);
  return { tables, initial, board, first: await tables.owner(), notices: await tables.notices(), owners: await createStore(db).owners() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const fake = process.env.AGENTS_FAKE === '1';
  const uploads = process.env.AGENTS_UPLOADS || UPLOADS;
  const { DATABASE_URL } = process.env;
  delete process.env.DATABASE_URL; // it names the database's owner: no agent, terminal or command inherits it
  const db = createDb(DATABASE_URL);
  // the reader's two, also from .env; kept out of the environment, which agents and terminals inherit
  const identityKey = setting('AUTH_SECRET'), passphrase = setting('DOCS_PASSWORD');
  delete process.env.AUTH_SECRET;
  delete process.env.DOCS_PASSWORD;
  if (!identityKey) throw new Error('AUTH_SECRET is required: the one in .env');
  const mail = createMail({ url: setting('SMTP_URL'), from: setting('SMTP_FROM') });
  delete process.env.SMTP_URL; // it carries the mail account's password
  const auth = createAuth(db, { passphrase, mail, site: siteAddress(setting('HOMEBOT_URL') || setting('HOMEBOT_SITES')) });
  const stateFile = process.env.AGENTS_STATE || path.join(os.homedir(), '.config/homebot/workspace.json');
  const kept = await stored(db, DATABASE_URL, stateFile);
  const store = DATABASE_URL ? createStore(db) : null;
  const port = Number(process.env.AGENTS_PORT) || 7690;
  // how an agent's terminal tools reach this service
  const notices = createNotices({ initial: kept.notices, keep: kept.tables?.keepNotices });
  const phone = ownersOnly(notify, { workspace: { chatOwner: (chat) => workspace.chatOwner(chat), view: () => workspace.view() }, owner: async () => kept.tables?.owner(), appOwner: (id) => owners?.of(id) });
  // an app is on the platform, or an old one until ticket 15 has moved it over. The stage sets HOMEBOT_WEBAPPS, so it never reads the live apps.
  const real = createAppBox({ notices });
  const apps = fake ? fakeApps({ demo: true, notices }) : createAppApi({ box: real, old: createApps({ notices }) });
  // whose each app and upload is: in the database, so there is nobody to keep them from without one
  // (the stage's gate test makes real containers beside the stand-ins: they need an owner too)
  const owners = DATABASE_URL ? createAppOwners(db, fake ? () => [...apps.ids(), ...real.list().map((m) => m.id)] : apps.ids) : null;
  await owners?.adopt();
  // taken out of the environment, which every agent, terminal and command started from here inherits
  const { AGENTS_KEY } = process.env;
  delete process.env.AGENTS_KEY;
  const bridge = fake ? null : mcpBridge(`http://127.0.0.1:${port}`, AGENTS_KEY || '');
  const state = path.dirname(process.env.AGENTS_STATE || path.join(os.homedir(), '.config/homebot/workspace.json'));
  // where a module of the board keeps its state: the tables once there are accounts, else its file
  const held = (name) => ({ file: path.join(state, name), initial: kept.board[name], keep: kept.tables?.keeper(name) });
  // nothing is downloaded or started until it is asked for
  const opencode = fake ? null : createOpencode({ bridge: writeBridge(path.join(state, 'opencode-bridge'), { url: bridge.url, key: AGENTS_KEY || '' }) });
  const hub = createHub(fake ? { claude: fakeProvider('claude'), codex: fakeProvider('codex'), opencode: fakeProvider('opencode') } : { claude: { ...claudeProvider(), history: readHistory }, codex: codexProvider(), opencode: opencodeProvider(opencode) }, { uploads, store, bridge, apps, notify: fake ? null : phone });
  if (store) { // new and changed chats are copied shortly after they go quiet
    setTimeout(() => hub.sync(), 10_000).unref();
    setInterval(() => hub.sync(), 120_000).unref();
  }
  const workspace = createWorkspace({ hub, notices, tables: kept.tables, initial: kept.initial, owners: kept.owners, record: store?.own, first: kept.first, appOwner: (id) => owners?.of(id),
    file: stateFile,
    seed: process.env.AGENTS_SEED ?? path.join(os.homedir(), '.config/tmuxlab/projects.json') });
  // stand-ins never touch your real settings
  const pretend = fake ? path.join(path.dirname(process.env.AGENTS_STATE || os.tmpdir()), 'home') : '';
  const working = () => hub.active().map(({ chat, title }) => tasks.nameOf(chat) || workspace.view().sessions.find((s) => s.chat === chat)?.name || title);
  const pipelines = createPipelines({ projects: () => workspace.view().projects, busy: working, apps: apps.old, notices, notify: fake ? null : phone, ...(fake ? { homebot: 'stand-in', key: 'stand-in' } : {}), ...held('pipelines.json') });
  setInterval(() => pipelines.sweep(), 60_000).unref();
  setInterval(() => pipelines.quiet().catch((e) => console.error(e.message)), 5000).unref();
  const tasks = createTasks({ workspace, hub, apps: apps.old, addWorktree, pullRequest, merged: pipelines.merged, checkBranch, notices, notify: fake ? null : phone, ...(fake ? { homebot: 'stand-in', key: 'stand-in' } : {}), ...held('tasks.json'), reach: DATABASE_URL ? mayWork(db, workspace) : null });
  setInterval(() => tasks.sweep(), 60_000).unref(); // each ticket's pull request is asked about every few minutes at most
  // stand-ins have Claude, whatever this machine has
  const helpers = fake ? undefined : createHelpers({ opencode });
  const drafts = createDrafts({ workspace, hub, tasks, helpers, ...held('workflow-drafts.json') });
  const ticketDrafts = createTicketDrafts({ workspace, hub, tasks, helpers, ...held('ticket-drafts.json') });
  if (fake) { board.tool = tasks.tool; board.workflow = drafts.tool; board.ticket = ticketDrafts.tool; board.apps = apps; board.appTool = (key, tool, args) => hub.appTool(hub.terminalId(key), tool, args); apps.old.runTask = async ({ task }) => { fakeFlow(task.startsWith('p_') ? pipelines : tasks, task).catch(() => {}); return { run: 'stand-in' }; }; } // catch: forgotten while it ran
  const appFailed = (app, text) => {
    notices.add({ kind: 'failed', title: `App failed: ${app}`, text, url: `/?app=${encodeURIComponent(app)}`, app });
    if (!fake) phone({ kind: 'failed', title: app, text, app }).catch(() => {}); // ntfy out of reach must not stop the service
  };
  apps.old.watch(({ app, run }) => appFailed(app, run.message), fake ? 1000 : undefined);
  const box = fake ? apps.box : real;
  box.watch({ onFailed: ({ app, message }) => appFailed(app, message), onStopped: ({ app, why }) => appFailed(app, why) }, fake ? 1000 : undefined);
  // the gate: who may open which app. The stage's also knows the real containers that its gate test makes.
  const own = (id) => (box.find({ id }) ? box : real);
  const doors = fake ? { find: (q) => box.find(q) || real.find(q), address: (id) => own(id).address(id), wake: (id) => own(id).wake(id) } : box;
  const gate = createGate({ box: doors, key: AGENTS_KEY, auth, may: owners?.mayOpen });
  createServer({ hub, workspace, auth, db, teams: createTeams(db), identityKey, terminals: setting('TMUXLAB_UPSTREAM') || '127.0.0.1:7681', opencode, apps, appOwners: owners, gate, helpers, ready: fake ? () => ['claude', 'codex', 'opencode'] : helpers.ready, tasks, pipelines, drafts, ticketDrafts, notices, uploads, key: AGENTS_KEY, config: fake ? createConfig({ home: pretend, run: fakeRun(pretend) }) : createConfig(), opencodeConfig: createOpencodeConfig(fake ? { home: pretend, env: {} } : {}) }).listen(port, '127.0.0.1', () => console.log(`homebot-agents on 127.0.0.1:${port}${fake ? ' (stand-in agents)' : ''}`));
  const stopAsk = fake ? () => {} : listenAsk({ tasks, pipelines, apps: { notify: apps.notify, useClaude: (id) => box.useClaude(id), record: (id, report) => box.record(id, report) }, run: (prompt, model, system) => helpers.ask(prompt, { model, system, timeout: 240_000 }) });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopAsk(); hub.close(); opencode?.close();
    // what was last said is written before the service goes, if the database still answers
    Promise.race([kept.tables?.saved(), new Promise((ok) => setTimeout(ok, 5000))]).finally(() => process.exit(0)); });
}
