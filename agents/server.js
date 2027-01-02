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
import { createDefaults } from './defaults.js';
import { claudeProvider } from './claude.js';
import { codexProvider } from './codex.js';
import { createOpencode } from './opencode-server.js';
import { createOpencodeConfig } from './opencode-config.js';
import { createSettings } from './opencode-settings.js';
import { guard, trust } from './opencode-trust.js';
import { writeBridge, mcpBridge } from './homebot-tools.js';
import { opencodeProvider } from './opencode.js';
import { createProviders } from './opencode-providers.js';
import { board, fakeFlow, fakeProvider, fakeRun } from './fake.js';
import { createWorkspace } from './workspace.js';
import { createStore } from './store.js';
import { createDb } from './db.js';
import { costOf, createQueue, createRate } from './queue.js';
import { hide, hideKnown } from './hide.js';
import { createSecrets, keyFile } from './secrets.js';
import { createAppSecrets } from './app-secrets.js';
import { secretPlaces, secretsView } from './secret-places.js';
import { readHistory } from './history-worker.js';
import { CHAT, CHAT_RE, denied, fail, isFolder, MODES } from './check.js';
import { saveUpload, uploaded } from './folder.js';
import { library as browse, LIBRARY, reply as libraryReply } from './library.js';
import { UPLOADS as UPLOAD_DIR } from './runner.js';
import { readMemory, writeMemory } from './memory.js';
import { createPlaces, envOf, host, idOf } from './places.js';
import { HOST_KEPT, hostWorkspace } from './host-workspace.js';
import { createAccounts, createSpaceAgents } from './space-agents.js';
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
import { heldBy, ticketsOf } from './worktrees.js';
import { createNotices } from './notices.js';
import { count, exportMetrics, gauge, observe, serveMetrics } from './metrics.js';
import { auditWhole, createMonitor, diskRoom, errorRate, lastBackup, problem, responds, signInFailures } from './health.js';
import { checkAudit } from './audit-check.js';
import { managerClient } from './manager-client.js';
import { actingAs, createAccess, EVERYTHING, mayWork, mergeProjects, ownersOnly } from './access.js';
import { createTables } from './tables.js';
import { createAppBox } from './app-box.js';
import { createGate } from './gate.js';
import { createAuth } from './auth.js';
import { appsFor, createAppOwners } from './app-owners.js';
import { createTeams } from './teams.js';
import { createSpaceRules } from './space-rules.js';
import { allowed, may, OPEN, PERMISSIONS, reason, roleFor, SERVER_WIDE } from './permissions.js';
import { createAudit, ROUTES, targetOf } from './audit.js';
import { createAuditLog, filtersOf } from './audit-log.js';
import { accessLost, createLive, handOver, owned, stopPerson, stopTeams, appKeysLost } from './removal.js';
import { terminalProxy } from './terminal-proxy.js';
import { createMail, siteAddress, storedMail } from './mail.js';
import { COOKIE_NAME, IDENTITY_HEADER, signIdentity } from '../lib/auth.js';
import { begin, requestId, startTracing, structure, traceparent, uuidOf, within as traced } from '../lib/trace.js';
import { sameOrigin, terminalAccess } from '../lib/guard.js';
import { forApp } from '../lib/notify.js';
import { createBilling, createSpend } from './spend.js';
import { createBudgets } from './budgets.js';
import { usageHistory } from './usage-history.js';
import { cell, createUsageReport } from './usage-report.js';
import { checkDays, createDeletions, RETENTION } from './data-delete.js';
import { createExports } from './data-export.js';
import { keyRing } from './secrets.js';

const digest = (s) => crypto.createHash('sha256').update(s).digest();

async function body(req, limit = 1_000_000, tooLong = fail(413, 'That message is too long.')) {
  if (req.text === undefined) { // kept: the audit log reads it before the handler does
    let text = '';
    for await (const chunk of req) { text += chunk; if (text.length > limit) throw tooLong; }
    req.text = text;
  }
  if (req.text.length > limit) throw tooLong;
  try { return JSON.parse(req.text || '{}'); } catch { throw fail(400, 'Bad request.'); }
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
export const SPACE_HOME = '/home/homebot', SPACE_UPLOADS = `${SPACE_HOME}/${UPLOAD_DIR}`;
const ACTIONS = ['context', 'mcp', 'mcpReconnect', 'mcpToggle', 'compact', 'rewind', 'stopTask', 'reload'];
const mode = (value) => { if (value !== undefined && !MODES.includes(value)) throw fail(400, 'Unknown permission setting.'); return value; };

const OTHERS_CHAT = 'Another person’s chat';

export function createServer({ hub, workspace, key, auth = null, db = null, teams = null, identityKey = '', uploads = UPLOADS, config = createConfig(), apps = null, appOwners = null, gate = null, tasks = null, pipelines = null, drafts = null, ticketDrafts = null, notices = createNotices(), opencode = null, opencodeConfig = createOpencodeConfig(), opencodeSettings = createSettings({ config: opencodeConfig, oc: opencode }), ready = () => [], helpers = createHelpers({ opencode }), home = os.homedir(), poll = 60_000, streamCheck = 5000, terminals = '127.0.0.1:7681', keyFile = '', masterKey = '', library = libraryRoot(), spaces: given = null, spaced = null, isolated = process.env.HOMEBOT_WORKSPACES === 'on', hostKept = false, monitor = null, queue = createQueue(), webapps = process.env.HOMEBOT_WEBAPPS || path.join(home, '.config', 'homebot', 'webapps'), dataDir = keyFile ? path.dirname(keyFile) : '', backupDir = '' }) {
  if (!key || key.length < 16) throw new Error('AGENTS_KEY must be at least 16 characters.');
  const expected = digest(`Bearer ${key}`);
  const live = createLive(auth, streamCheck);
  const record = createAudit(auth && db?.query ? db : null);
  const addressOf = (req) => String(req.headers['x-forwarded-for'] || 'local').split(',')[0].trim();
  const projectTeam = (id) => id && workspace.projects().find((p) => p.id === id)?.team;
  // with accounts, the database says who may see what: without it nothing owned is served
  const access = !auth ? async () => EVERYTHING : db ? createAccess({ db, workspace, stored: workspace.stored, saved: workspace.filed, appOwners }) : async () => { throw fail(503, 'Who may see this cannot be checked without the database.'); };
  const secrets = auth && db ? createSecrets({ db, access, record, file: keyFile, env: masterKey }) : null;
  if (keyFile || masterKey) auth?.keepIn?.(secrets?.own); // without a master key to make or use, two-step keys stay in their column
  // where commands, files and git are: each one's workspace, or this server (the host workspace, host-workspace.js)
  const spaceRules = auth && db ? createSpaceRules(db) : null;
  const spaces = given || createPlaces({ isolated: !!auth && isolated, secret: identityKey, envFor: envOf({ secrets, db }), choiceFor: spaceRules?.choiceFor });
  // where a ticket's and a pipeline's git, tests and commands run, and the secrets its pipeline is given
  if (spaces.isolated) {
    const workFor = async (project, user) => {
      user ||= workspace.firstUser();
      const org = user && (await db.query('select homebot_org_of($1) as id', [user]))[0]?.id;
      if (!org) throw fail(403, 'Whoever this is for may no longer use Homebot.');
      const team = projectTeam(project), who = { org, user };
      const at = spaces.of(who, team ? { project, team } : null);
      // the project's own, by their names; a model key never enters a workspace
      const own = async () => {
        const names = secrets ? await secrets.usable(who, { kind: 'project', owner: project }) : [];
        const given = names.filter((n) => /^[A-Za-z_]\w*$/.test(n) && !/^(ANTHROPIC|OPENAI)_API_KEY$/.test(n));
        return Object.fromEntries(await Promise.all(given.map(async (name) => [name, await secrets.read(who, { kind: 'project', owner: project, name }, { actor: 'run' })])));
      };
      return { ...at, secrets: own };
    };
    tasks?.runIn?.(workFor);
    pipelines?.runIn?.(workFor);
  }
  const providers = opencode &&createProviders({ oc: opencode, config: opencodeConfig, tasks });
  // asked at every request, so a changed role counts from the next one
  const roleOf = (who) => { if (!db) throw fail(503, 'What you may do cannot be checked without the database.'); return roleFor(db, who); };
  const refused = (permission, why = reason(permission)) => Object.assign(fail(403, why), { permission });
  // the role says what kind of thing; what is the server's own is also only the first organisation's
  const holds = async (who, permission, role) => may(role || await roleOf(who), permission) && (!SERVER_WIDE.includes(permission) || await inHome(who));
  // the organisation this server belongs to. Asked for on its own: all that someone may see is far more to read
  const inHome = async (who) => (!auth ? true : db ? (await db.query('select org_id from homebot_first_owner()'))[0]?.org_id === who.org : (await access(who)).home);
  // what goes to an agent never carries a value from the secret store
  const send = (res, status, data) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(data, res.toAgent ? (k, v) => (typeof v === 'string' ? hideKnown(v) : v) : undefined)); };

  // a tool call that waits for the person answers "still waiting" after `poll`, and the tool server asks again with the same askId,
  // so no fetch or MCP client in between ever sees a request with no answer for minutes
  const waits = new Map();
  async function longPoll(res, askId, term, start) {
    let w = askId && waits.get(askId);
    if (askId && w?.term !== term) throw fail(404, 'That question is no longer waiting (the agent service restarted). Ask again.');
    if (!w) {
      askId = crypto.randomUUID(); // never reused, not even after a restart, so no poll can pick up another chat's answer
      w = { term, result: start().then((text) => ({ text }), (error) => ({ error })) };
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
    const w = { projects: workspace.projects(), sessions: workspace.sessions() };
    return [...w.projects.filter(write ? me.useProject : me.seeProject), ...w.sessions.filter((s) => (write ? me.writeChat : me.seeChat)(s.chat, s)),
      ...(tasks?.all() || []).filter((t) => (write ? me.useWork : me.seeWork)(t.project))].filter((x) => x.cwd);
  };
  const known = (cwd, me, write) => {
    if (!spaces.isolated && !apart(cwd)) return false;
    const at = real(cwd);
    // in workspaces the library's top folder is the person's own home there
    return at === (spaces.isolated ? SPACE_HOME : real(library)) || places(me, write).some((x) => within(at, real(x.cwd)));
  };
  // a folder in a workspace is the runner's to look for
  const there = (cwd) => { if (spaces.isolated ? typeof cwd !== 'string' || !path.isAbsolute(cwd) : !isFolder(cwd)) throw fail(400, 'That folder does not exist.'); return cwd; };
  const folder = (cwd, me, write) => { if (!known(there(cwd), me, write)) throw fail(404, 'No project or chat uses that folder.'); return cwd; };
  // Whose workspace a folder is in comes from whose chat or project it is, never from the request: a team project's
  // board and pipelines have the project's own, everything else is the person's.
  const placeFor = (who, me, cwd, write = false) => {
    if (!spaces.isolated) return host;
    const w = { projects: workspace.projects(), sessions: workspace.sessions() }, at = path.resolve(cwd), holds = (x) => !!x.cwd && within(at, path.resolve(x.cwd));
    // a project's own folder is each person's copy; only what the board made apart from it is the project's
    const shared = new Set(w.projects.map((p) => p.cwd && path.resolve(p.cwd)));
    const own = w.sessions.some((s) => !boardOnly(s) && me.mine(s) && holds(s));
    const work = !own && [...w.sessions.filter(boardOnly), ...(tasks?.all() || [])].find((x) => me.seeWork(x.project) && holds(x) && !shared.has(path.resolve(x.cwd)));
    const team = work && projectTeam(work.project);
    // whatever let the folder through, changing things in a team project's workspace takes the right to work there
    if (team && write && !me.useWork(work.project)) throw fail(403, 'You may see this project, not change it.');
    return spaces.of(who, team ? { project: work.project, team } : null);
  };
  const ownFolder = (cwd) => { if (typeof cwd === 'string' && cwd && !apart(cwd)) throw fail(400, 'That folder belongs to an app.'); };

  // the folders you work in, for what is set up per project
  const folders = (me) => { const w = { projects: workspace.projects(), sessions: workspace.sessions() }; return [...new Set([...w.projects.filter(me.useProject), ...w.sessions.filter((s) => me.writeChat(s.chat, s))].map((x) => x.cwd).filter((c) => c && (spaces.isolated || (isFolder(c) && apart(c)))))]; };
  const acting = db && actingAs(db, access);
  // for a pipeline that runs on this server (HOMEBOT_SERVER_PIPELINE): an administrator of the organisation the server
  // belongs to, in a project that is private to one
  const mayUseServer = async (me, id) => {
    const p = workspace.projects().find((x) => x.id === id);
    if (!p || p.team || !me.admin || !me.home) return false;
    const owner = auth ? await acting(p.by || '') : me;
    return !!owner?.admin && owner.home;
  };
  // Auto mode and the project are checked where work starts, whatever started it: a message, a schedule, a board step
  const permit = async ({ by, project, mode, into }) => {
    if (!acting) throw fail(503, 'Who may do this cannot be checked without the database.');
    const me = await acting(by);
    const p = project && workspace.projects().find((x) => x.id === project);
    if (!me?.can('chat') || (mode === 'auto' && !me.can('auto')) || (p && !me.useProject(p)) || (into && !me.writeChat(into))) throw fail(403, 'Whoever this is for may no longer start this.');
    return me;
  };
  if (auth) {
    // a schedule's check command: asked again whether its person may run commands, and run in their workspace
    workspace.checker?.(async (sc, ms) => {
      const user = sc.by || workspace.firstUser(), me = acting && await acting(user);
      if (!me?.can('terminal')) throw fail(403, 'Whoever set this may no longer run commands, so its check was not run.');
      const org = spaces.isolated && (await db.query('select homebot_org_of($1) as id', [user]))[0]?.id;
      await record({ action: 'command.run', actor: 'run', user, ref: sc.id, team: projectTeam(sc.project), target: targetOf({ project: sc.project }) });
      return placeFor(org ? { org, user } : null, me, sc.cwd, true).runCheck(sc.cwd, sc.check, ms);
    });
    // work starting by itself: a refusal is recorded, and so is each start in Auto mode
    workspace.placing?.(async (user) => { const me = acting && await acting(user); return (p) => !!me?.ownProject(p); });
    workspace.guard?.(async (s) => {
      const entry = { action: 'auto.run', actor: s.ticket || s.workflow ? 'run' : 'agent', user: s.by, ref: s.chat || s.ticket || s.id, team: projectTeam(s.project), target: targetOf({ project: s.project }) };
      try { await permit(s); } catch (e) {
        if (e.status === 403) await record({ ...entry, action: 'work.start', result: 'refused' });
        throw e;
      }
      if (s.mode === 'auto') await record(entry);
    });
    pipelines?.guard?.(async (user, project) => { const me = await acting(user); return !!me?.can('deploy') && me.runsWork(project) && (!pipelines.onServer(project) || await mayUseServer(me, project)); },
      (run) => record({ action: 'deploy', actor: 'run', user: run.okBy, ref: run.id, team: projectTeam(run.project), target: targetOf({ project: run.project }) }));
  }
  // what each turn and question cost, by whom it was for (spend.js)
  const spend = auth && db ? createSpend({ db }) : null;
  const billing = spend && createBilling({ spend, hub, workspace, tasks, projectTeam });
  if (billing) { hub.onUsage?.(billing.turn); helpers.onUsage?.(billing.question); }
  const usageReport = spend && createUsageReport({ db, spend, workspace, tasks });
  // how much may be used (budgets.js): asked before every turn and question
  const budgets = spend && createBudgets({ db, spend, notices, projects: () => workspace.projects(), halt: (key, why) => hub.halt(key, why),
    running: () => (hub.providers || []).flatMap((p) => hub.replying(p)).map((c) => ({ key: c.key, who: billing.billOf(c) })) });
  if (budgets) {
    spend.onRecorded(budgets.recorded);
    hub.budget?.((chat, reserve) => (reserve ? budgets.start(billing.billOf(chat)) : budgets.check(billing.billOf(chat))));
    helpers.onBudget?.((owner) => budgets.start({ by: owner?.by, team: owner?.team, project: owner?.project }));
    workspace.budget?.((schedule) => budgets.check(schedule));
  }

  // what cannot all run at once waits in one queue (queue.js)
  workspace.queueWith?.(queue);
  tasks?.queueWith?.(queue);
  pipelines?.queueWith?.(queue);
  queue.count(() => (hub.providers || []).flatMap((p) => hub.replying?.(p) || []).filter((c) => hub.state(c.key).state === 'working').map((c) => {
    const s = workspace.sessionOf(c.key);
    return { id: s ? `chat:${s.id}` : c.key, kind: 'agents', person: s?.by || workspace.chatOwner(c.key).by || workspace.firstUser(), team: projectTeam(s?.project) || '' };
  }));
  queue.count(() => pipelines?.running?.() || []);
  hub.onEnd?.(() => setImmediate(queue.pump));
  const rate = createRate();

  // an agent's tool does what the chat's person may do, and no more
  const toolMay = async (chat, permission) => {
    if (!auth) return;
    const s = workspace.sessionOf(chat.key), { by } = workspace.chatOwner(chat.key);
    if (!s && !by) throw fail(403, 'Whose chat this is is not known.');
    const me = await permit({ by, project: s?.project, mode: chat.mode });
    if (!me.can(permission)) throw refused(permission);
  };
  // an agent's app tools act as whoever its chat is, and what they make is their team's in a team's project
  if (auth && apps) hub.guardApps(async (key) => {
    const chat = key && workspace.chatOwner(key);
    if (!chat) throw fail(409, 'Apps are not available to this chat yet.');
    await appOwners?.adopt();
    const user = chat.by || (await db.query('select user_id from homebot_first_owner()'))[0]?.user_id;
    const org = (await db.query('select homebot_org_of($1) as id', [user]))[0].id;
    if (!org) throw fail(403, 'Whoever this chat is may no longer use Homebot.');
    const who = { org, user };
    return appsFor(apps, await access(who), appOwners, { who, team: workspace.projects().find((p) => p.id === workspace.sessionOf(key)?.project)?.team });
  });

  // whose an agent's tool call is, for the audit log
  const chatBy = (key) => { const { by, team } = workspace.chatOwner?.(key) || {}; return { user: by, team }; };

  // whose a chat that runs in a workspace is: kept with it, so it is known after it is closed
  const orgOf = async (user) => (await db.query('select homebot_org_of($1) as id', [user]))[0]?.id;
  if (spaced) spaced.connect({
    spaces, orgOf, projectTeam, denied, spent: (use, counts) => billing?.request(use, counts), full: (use, session) => budgets?.over(billing.proxied(use, session)), question: (...a) => billing?.question(...a), accounts: createAccounts({ db, secrets }), defaults: createDefaults(db, secrets).of,
    placeOf: (key) => workspace.chatOwner(key), listed: (agent) => hub.kept(agent),
    self: () => `http://127.0.0.1:${server.address().port}`,
    // a chat's key opens the tools only from the workspace that chat is in
    async mine(pass, id) {
      const chat = pass && hub.keyed(pass);
      const owner = chat && (chat.owner || workspace.chatOwner(chat.key));
      if (!owner?.by) return false;
      const org = await orgOf(owner.by), team = owner.work && projectTeam(owner.work);
      return !!org && spaces.of({ org, user: owner.by }, team ? { project: owner.work, team } : null).id === id;
    },
  });

  // a project the person may not start a chat or a ticket in is, to them, not there
  const useProject = (mine, id) => { if (id && workspace.projects().some((p) => p.id === id && !mine.useProject(p))) throw fail(400, 'No such project.'); };
  const onBoard = (chat) => !!(tasks?.owns(chat) || drafts?.owns(chat) || ticketDrafts?.owns(chat));
  const boardOnly = (s) => !!(s.ticket || s.workflow || s.newTicket);
  // the board's tickets, and what waits for your OK to deploy: its ticket needs you, or the run itself when it was started by hand
  const boardNews = () => {
    const list = tasks?.news() || [];
    const projects = new Map((tasks?.all() || []).map((t) => [t.id, t.project]));
    for (const { project, ...w } of pipelines?.waiting() || []) {
      projects.set(w.id, projects.get(w.id) ?? project);
      const t = list.find((x) => x.id === w.id);
      if (t) Object.assign(t, { state: 'needs', line: w.line }); else list.push(w);
    }
    return { list, projects };
  };
  // whose working chats may be named to this person: those a list would show them by name
  const names = (me) => (chat) => !!chat && me.seeChat(chat) && (me.writeChat(chat) || !me.byRank(chat));
  const boardFor = (me) => { const { list, projects } = boardNews(); return list.filter((t) => me.seeWork(projects.get(t.id))); };

  // a ticket or a run as this person may act on it: not theirs to see is the same as not there
  const myWork = (me, project, write, what) => {
    if (!me.seeWork(project)) throw fail(404, `No such ${what}.`);
    if (write && !me.useWork(project)) throw fail(403, `You may see this ${what}, not change it.`);
  };
  // a board's workflows, columns and types
  const myBoard = (me, scope, write) => {
    const listed = scope === '' || scope === me.user || workspace.projects().some((p) => workspace.boardOf(p.id) === scope);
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
    const scopes = Object.fromEntries(workspace.projects().filter(me.seeProject).map((p) => [p.id, workspace.boardOf(p.id)]));
    return { ...view, ...tasks.boardView(own), own, boards: all, scopes, tasks: view.tasks.filter((t) => me.seeWork(t.project)) };
  }

  // reading a chat that is another's by rank alone: each time, and before anything of it is given
  const seen = async (mine, who, key, req, via) => {
    if (!who || !mine.byRank(key)) return;
    const { by, team, lead } = workspace.chatOwner(key);
    await record({ action: 'chat.read', target: targetOf({ chat: key, whose: by || workspace.firstUser(), via }), user: who.user, org: who.org, team: team || lead, session: who.id, address: addressOf(req) });
  };
  const opens = (me, id) => me.seeChat(id) || me.readsOthers(id);
  // an open chat or a chat by its key, as this person may act on it: not theirs to see is the same as not there
  const myChat = (me, id, write) => {
    if (!opens(me, id)) throw fail(404, 'No such chat.');
    if (write && !me.writeChat(id)) throw fail(403, 'This is someone else’s chat: you can read it, not write in it.');
  };
  const mySession = (me, id) => {
    const s = workspace.sessions().find((x) => x.id === id);
    if (!s || !me.seeChat(s.chat, s)) throw fail(404, 'That session is closed.');
    if (!me.writeChat(s.chat, s)) throw fail(403, 'This is someone else’s chat: you can read it, not write in it.');
    return s;
  };
  // what a page is told of an open chat: whether they may write in it, and whether they may share it
  const shown = (me, s) => {
    if (!me.user) return s;
    const project = workspace.projects().find((p) => p.id === s.project);
    const write = me.writeChat(s.chat, s);
    const unnamed = !write && !!s.chat && me.byRank(s.chat, s);
    return { ...s, ...(unnamed ? { name: OTHERS_CHAT, line: undefined, failed: undefined, byRank: true } : {}), ...(write ? {} : { readOnly: true, ask: undefined, resume: undefined, waiting: undefined }), ...(s.team ? { shared: true } : {}), ...(write && me.mine(s) && project?.team && !boardOnly(s) ? { canShare: true } : {}) };
  };
  const chatsFor = (me, chats) => chats.filter((c) => !onBoard(c.id) && me.seeChat(c.id)).map((c) => (me.writeChat(c.id) ? c : { ...c, readOnly: true }));
  const listed = (me, chats) => chatsFor(me, chats).map((c) => (c.readOnly && me.byRank(c.id) ? { ...c, title: OTHERS_CHAT, line: '', byRank: true } : c));

  // signing in: what Caddy lets through without a session, so these check for themselves that Homebot's own page asks
  async function signIn(req, res, action) {
    if (req.method === 'GET' && action === 'state') return send(res, 200, { setUp: await auth.setUp(), mail: auth.mails, step: await auth.owes(req.headers) });
    if (!sameOrigin(req.headers.origin, req.headers['x-forwarded-host'] ?? req.headers.host)) throw fail(403, 'That request did not come from Homebot.');
    const cookie = (value, age) => res.setHeader('set-cookie', `${COOKIE_NAME}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`);
    if (action === 'logout') {
      const was = await auth.who(req.headers);
      if (was) await record({ action: 'auth.logout', user: was.user, org: was.org, session: was.id, address: addressOf(req) });
      const ended = await auth.signOut(req.headers);
      if (ended) live.cut((it) => it.session === ended.id);
      cookie('', 0); return send(res, 200, {});
    }
    // Caddy replaces any client-sent X-Forwarded-For, so the first entry is the real peer
    const from = { address: addressOf(req), agent: req.headers['user-agent'] || '' };
    const b = await body(req, 4096, fail(413, 'That request is too large.')) || {};
    if (action === 'join' && hostKept) throw fail(409, HOST_KEPT);
    if (action === 'invitation') return send(res, 200, await auth.invitation(b));
    if (action === 'two-step/start') return send(res, 200, await auth.startTwoStep(req.headers));
    // written once the password, code or link has proved good, and before anything is changed
    const entry = { action: ROUTES[`POST /api/auth/${action}`], address: from.address, request: crypto.randomUUID(), target: targetOf({ email: typeof b.email === 'string' ? b.email : '' }) };
    const before = (by, client) => record({ ...entry, user: by?.user, org: by?.org, session: by?.id }, client);
    try {
      if (action === 'forgot') { const done = await auth.forgot(b, from); await before(); return send(res, 200, done); }
      if (action === 'reset') { await auth.reset(b, before); return send(res, 200, {}); } // signs nobody in: the new password does
      if (action === 'two-step/confirm') return send(res, 200, await auth.confirmTwoStep(b, req.headers, from, before));
      const { token, maxAge, step } = await (action === 'setup' ? auth.firstAdmin(b, from, before) : action === 'join' ? auth.join(b, from, before) : action === 'two-step' ? auth.verifyCode(b, req.headers, from, before) : auth.signIn(b, from, undefined, before));
      if (action === 'join') await auth.signOut(req.headers); // whoever else was signed in here
      cookie(token, maxAge);
      send(res, 200, { step: step ?? null });
    } catch (e) {
      // a try that the limit turned away is not written, or anyone could fill the log
      if (e.status !== 429) await record({ ...entry, result: 'failed' }).catch(() => {});
      if (['login', 'two-step'].includes(action) && [401, 403, 429].includes(e.status)) count('homebot_signin_failures_total');
      throw e;
    }
  }

  // Caddy's forward_auth, for every way in but apps' own addresses (/gate). ?prefect: its screens. ?pages: the reader, which also shows the
  // sign-in page, so it is let through without a name.
  async function whoIs(req, res, pages, prefect) {
    let who = null, can = [];
    try {
      who = await auth.who(req.headers);
      if (who) can = allowed(await roleOf(who));
      if (who && !await inHome(who)) can = can.filter((p) => !SERVER_WIDE.includes(p));
    } catch (e) { if (!pages) throw e; who = null; }
    if (!pages) {
      const h = (name) => req.headers[name];
      // Prefect's screens show every app it runs, whosever
      if (who && prefect && !(await access(who)).runsServer) throw fail(403, 'Only an organisation administrator can see Prefect.');
      const { status, error } = terminalAccess({ signedIn: !!who, uri: h('x-forwarded-uri') || '', method: h('x-forwarded-method') || 'GET', origin: h('origin'), host: h('x-forwarded-host') ?? h('host') });
      if (error) throw fail(status, error);
    }
    const trace = pages && traceparent(); // the reader's part of this page is in the same trace
    res.writeHead(200, { ...(who ? { [IDENTITY_HEADER]: signIdentity({ ...who, can }, identityKey) } : {}), ...(trace ? { traceparent: trace } : {}) });
    res.end();
  }

  // your own account: name, password, and where you are signed in
  async function account(req, res, action, who) {
    if (req.method === 'GET' && !action) return send(res, 200, await auth.account(who));
    const b = await body(req, 4096, fail(413, 'That request is too large.'));
    const others = () => live.cut((it) => it.user === who.user && it.session !== who.id);
    if (action === 'name') await auth.setName(who, b);
    if (action === 'password') { await auth.changePassword(who, b, { address: String(req.headers['x-forwarded-for'] || 'local').split(',')[0].trim() }); others(); }
    if (action === 'sessions/end') { await auth.endSession(who, String(b.id)); live.cut((it) => it.session === b.id); }
    if (action === 'sessions/end-others') { await auth.endOtherSessions(who); others(); }
    send(res, 200, {});
  }

  // removing, suspending and restoring people, and what becomes of what they owned. auth.js refuses anyone but an administrator.
  // what a role change stops or lets go on again, as removing does
  // ends what they left running in team workspaces they can no longer run things in
  const losing = (who, id, change) => appKeysLost({ db, owners: appOwners, box: apps?.box, notices }, who, id,
    () => accessLost({ db, spaces, projects: () => workspace.projects() }, who, id, change));
  const setRole = (who, id, role) => losing(who, id, () => newRole(who, id, role));
  async function newRole(who, id, role) {
    const was = await auth.setRole(who, id, role);
    const parts = { live, workspace, tasks, pipelines, queue, apps, signin: spaced?.signin, stop: (user) => spaces.stop?.({ org: who.org, user }), owners: appOwners, secrets };
    await appOwners?.adopt();
    if (role === 'viewer') await stopPerson(id, parts, 'Its owner may now only look.');
    else { live.cut((it) => it.user === id); if (was === 'viewer') workspace.resumeFor?.(id); }
  }

  async function person(req, res, action, who, deletions) {
    const b = await body(req), id = String(b.id), parts = { live, workspace, tasks, pipelines, queue, apps, signin: spaced?.signin, stop: (user) => spaces.stop?.({ org: who.org, user }), owners: appOwners };
    await appOwners?.adopt();
    if (action === 'restore') { if (hostKept) throw fail(409, HOST_KEPT); await auth.restore(who, id); workspace.resumeFor?.(id); return send(res, 200, {}); }
    const data = action === 'suspend' ? 'keep' : b.data;
    if (!['keep', 'hand', 'delete'].includes(data) || (action === 'data' && data === 'keep')) throw fail(400, 'Say what happens to what they owned.');
    if (data === 'delete' && !deletions) throw fail(503, 'Deleting data needs the database.');
    // everything is checked before anything is done
    const to = data === 'hand' ? String(b.to) : '';
    if (to) await auth.person(who, to === id ? '' : to);
    if (action === 'data') await auth.person(who, id, { removed: true });
    else await losing(who, id, async () => { await auth.remove(who, id, { suspend: action === 'suspend' }); await stopPerson(id, parts); });
    if (data === 'hand') await handOver(id, to, parts);
    if (data === 'delete') await deletions.request(who, { kind: 'person', id }); // after a wait in which it can be cancelled
    send(res, 200, {});
  }

  const mayAttach = async (files, mine, who) => (who && appOwners ? appOwners.ownUploads(who, files, mine.owner) : files);

  // export and deletion of data, and clearing what is older than is kept
  const appsDir = apps?.box?.dir || webapps;
  const data = auth && db && dataDir ? {
    exports: createExports({ db, dir: path.join(dataDir, 'exports'), spaces, uploads, webapps: appsDir, record }),
    deletions: createDeletions({ db, workspace, hub, tasks, pipelines, drafts, ticketDrafts, notices, apps, owners: appOwners, spaces, record, uploads, webapps: appsDir, home,
      ledger: [dataDir, backupDir || path.join(dataDir, 'backups')], keys: keyRing({ env: masterKey, file: keyFile }) }),
  } : null;

  const load = () => ({ ...hub.load(), connections: db?.stats?.()?.total ?? 0 });

  // every path this service answers, each with the permission it takes. permissions.js says which roles have it.
  const routes = [];
  const on = (method, at, permission, handler) => {
    if (!PERMISSIONS.includes(permission) && !OPEN.includes(permission)) throw new Error(`${method} ${at} has no permission`);
    if (!Object.hasOwn(ROUTES, `${method} ${at}`)) throw new Error(`${method} ${at} does not say whether it is recorded (audit.js)`);
    routes.push({ method, path: at, permission, audit: ROUTES[`${method} ${at}`], handler, match: new RegExp(`^${at.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`) });
  };
  const get = (at, permission, handler) => on('GET', at, permission, handler);
  const post = (at, permission, handler) => on('POST', at, permission, handler);
  const args = (b) => (b.args && typeof b.args === 'object' ? b.args : {});

  // alive: it answers. Ready: what it needs does too. Anyone may ask, and is told no more than that
  get('/healthz', 'public', ({ res }) => send(res, 200, { ok: true }));
  get('/readyz', 'public', async ({ res }) => { const ok = monitor ? await monitor.ready() : true; send(res, ok ? 200 : 503, { ok }); });
  get('/api/status', 'server', async ({ res }) => {
    const ready = monitor ? await monitor.ready() : true; // first: it checks what has not been looked at lately
    send(res, 200, { ready, checks: monitor?.status() || [], now: load() });
  });

  // apps' own addresses: Caddy asks /gate about every request, and sends a sign-in by way of /open-app
  const reply = (res, { status, headers, body: text }) => { res.writeHead(status, headers); res.end(text); };
  if (gate) {
    on('*', '/gate', 'public', async ({ req, res }) => {
      const found = await gate.check(req.headers), trace = traceparent();
      if (found.status === 200 && trace) found.headers = { ...found.headers, traceparent: trace }; // Caddy hands it to the app
      if (found.status >= 400 && found.body) found.body = found.body.replace('</body>', `<p><small>Request ${requestId()}</small></p></body>`);
      reply(res, found);
    });
    get('/open-app', 'public', async ({ req, res, url }) => reply(res, await gate.open(url.searchParams, req.headers)));
  }
  // for upgrade.js on this server, which must not move things under a working chat. Never by way of Caddy, which says who it is for.
  get('/api/busy', 'public', ({ req, res }) => {
    if (req.headers['x-forwarded-for']) throw fail(404, 'Not found.');
    send(res, 200, { working: hub.active().map((c) => c.title) });
  });
  // Caddy's /hooks/*, the one way in without signing in
  if (apps) post('/hook/:app/:token', 'public', async ({ req, res, params }) => send(res, 202, await apps.hooked(params.app, params.token, (await bytes(req, HOOK_BODY, 'A webhook call can carry up to 200 kB.')).toString('utf8'))));
  if (auth) {
    get('/auth', 'public', ({ req, res, url }) => whoIs(req, res, url.searchParams.has('pages'), url.searchParams.has('prefect')));
    get('/api/auth/state', 'public', ({ req, res }) => signIn(req, res, 'state'));
    for (const action of ['login', 'setup', 'logout', 'invitation', 'join', 'forgot', 'reset', 'two-step', 'two-step/start', 'two-step/confirm']) post(`/api/auth/${action}`, 'public', ({ req, res }) => signIn(req, res, action));

    // the secrets this person may set and remove, and the places they may add one: names, who can use each and when it was last used
    get('/api/secrets', 'secrets', async ({ res, who, me }) => {
      const mine = await me(), rows = await secrets.list(who);
      const places = secretPlaces(mine, who, {
        teams: teams ? (await teams.list(who)).teams : [], projects: workspace.projects(),
        apps: apps ? (await apps.list()).filter((a) => !a.notMoved) : [],
      });
      send(res, 200, secretsView(rows, places));
    });
    post('/api/secrets', 'secrets', async ({ res, who, input }) => { await secrets.set(who, await input()); send(res, 200, {}); });
    post('/api/secrets/remove', 'secrets', async ({ res, who, input }) => { await secrets.remove(who, await input()); send(res, 200, {}); });

    get('/api/account', 'account', ({ req, res, who }) => account(req, res, '', who));
    for (const action of ['name', 'password', 'sessions/end', 'sessions/end-others']) post(`/api/account/${action}`, 'account', ({ req, res, who }) => account(req, res, action, who));
    // your own agent accounts, signed in by the agent's own program in your workspace
    get('/api/account/agents', 'secrets', async ({ res, who }) => send(res, 200, spaced ? { on: true, ...await spaced.signin.status(who) } : { on: false }));
    if (spaced) {
      const signin = (what, run) => post(`/api/account/agents/${what}`, 'secrets', async ({ res, who, input }) => { await run(who, await input()); send(res, 200, {}); });
      signin('signin', (who, b) => spaced.signin.start(who, String(b.agent)));
      signin('code', (who, b) => spaced.signin.code(who, String(b.agent), b.code));
      signin('signout', (who, b) => spaced.signin.out(who, String(b.agent)));
      post('/api/org/personal-signin', 'providers', async ({ res, who, input }) => { await auth.allowPersonalSignin(who, (await input()).on); send(res, 200, {}); });
    }
    post('/api/account/notice', 'account', async ({ res, who }) => { await auth.toldReads(who); send(res, 200, {}); });
    get('/api/two-step', 'account', async ({ res, who }) => send(res, 200, await auth.twoStep(who)));
    const from = (req) => ({ address: String(req.headers['x-forwarded-for'] || 'local').split(',')[0].trim() });
    post('/api/two-step/off', 'account', async ({ req, res, who }) => send(res, 200, await auth.twoStepOff(who, await body(req), from(req)) || {}));
    post('/api/two-step/codes', 'account', async ({ req, res, who }) => send(res, 200, await auth.recoveryCodes(who, await body(req), from(req))));

    get('/api/people', 'people', async ({ res, who }) => {
      const { removed, ...found } = await auth.people(who);
      await appOwners?.adopt();
      send(res, 200, { ...found, ...(hostKept ? { hostWorkspace: HOST_KEPT } : {}), left: removed.filter((p) => p.email).map((p) => ({ ...p, owns: owned(p.id, { workspace, tasks, owners: appOwners }) })).filter((p) => p.owns) });
    });
    get('/api/people/access', 'people', async ({ res, who }) => {
      const rows = await auth.accessList(who);
      const columns = ['email', 'name', 'role', 'teams', 'status', 'two_step', 'last_use', 'created'];
      const line = (cells) => `${cells.map(cell).join(',')}\r\n`;
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': 'attachment; filename="homebot-access-list.csv"' });
      res.end(line(columns) + rows.map((r) => line(columns.map((k) => (r[k] instanceof Date ? r[k].toISOString() : r[k])))).join(''));
    });
    for (const action of ['remove', 'suspend', 'restore', 'data']) post(`/api/people/${action}`, 'people', ({ req, res, who }) => person(req, res, action, who, data?.deletions));
    // what a dangerous action on this person would end, and where they are signed in
    get('/api/people/one', 'people', async ({ res, url, who }) => {
      const id = String(url.searchParams.get('id') || '');
      const sessions = await auth.personSessions(who, id);
      send(res, 200, { sessions, chats: workspace.running(id), tickets: tasks?.running(id) || 0, pipelines: pipelines?.queuedFor(id) || 0 });
    });
    post('/api/people/sessions/end', 'people', async ({ req, res, who }) => {
      const b = await body(req), id = String(b.id), one = b.session ? String(b.session) : '';
      await auth.endSessions(who, id, one);
      live.cut((it) => (one ? it.session === one : it.user === id));
      send(res, 200, {});
    });
    post('/api/people/role', 'people', async ({ req, res, who }) => { const b = await body(req); await setRole(who, String(b.id), b.role); send(res, 200, {}); });
    post('/api/people/reset-link', 'people', async ({ req, res, who }) => send(res, 200, await auth.resetLink(who, String((await body(req)).id))));
    post('/api/people/reset-two-step', 'people', async ({ req, res, who }) => { const id = String((await body(req)).id); await auth.resetTwoStep(who, id); live.cut((it) => it.user === id); send(res, 200, {}); });
    post('/api/two-step/require', 'people', async ({ req, res, who }) => { await auth.requireTwoStep(who, (await body(req)).on); send(res, 200, {}); });
    post('/api/invitations', 'people', async ({ req, res, who }) => { if (hostKept) throw fail(409, HOST_KEPT); send(res, 200, await auth.invite(who, await body(req))); });
    post('/api/invitations/cancel', 'people', async ({ req, res, who }) => { await auth.cancelInvitation(who, String((await body(req)).id)); send(res, 200, {}); });
  }
  if (auth && db) {
    const log = createAuditLog(db);
    get('/api/audit', 'audit', async ({ res, url, who }) => send(res, 200, await log.list(who, url.searchParams)));
    get('/api/audit/export', 'audit', async ({ req, res, url, who }) => {
      const format = url.searchParams.get('format') === 'jsonl' ? 'jsonl' : 'csv', filters = filtersOf(url.searchParams);
      await record({ action: 'audit.export', target: new URLSearchParams({ format, ...filters }).toString(), user: who.user, org: who.org, session: who.id, address: addressOf(req) });
      res.writeHead(200, { 'content-type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="homebot-audit.${format}"` });
      try {
        await log.export(who, filters, format, (text) => new Promise((ok, no) => {
          if (res.destroyed) return no(new Error('The download was stopped.'));
          if (res.write(text)) return ok();
          const done = () => { res.off('drain', done); res.off('close', done); ok(); };
          res.on('drain', done).on('close', done);
        }));
        res.end();
      } catch (e) { console.error(`audit export: ${e.message}`); res.destroy(); } // cut off, so it cannot pass for the whole log
    });
    post('/api/audit/retention', 'audit', async ({ res, who, input }) => { await auth.setAuditDays(who, (await input()).days); send(res, 200, {}); });
  }
  if (data) {
    const { exports, deletions } = data;
    // your own data is yours to take; anyone else's, a team's and the organisation's take the administrator's permission
    get('/api/exports', 'account', async ({ res, who }) => send(res, 200, { exports: await exports.list(who) }));
    post('/api/exports', 'account', async ({ res, who, input, need }) => {
      const b = await input(), kind = String(b.kind || 'person'), id = String(b.id || '');
      if (kind !== 'person' || (id && id !== who.user)) await need('data');
      await exports.request(who, { kind, id });
      send(res, 200, { exports: await exports.list(who) });
    });
    get('/api/exports/:id/file', 'account', async ({ res, who, params, need }) => {
      const found = await exports.file(who, params.id);
      // asked for as an administrator: still one when it is taken
      if (found.kind !== 'person' || found.target !== who.user) await need('data');
      res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': found.size, 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${found.name}"` });
      fs.createReadStream(found.file).on('error', () => res.destroy()).pipe(res);
    });
    get('/api/deletions', 'data', async ({ res, who }) => send(res, 200, await deletions.list(who)));
    post('/api/deletions', 'data', async ({ res, who, input }) => { const b = await input(); await deletions.request(who, { kind: String(b.kind), id: String(b.id) }); send(res, 200, await deletions.list(who)); });
    post('/api/deletions/cancel', 'data', async ({ res, who, input }) => { await deletions.cancel(who, String((await input()).id)); send(res, 200, await deletions.list(who)); });
    // `?preview={"chats":90}`: what clearing with those days would remove now
    get('/api/retention', 'data', async ({ res, url, who }) => {
      let asked = {};
      try { asked = JSON.parse(url.searchParams.get('preview') || '{}'); } catch { throw fail(400, 'Bad request.'); }
      send(res, 200, { ...await deletions.settings(who.org), kinds: RETENTION, preview: await deletions.preview(who.org, asked) });
    });
    post('/api/retention', 'data', async ({ res, who, input }) => {
      const b = await input();
      await auth.setRetention(who, { on: b.on === true, days: checkDays(b.days) });
      send(res, 200, await deletions.settings(who.org));
    });
  }
  if (db && auth) {
    // The workspaces this person looks after: an administrator all of the organisation's, a team's administrator
    // those of its projects. Each id is made from its owner (places.js), so nobody else's can be named.
    const spacesFor = async (who, mine) => {
      const projects = workspace.projects().filter((p) => p.team && mine.leads(p.team));
      const people = mine.admin ? await db.as(who, async (c) => (await c.query('select id, email, name from users')).rows) : [];
      const known = new Map([
        ...people.map((p) => [idOf('u', who.org, p.id), { label: p.name || p.email, who: { org: who.org, user: p.id }, team: null }]),
        ...projects.map((p) => [idOf('p', who.org, p.id), { label: `${p.label} (team project)`, who, team: { project: p.id, team: p.team } }]),
      ]);
      return (await spaces.all()).filter((w) => known.has(w.id)).map((w) => ({ ...w, ...known.get(w.id) }));
    };
    const listed = (found) => found.map(({ who: _, team, ...w }) => ({ ...w, team: team?.team || '' })).sort((a, b) => a.label.localeCompare(b.label));
    const on = () => { if (!spaces.isolated) throw fail(404, 'Workspaces are not on.'); };
    get('/api/workspaces', 'team.members', async ({ res, me, who }) => send(res, 200, spaces.isolated ? { on: true, workspaces: listed(await spacesFor(who, await me())) } : { on: false, workspaces: [] }));
    for (const [action, op] of [['stop', 'halt'], ['sleep', 'sleep']]) {
      post(`/api/workspaces/${action}`, 'team.members', async ({ res, me, who, input }) => {
        on();
        const { id } = await input();
        if (!(await spacesFor(who, await me())).some((w) => w.id === id)) throw fail(404, 'No such workspace.');
        send(res, 200, await spaces[op](id) || {});
      });
    }
    get('/api/space-rules', 'team.members', async ({ res, who }) => send(res, 200, { on: spaces.isolated, rules: await spaceRules.all(who) }));
    post('/api/space-rules', 'team.members', async ({ res, me, who, input }) => {
      const b = await input(), mine = await me(), team = String(b.team || '');
      if (team ? !mine.leads(team) : !mine.admin) throw fail(403, team ? 'Only that team’s administrator can do that.' : 'Only an administrator can do that.');
      await spaceRules.save(who, { team, limits: b.limits, only: b.only, allow: b.allow }, mine.admin);
      // the workspaces there are take the new rules now: each is made again, its files kept
      const failed = [];
      for (const w of spaces.isolated ? await spacesFor(who, mine) : []) {
        if (!team || w.team?.team === team) await spaces.remake(w.id, w.who, w.team).catch((e) => failed.push(`${w.label}: ${e.message}`));
      }
      send(res, 200, { rules: await spaceRules.all(who), failed });
    });
  }
  if (teams) {
    get('/api/teams', 'see', async ({ res, who }) => {
      const found = await teams.list(who), projects = workspace.projects();
      send(res, 200, { ...found, teams: found.teams.map((t) => ({ ...t, projects: projects.filter((p) => p.team === t.id).map((p) => ({ id: p.id, label: p.label })) })) });
    });
    const change = (at, permission, what, members) => post(at, permission, async ({ req, res, who }) => {
      const b = await body(req);
      // an archived team's members lose it too
      const leaving = what === 'archive' && b.archived !== false ? (await teams.list(who)).teams.find((t) => t.id === b.id)?.members.map((m) => m.id) || [] : [];
      const change = leaving.reduce((next, person) => () => losing(who, person, next), () => teams[what](who, b));
      const done = members ? await losing(who, String(b.person), change) : await change();
      if (members) live.cut((it) => it.user === b.person); // what they may read changed: their streams are checked anew
      // an archived team's members lead and run nothing any more
      if (what === 'archive' && b.archived !== false) {
        const gone = new Set(leaving);
        live.cut((it) => gone.has(it.user));
        if (spaces.isolated) await stopTeams(spaces, who, workspace.projects().filter((p) => p.team === b.id));
      }
      send(res, 200, done || {});
    });
    change('/api/teams', 'people', 'create');
    change('/api/teams/rename', 'people', 'rename');
    change('/api/teams/archive', 'people', 'archive');
    change('/api/teams/members', 'team.members', 'setMember', true);
    change('/api/teams/members/remove', 'team.members', 'removeMember', true);
  }

  // The workspace a set-up screen chose (`space`), and OpenCode's providers there; this server's own without workspaces
  const chosen = async ({ url, me, who }, write = false) => spaceNamed(who, await me(), url.searchParams.get('space') || '', write);
  const providersFor = async (c, write) => {
    const space = await chosen(c, write);
    if (!space) return { providers, folders: folders(await c.me()), guard };
    if (!spaced) throw fail(503, 'Agents in workspaces are not running.');
    const at = spaced.manage(space);
    at.providers ||= createProviders({ oc: at.oc, config: remote(space, 'opencodeConfig', ['values', 'editMany']), tasks });
    return { providers: at.providers, folders: folders(await c.me()), guard: (directory) => at.oc.guard(directory) };
  };

  if (opencode || spaced) {
    get('/api/opencode/status', 'see', async (c) => send(c.res, 200, await chosen(c) ? { state: 'stopped', message: 'OpenCode runs in your workspace, and starts when a chat needs it.' } : opencode.status()));
    post('/api/opencode/install', 'providers', async (c) => {
      if (await chosen(c, true)) return send(c.res, 200, { state: 'stopped', message: 'OpenCode is in the workspace already.' });
      opencode.install().catch((e) => console.error(e.message)); send(c.res, 200, opencode.status()); // a long download: the page watches the status
    });
    post('/api/opencode/restart', 'providers', async (c) => {
      const space = await chosen(c, true);
      if (space) { spaced?.unmanage(space); return send(c.res, 200, { state: 'stopped', message: 'OpenCode starts again when it is needed.' }); }
      await opencode.restart(); send(c.res, 200, opencode.status());
    });
    get('/api/opencode/providers', 'providers', async (c) => send(c.res, 200, await (await providersFor(c)).providers.list()));
    get('/api/opencode/providers/known', 'providers', async (c) => send(c.res, 200, await (await providersFor(c)).providers.known()));
    get('/api/opencode/providers/uses', 'providers', async (c) => send(c.res, 200, await (await providersFor(c)).providers.uses(c.url.searchParams.get('id') || '')));
    for (const [what, call] of Object.entries({ save: (p, b) => p.save(b), test: (p, b) => p.test(b), models: (p, b) => p.readModels(b), remove: (p, b) => p.remove(String(b.id || '')), default: (p, b) => p.setDefault(b.model) })) {
      post(`/api/opencode/providers/${what}`, 'providers', async (c) => { const b = await c.input(); send(c.res, 200, await call((await providersFor(c, true)).providers, b)); });
    }
    // a pasted code is in b: it goes nowhere but to these
    for (const [what, call] of Object.entries({ 'signin/start': (s, b) => s.start(b), 'signin/status': (s, b) => s.status(b), 'signin/complete': (s, b) => s.complete(b), 'signin/cancel': (s, b) => s.cancel(b),
      'accounts/activate': (s, b) => s.activate(String(b.id || '')), 'accounts/remove': (s, b) => s.removeAccount(String(b.id || '')) })) {
      post(`/api/opencode/providers/${what}`, 'providers', async (c) => {
        const b = await c.input(), at = await providersFor(c, true);
        if (b.directory && !at.folders.includes(b.directory)) throw fail(404, 'No project or chat uses that folder.');
        if (b.directory) await at.guard(b.directory);
        send(c.res, 200, await call(at.providers.signins, b));
      });
    }
  }

  // What the agents are set up with. Without workspaces, one set of files for everyone, so a change that is not held to
  // one project is a change for everyone and takes `providers`. With them, each workspace's own.
  const remote = (space, what, methods) => Object.fromEntries(methods.map((m) => [m, (...a) => space.setup(what, m, ...a)]));
  const setupFor = async (c, write) => {
    const space = await chosen(c, write);
    if (!space) return { config, opencodeConfig, opencodeSettings, trust: (folder) => trust(folder) };
    const files = remote(space, 'opencodeConfig', ['read', 'save', 'add', 'undo', 'check', 'edit', 'values']);
    return {
      config: remote(space, 'config', ['mcpList', 'mcpAdd', 'mcpRemove', 'mcpCheck', 'skills', 'plugins', 'pluginSearch', 'pluginDo']),
      opencodeConfig: { ...files, settings: opencodeConfig.settings },
      opencodeSettings: { ...remote(space, 'opencodeSettings', ['view', 'save', 'mcpAdd', 'mcpRows']),
        loaded: (scope, mine) => createSettings({ config: files, oc: spaced?.manage(space).oc }).loaded(scope, mine) },
      trust: (folder) => space.openCodeTrust(folder),
    };
  };
  const project = (url) => url.searchParams.get('project') || '';
  const reads = (name, read) => get(`/api/config/${name}`, 'tools', async (c) => {
    const at = await setupFor(c);
    send(c.res, 200, await read(c.url, folders(await c.me()), at));
  });
  const writes = (name, permission, write) => post(`/api/config/${name}`, permission, async (c) => {
    const b = await c.input(), at = await setupFor(c, true);
    // your own workspace's set-up is yours alone; without workspaces "all projects" is everyone's
    const everyone = spaces.isolated ? async () => {} : () => c.need('providers');
    send(c.res, 200, await write(b, await c.me(), everyone, at) ?? {});
  });
  reads('opencode', async (url, mine, at) => ({ ...await at.opencodeConfig.read(project(url), mine), folders: mine, settings: at.opencodeConfig.settings }));
  reads('mcp', async (url, mine, at) => { const found = await at.config.mcpList(mine); return { ...found, servers: [...found.servers, ...await at.opencodeSettings.mcpRows(mine)], folders: mine }; });
  reads('opencode/settings', async (url, mine, at) => ({ ...await at.opencodeSettings.view(project(url), mine), folders: mine }));
  reads('opencode/loaded', (url, mine, at) => at.opencodeSettings.loaded(project(url), mine));
  reads('skills', async (url, mine, at) => ({ skills: await at.config.skills(mine) }));
  reads('plugins', (url, mine, at) => at.config.plugins());
  reads('plugins/search', async (url, mine, at) => ({ plugins: await at.config.pluginSearch((url.searchParams.get('q') || '').slice(0, 100)) }));
  const file = (name, change) => writes(name, 'tools', async (b, me, everyone, at) => { if (!b.project) await everyone(); return change(at, b, folders(me)); });
  file('opencode', (at, b, mine) => at.opencodeConfig.save(b.project || '', b.text, b.revision, mine));
  file('opencode/add', (at, b, mine) => at.opencodeConfig.add(b.project || '', b.text, b.key, mine));
  file('opencode/undo', (at, b, mine) => at.opencodeConfig.undo(b.project || '', b.revision, mine));
  file('opencode/edit', (at, b, mine) => at.opencodeConfig.edit(b.project || '', b.path, b.value, mine));
  file('opencode/settings', async (at, b, mine) => { await at.opencodeSettings.save(b, mine); });
  writes('opencode/check', 'tools', (b, me, everyone, at) => at.opencodeConfig.check(b.project || '', b.text, folders(me)));
  writes('opencode/trust', 'tools', async (b, me, everyone, at) => { // only from this button: nothing an agent sends trusts a folder
    if (!folders(me).includes(b.project)) throw fail(404, 'No project or chat uses that folder.');
    await at.trust(b.project);
  });
  // the CLI is started in the folder a server is for
  const started = (b, me) => { if (b.cwd && b.agent !== 'opencode' && !b.agents?.includes?.('opencode')) folder(b.cwd, me, true); };
  writes('mcp', 'tools', async (b, me, everyone, at) => {
    if (!(b.cwd && b.scope === 'local' && !b.agents?.includes?.('codex'))) await everyone(); // Codex has no other place
    started(b, me);
    if (!Array.isArray(b.agents) || !b.agents.includes('opencode')) return void await at.config.mcpAdd(b);
    const others = b.agents.filter((a) => a !== 'opencode');
    await at.opencodeSettings.mcpAdd(b, folders(me), true); // refused before anything is added anywhere
    if (others.length) await at.config.mcpAdd({ ...b, agents: others });
    await at.opencodeSettings.mcpAdd(b, folders(me));
  });
  writes('mcp/remove', 'tools', async (b, me, everyone, at) => {
    if (!(b.cwd && (b.agent === 'opencode' || (b.agent === 'claude' && ['local', 'project'].includes(b.scope))))) await everyone();
    started(b, me);
    if (b.agent === 'opencode') await at.opencodeSettings.save({ section: 'mcp', op: 'remove', name: b.name, project: b.cwd }, folders(me));
    else await at.config.mcpRemove(b);
  });
  writes('mcp/check', 'tools', async (b, me, everyone, at) => { started(b, me); return { servers: await at.config.mcpCheck(String(b.cwd || '')) }; });
  post('/api/config/plugins', spaces.isolated ? 'tools' : 'providers', async (c) => {
    const b = await c.input(), at = await setupFor(c, true), space = await chosen(c, true);
    await at.config.pluginDo(b);
    const here = (key) => {
      const o = workspace.chatOwner(key), team = o.work && projectTeam(o.work), user = o.by || workspace.firstUser();
      return !!user && spaces.of({ org: c.who.org, user }, team ? { project: o.work, team } : null).id === space.id;
    };
    await hub.reload(space ? here : undefined);
    send(c.res, 200, {});
  });
  writes('reload', 'providers', async () => ({ chats: await hub.reload() }));

  // what the organisation and teams share with everyone's agents (defaults.js says who may change which)
  if (db && auth) {
    const shared = createDefaults(db, secrets);
    get('/api/defaults', 'tools', async ({ res, who }) => send(res, 200, { on: spaces.isolated, defaults: await shared.list(who) }));
    post('/api/defaults', 'tools', async ({ res, who, input }) => { await shared.save(who, await input()); send(res, 200, {}); });
  }

  // past conversations; a ticket's and a workflow's are on the board
  get('/api/chats', 'see', async ({ res, me }) => { const l = await hub.list(), mine = await me(); send(res, 200, { ...l, chats: listed(mine, l.chats) }); });
  get('/api/chats/search', 'see', async ({ req, res, url, me, who }) => {
    const mine = await me(), chats = chatsFor(mine, await hub.search(url.searchParams.get('q') || '', who));
    for (const c of chats) await seen(mine, who, c.id, req); // a result shows the chat's words
    send(res, 200, { chats });
  });
  // other people's chats, for whoever may read them: which there are (no words of theirs, so nothing to record), or
  // those that say `q`, each of which is a reading
  get('/api/chats/others', 'chats.others', async ({ req, res, url, me, who }) => {
    const mine = await me(), q = (url.searchParams.get('q') || '').trim().slice(0, 100);
    const theirs = (c) => !onBoard(c.id) && opens(mine, c.id) && !mine.mine(workspace.chatOwner(c.id));
    const names = new Map(workspace.view().projects.map((p) => [p.id, p.label]));
    const all = (await hub.others(who)).filter(theirs);
    if (q.length < 2) return send(res, 200, { chats: all.map(({ project, by, ...c }) => ({ ...c, project: names.get(project) || '' })) });
    const found = new Map(all.map((c) => [c.id, c]));
    const chats = (await hub.search(q, who, true)).filter(theirs).map(({ cwd, ...c }) => ({ ...c, person: found.get(c.id)?.person || '', project: names.get(found.get(c.id)?.project) || '' }));
    for (const c of chats) await seen(mine, who, c.id, req, 'search'); // a result shows the chat's words
    send(res, 200, { chats });
  });
  get('/api/build', 'see', async ({ res, url, me, who }) => {
    const mine = await me(), p = workspace.projects().find((x) => x.id === url.searchParams.get('project') && mine.seeProject(x));
    send(res, 200, { build: p?.cwd && p.build ? await placeFor(who, mine, p.cwd).latestBuild(p.cwd, p.build) : null });
  });
  get('/api/workspace', 'see', async ({ res, me }) => { // the chats of a ticket's run come apart from yours
    await workspace.noticesFiled(); // a notice not written yet would be hidden
    const mine = await me(), w = workspace.view();
    const open = w.sessions.filter((s) => mine.seeChat(s.chat, s)).map((s) => shown(mine, s));
    send(res, 200, { ...w, projects: w.projects.filter(mine.seeProject), schedules: w.schedules.filter(mine.seeSchedule), ready: ready(), sessions: open.filter((s) => !boardOnly(s)), steps: open.filter(boardOnly), tickets: boardFor(mine), notices: notices.list().filter(mine.seeNotice),
      // what the screens disable, and the words they say why with
      // with workspaces: where the files are, and which workspaces you can look into
      ...(spaces.isolated ? { library: SPACE_HOME } : {}),
      ...(mine.user ? { me: { role: mine.role, alone: mine.alone, ...(spaces.isolated ? { spaces: [{ id: '', label: 'My workspace' }, ...w.projects.filter((p) => p.team && mine.useProject(p)).map((p) => ({ id: p.id, label: `${p.label} (team)` }))] } : {}), why: Object.fromEntries(PERMISSIONS.filter((p) => !mine.can(p)).map((p) => [p, reason(p)])) } } : {}) });
  });
  get('/api/notices', 'see', async ({ res, url, me }) => { // the Android app asks by itself while its page is closed or asleep
    const after = url.searchParams.get('after');
    await workspace.noticesFiled();
    const board = boardFor(await me()), mine = await me(); // the board first: looking at it is what adds its notices
    const agents = [...board, ...workspace.view().sessions.filter((s) => mine.seeChat(s.chat, s))].map((x) => ({ key: x.id, state: x.state === 'needs' ? 'blocked' : x.state }));
    send(res, 200, forApp({ after: after === null ? null : Number(after), off: (url.searchParams.get('off') || '').split(',') }, notices.list().filter(mine.seeNotice), agents));
  });
  // The workspace a request names: `space` is a team project's id, or nothing for your own. null: this server's files.
  const spaceNamed = async (who, mine, id, write = false) => {
    if (!spaces.isolated) { if (id) throw fail(404, 'No such workspace.'); return null; }
    if (!id) return spaces.of(who);
    const p = workspace.projects().find((x) => x.id === id && x.team && mine.useProject(x));
    if (!p) throw fail(404, 'No such workspace.');
    if (write && !mine.leads(p.team)) throw fail(403, 'Only a team administrator can change a team project’s workspace.');
    return spaces.of(who, { project: p.id, team: p.team });
  };
  // the file library: this server's own, or the workspace's home
  for (const kind of LIBRARY) get(`/library/${kind}`, 'files', async ({ req, res, url, me, who }) => {
    // only inside Homebot's own frame: as a page of its own it could leave for another address
    if (kind === 'page' && req.headers['sec-fetch-dest'] === 'document') { res.writeHead(403); return res.end('Open this page inside Homebot.'); }
    const q = url.searchParams, space = await spaceNamed(who, await me(), q.get('space') || '');
    const ask = { kind, path: q.get('path') || '', hidden: q.get('hidden') || '', q: (q.get('q') || '').slice(0, 200), ...(req.headers.range ? { range: String(req.headers.range).slice(0, 100) } : {}), ...(q.get('online') === '1' ? { online: true } : {}) };
    libraryReply(res, { kind, download: q.get('download') ?? undefined, online: q.get('online') }, space ? await space.library(ask) : await browse(library, ask));
  });
  // an upload goes where the chat it is for runs: a team project's board chat has the project's workspace
  const uploadPlace = async (who, mine, id) => {
    const s = id && workspace.sessions().find((x) => x.id === id);
    if (!s) return spaces.of(who);
    if (!mine.writeChat(s.chat, s)) throw fail(404, 'That session is closed.');
    const team = boardOnly(s) && projectTeam(s.project);
    return spaces.of(who, team ? { project: s.project, team } : null);
  };
  // what a message attaches must sit in the upload folder; in a workspace only the runner could look, so the name is held to it
  const attached = (files = []) => {
    if (!spaces.isolated) return uploaded(uploads, files);
    if (!Array.isArray(files) || files.length > 20 || !files.every((f) => typeof f === 'string' && path.posix.normalize(f) === f && path.posix.dirname(f) === SPACE_UPLOADS)) throw fail(400, 'Attach the file again.');
    return files;
  };
  post('/api/uploads', 'chat', async ({ req, res, url, who, me }) => {
    const data = await bytes(req), name = url.searchParams.get('name') || 'file';
    const file = spaces.isolated ? await (await uploadPlace(who, await me(), url.searchParams.get('session') || '')).upload(name, data) : saveUpload(uploads, name, data);
    if (who) await appOwners?.addUpload(who, file);
    send(res, 200, { path: file, size: data.length });
  });
  const inFolder = async (url, me) => folder(url.searchParams.get('cwd'), await me());
  // in a workspace, what an agent offers is what it offers there, with that person's account
  const askedBy = (who, mine, cwd) => (who ? { by: who.user, project: cwd ? workspace.projects().find((p) => p.cwd && mine.ownProject(p) && within(path.resolve(cwd), path.resolve(p.cwd)))?.id : undefined } : undefined);
  const forMe = async (who, me, cwd) => (spaced && who ? askedBy(who, await me(), cwd) : undefined); // whose workspace to ask in
  get('/api/catalog', 'see', async ({ res, url, me, who }) => {
    const cwd = await inFolder(url, me);
    send(res, 200, await hub.catalog(url.searchParams.get('provider'), cwd, await forMe(who, me, cwd)));
  });
  get('/api/usage', 'see', async ({ res, url, me, who }) => { // what is left of the server's own sign-ins, or of your own in a workspace
    if (!spaced && !(await me()).home) throw fail(403, 'These figures are for the organisation this server belongs to.');
    // no account yet is not an error here: there is just no limit to show
    const windows = await hub.usage(url.searchParams.get('provider'), false, await forMe(who, me)).catch((e) => { if (spaced && [403, 409].includes(e.status)) return []; throw e; });
    send(res, 200, { windows });
  });
  // the price list turns are costed with; an administrator can correct one
  const priced = () => { if (!spend) throw fail(503, 'Costs are counted once there are accounts and a database.'); return spend; };
  get('/api/prices', 'cost', async ({ res, who }) => send(res, 200, { prices: await priced().prices(who) }));
  post('/api/prices', 'prices', async (c) => { await priced().setPrice(c.who, await c.input()); send(c.res, 200, { prices: await spend.prices(c.who) }); });
  const budgeted = () => { if (!budgets) throw fail(503, 'Budgets need accounts and a database.'); return budgets; };
  const budgetList = async (who) => ({ budgets: await usageReport.labelled(who, await budgeted().list(who)), places: (await usageReport.places(who)) });
  get('/api/budgets', 'cost', async ({ res, who }) => send(res, 200, await budgetList(who)));
  post('/api/budgets', 'budgets', async ({ res, who, input }) => { await budgeted().set(who, await input()); send(res, 200, await budgetList(who)); });
  get('/api/usage/report', 'cost', async ({ res, url, who }) => {
    if (!usageReport) throw fail(503, 'Costs are counted once there are accounts and a database.');
    const report = await usageReport.report(who, url.searchParams);
    if (url.searchParams.get('format') !== 'csv') return send(res, 200, report);
    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="homebot-usage-by-${report.by}.csv"` });
    res.end(usageReport.csv(report));
  });
  get('/api/usage/history', 'cost.all', async ({ res, url }) => send(res, 200, await usageHistory(Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 30)), home, opencode)));
  // the folder a request names, and the workspace it is in
  const spot = async ({ url, me, who }) => { const cwd = await inFolder(url, me); return [placeFor(who, await me(), cwd), cwd]; };
  const spotFor = async ({ me, who }, cwd, write) => { const mine = await me(); return [placeFor(who, mine, folder(cwd, mine, write), write), cwd]; };
  get('/api/files', 'files', async (c) => { const [ws, cwd] = await spot(c); send(c.res, 200, { files: await ws.findFiles(cwd, (c.url.searchParams.get('q') || '').slice(0, 200)) }); });
  get('/api/changes', 'files', async (c) => { const [ws, cwd] = await spot(c); send(c.res, 200, await ws.changes(cwd)); });
  get('/api/git', 'files', async ({ res, url, me, who }) => { // asked for whatever folder is on screen: one that is not yours simply shows no git
    const cwd = there(url.searchParams.get('cwd')), mine = await me();
    send(res, 200, known(cwd, mine) ? await placeFor(who, mine, cwd).repo(cwd) : { repo: false });
  });
  // memory and rules are where the folder is: this server's home, or that workspace's
  const memoryOf = async (who, mine, cwd, write) => {
    if (!places(mine, write).some((x) => path.resolve(x.cwd) === cwd)) throw fail(404, 'No project or chat uses that folder.');
    const space = spaces.isolated ? placeFor(who, mine, cwd) : null;
    if (write && space?.team && !mine.leads(space.team.team)) throw fail(403, 'Only a team administrator can change a team project’s workspace.');
    return space ? { read: () => space.setup('memory', 'read', cwd), write: (change) => space.setup('memory', 'write', cwd, change) }
      : { read: () => readMemory(home, cwd), write: async (change) => { await writeMemory(home, cwd, change); return readMemory(home, cwd); } };
  };
  get('/api/memory', 'tools', async ({ res, url, me, who }) => { // read-only, and only for folders you work in
    send(res, 200, await (await memoryOf(who, await me(), path.resolve(url.searchParams.get('cwd') || '/'))).read());
  });
  post('/api/memory', 'tools', async ({ res, input, me, who }) => { // edit a memory or a rule file, by name from the list above
    const b = await input();
    const at = await memoryOf(who, await me(), path.resolve(String(b.cwd || '/')), true);
    send(res, 200, await at.write({ file: b.file ?? null, rule: b.rule == null ? null : String(b.rule), body: b.body, was: b.was, remove: b.remove === true }));
  });

  // a project's worktrees: those in your own workspace, and in a team project's also those its board made
  const treesOf = async (c, id, write) => {
    const mine = await c.me(), p = workspace.projects().find((x) => x.id === id && x.cwd && mine.seeProject(x));
    if (!p) throw fail(404, 'No such project.');
    if (write && !mine.useProject(p)) throw fail(403, `You may not change the project ${p.label}.`);
    const [own, cwd] = await spotFor(c, p.cwd, write), team = spaces.isolated && projectTeam(p.id);
    const at = [{ ws: own, team: false }, ...(team && (!write || mine.useWork(p.id)) ? [{ ws: spaces.of(c.who, { project: p.id, team }), team: true }] : [])];
    const why = (ws, dir) => heldBy(dir, { projects: workspace.projects(), sessions: workspace.view().sessions, tickets: tasks?.all() || [], stateOf: (t) => tasks.stateOf(t),
      pullRequest: (from, pr) => ws.pullRequest(from, pr), seeChat: (s) => mine.seeChat(s.chat, s) });
    return { mine, p, cwd, at, why };
  };
  get('/api/worktrees', 'files', async (c) => {
    const { mine, cwd, at, why } = await treesOf(c, c.url.searchParams.get('project'));
    const found = await Promise.all(at.map(async ({ ws, team }) => {
      // a team's workspace may not have the project cloned yet
      const trees = await ws.worktrees(cwd).catch((e) => { if (team && e.status === 400) return []; throw e; });
      return Promise.all(trees.map(async (tree) => {
        const t = ticketsOf(tasks?.all() || [], tree.dir).find((x) => mine.seeWork(x.project));
        const chat = workspace.view().sessions.find((s) => s.cwd === tree.dir && mine.seeChat(s.chat, s));
        return { ...tree, team, label: t ? `#${t.n} ${t.title}` : chat?.name || '', why: await why(ws, tree.dir) || tree.why };
      }));
    }));
    send(c.res, 200, { worktrees: found.flat() });
  });
  post('/api/worktrees/remove', 'work', async (c) => {
    const b = await c.input(), { p, cwd, at, why } = await treesOf(c, b.project, true);
    const ws = at.find((x) => x.team === (b.team === true))?.ws, dir = String(b.cwd || '');
    if (!ws) throw fail(403, 'You may see this project, not change it.');
    if (!Array.isArray(b.ignored) || !b.ignored.every((f) => typeof f === 'string')) throw fail(400, 'Bad request.');
    // only one of those listed, so a path from the request is never looked at otherwise
    if (!(await ws.worktrees(cwd)).some((t) => t.dir === dir)) throw fail(404, 'That is not a worktree Homebot made for this project.');
    const held = await why(ws, dir);
    if (held) throw fail(409, held);
    await ws.removeWorktree(cwd, dir, b.ignored);
    tasks?.folderRemoved(dir, p.id);
    send(c.res, 200, {});
  });

  get('/api/diff', 'files', async (c) => { const [ws, cwd] = await spot(c); send(c.res, 200, await ws.diffOf(cwd, c.url.searchParams.get('source') || 'uncommitted', c.url.searchParams.get('sha') || '')); });
  get('/api/git/pr', 'files', async (c) => { const [ws, cwd] = await spot(c); send(c.res, 200, { pr: await ws.pullRequest(cwd) }); });
  get('/api/git/prs', 'files', async (c) => { const [ws, cwd] = await spot(c); send(c.res, 200, { pulls: await ws.openPulls(cwd) }); });
  get('/api/git/pr/detail', 'files', async (c) => {
    const [ws, cwd] = await spot(c);
    const found = await ws.prDetail(cwd, c.url.searchParams.get('pr') || '');
    // a ticket's pull request into main: merging it starts its project's pipeline
    const project = tasks?.projectOfPr(found.url), starts = project && pipelines?.startsOn(project);
    send(c.res, 200, { ...found, pipeline: starts && (await ws.repo(cwd)).main === found.base ? starts : '' });
  });
  post('/api/git/message', 'chat', async (c) => {
    const [ws, cwd] = await spotFor(c, (await c.input()).cwd);
    const mine = await c.me();
    send(c.res, 200, { message: await ws.suggestMessage(cwd, (prompt, o) => helpers.ask(prompt, { ...o, for: askedBy(c.who, mine, cwd) })) });
  });
  post('/api/git/commit', 'chat', async (c) => { const b = await c.input(), [ws, cwd] = await spotFor(c, b.cwd, true); await ws.commitAll(cwd, b.message, String(b.state || '')); send(c.res, 200, await ws.repo(cwd)); });
  post('/api/git/pr/create', 'chat', async (c) => { const b = await c.input(), [ws, cwd] = await spotFor(c, b.cwd, true); send(c.res, 200, { url: await ws.createPullRequest(cwd, String(b.branch || '')) }); });
  post('/api/git/pr/merge', 'deploy', async (c) => { // on GitHub only: this folder's branch stays as it is
    const b = await c.input(), [ws, cwd] = await spotFor(c, b.cwd, true);
    const done = await ws.mergePullRequest(cwd, { pr: String(b.pr || ''), method: String(b.method || ''), deleteBranch: b.deleteBranch === true, sha: String(b.sha || ''), base: String(b.base || '') });
    // a workspace's word moves only tickets its person could move
    tasks?.merged(done.url, done.base, ws === host ? undefined : (await c.me()).useWork);
    send(c.res, 200, done);
  });
  for (const action of ['switch', 'push', 'pull']) post(`/api/git/${action}`, 'chat', async (c) => {
    const b = await c.input(), [ws, cwd] = await spotFor(c, b.cwd, true);
    const found = await ws.repo(cwd);
    const inside = (dir) => dir === found.root || dir?.startsWith(`${found.root}/`);
    // an agent in the middle of editing must not have the files changed under it (a push changes nothing, so it may go)
    if (action !== 'push' && found.repo && workspace.view().sessions.some((s) => (s.state === 'working' || s.state === 'needs') && inside(s.cwd))) throw fail(409, `A chat is working in this folder. ${action === 'switch' ? 'Switch' : 'Pull'} when it has finished.`);
    if (action === 'switch') await ws.switchBranch(cwd, String(b.branch || ''));
    else if (action === 'push') await ws.pushBranch(cwd, String(b.branch || ''));
    else await ws.pullBranch(cwd);
    send(c.res, 200, await ws.repo(cwd));
  });
  post('/api/shell', 'terminal', async (c) => { // `!command` in a chat box
    const b = await c.input();
    if (typeof b.command !== 'string' || !b.command.trim() || b.command.length > 4000) throw fail(400, 'Write a command after the !.');
    const [ws, cwd] = await spotFor(c, b.cwd, true);
    // its secrets are that project's, so a command of your own there is for who leads the team
    if (ws.team && !(await c.me()).leads(ws.team.team)) throw fail(403, 'Commands in a team project’s workspace are for its team administrators.');
    send(c.res, 200, await ws.shell(b.command, cwd));
  });

  // the workspace of the chat an agent's tool call is from
  const placeOfChat = async (chat) => {
    if (!spaces.isolated) return undefined;
    const s = workspace.sessionOf(chat.key), { by } = workspace.chatOwner(chat.key);
    const org = by && (await db.query('select homebot_org_of($1) as id', [by]))[0]?.id;
    const team = s && boardOnly(s) && projectTeam(s.project);
    return spaces.of({ org, user: by }, team ? { project: s.project, team } : null);
  };

  // the agents' own tools. `chat` is the one whose key came with the call: an id in the body is not believed.
  for (const what of ['run', 'read']) post(`/api/terminal/${what}`, 'tool', async ({ res, input, chat }) => { // the terminal tools
    const b = await input();
    await toolMay(chat, 'terminal');
    const at = await placeOfChat(chat);
    await longPoll(res, b.askId, chat.tid, () => hub.terminal(chat.tid, what, { command: typeof b.command === 'string' ? b.command : '', ask: b.ask === true, at }));
  });
  post('/api/ui/:name', 'tool', async ({ req, res, params, chat }) => { // the UI tools
    if (!/^\w{1,40}$/.test(params.name)) throw fail(404, 'Not found.');
    const b = await body(req, 3_000_000, fail(400, 'data: images can be up to 2 MB in total per call. Send more calls, or use files from the chat folder.')); // room for 2 MB as base64; the model is told the limit
    await toolMay(chat, 'chat');
    send(res, 200, { text: await hub.ui(chat.tid, params.name, args(b)) }); // never waits: an ask_* answer comes as the next message
  });
  const LOOKS = ['guide', 'list', 'get', 'logs', 'secrets']; // secrets: their names only
  post('/api/apps/tool', 'tool', async ({ res, input, chat }) => { // the app tools
    const b = await input();
    await toolMay(chat, LOOKS.includes(b.tool) ? 'see' : 'apps');
    await longPoll(res, b.askId, chat.tid, () => hub.appTool(chat.tid, String(b.tool), args(b)));
  });
  if (tasks) post('/api/tickets/tool', 'tool', async ({ res, req, chat }) => { // the ticket tools
    const b = await body(req);
    await toolMay(chat, b.tool === 'ticket_list' ? 'see' : 'work');
    await longPoll(res, b.askId, chat.tid, () => tasks.tool(hub.chatOf(chat.tid), String(b.tool), args(b))); // ticket_create may wait for the person's yes
  });
  if (drafts) { // workflows being changed, in the editor and the chat beside it
    post('/api/workflows/tool', 'tool', async ({ req, res, chat }) => { const b = await body(req); await toolMay(chat, 'work'); send(res, 200, { text: await drafts.tool(hub.chatOf(chat.tid), String(b.tool), args(b)) }); });
    // the person's own draft, of a workflow on the board named (their own without one)
    const whose = async (url, me, write) => { const mine = await me(), user = workspace.personKey(mine.user); return { user, scope: myBoard(mine, url.searchParams.get('board') ?? user, write) }; };
    get('/api/workflows/options', 'work', async ({ res, url, me }) => send(res, 200, await drafts.options((await whose(url, me)).scope)));
    get('/api/workflows/:id/draft', 'work', async ({ res, url, me, params }) => send(res, 200, drafts.view(params.id, await whose(url, me))));
    post('/api/workflows/:id/draft', 'work', async ({ res, url, me, input, params }) => { const b = await input(), at = await whose(url, me, true); send(res, 200, b.undo ? drafts.undo(params.id, at) : b.drop ? drafts.drop(params.id, at) : drafts.edit(params.id, b, at)); });
    post('/api/workflows/:id/chat', 'work', async ({ res, url, me, who, input, params }) => { const b = await input(); const session = drafts.chat(params.id, { again: b.again === true }, await whose(url, me, true)); if (who) workspace.own(session.id, who.user); send(res, 200, { session }); });
  }
  if (ticketDrafts) { // the New ticket form's draft and the chat beside it
    const user = async (me) => workspace.personKey((await me()).user);
    get('/api/ticket-draft', 'work', async ({ res, me }) => send(res, 200, ticketDrafts.view(await user(me))));
    post('/api/ticket-draft', 'work', async ({ res, me, input }) => { const b = await input(); send(res, 200, b.drop ? ticketDrafts.drop(await user(me)) : ticketDrafts.edit(b, await user(me))); });
    post('/api/ticket-draft/chat', 'work', async ({ res, me, who, input }) => { const b = await input(); useProject(await me(), String(b.project || '')); const session = ticketDrafts.chat(String(b.project || ''), { again: b.again === true }, await user(me)); if (who) workspace.own(session.id, who.user); send(res, 200, { session }); });
    post('/api/ticket-draft/tool', 'tool', async ({ req, res, chat }) => { const b = await body(req); await toolMay(chat, 'work'); send(res, 200, { text: await ticketDrafts.tool(hub.chatOf(chat.tid), String(b.tool), args(b)) }); });
  }

  if (apps) { // the Apps screen
    const mine = async (me) => appsFor(apps, await me(), appOwners);
    const view = (at, permission, read) => get(`/api/apps${at}`, permission, async ({ res, url, me, params }) => send(res, 200, await read(await mine(me), params, url, Number(url.searchParams.get('seconds')))));
    view('', 'see', async (a) => ({ apps: await a.list() }));
    view('/overview', 'see', (a, p, url, window) => a.overview(window || 86400));
    // Prefect's own screens: the Board's flow and the apps not moved yet
    view('/runs', 'server', (a, p, url, window) => a.old.runs(window || 604800, url.searchParams.get('flow') || ''));
    view('/runs/:run', 'server', (a, p) => a.old.runDetail(p.run));
    view('/flows', 'server', async (a) => ({ flows: await a.old.flows() }));
    view('/:id', 'see', (a, p) => a.get(p.id));
    view('/:id/canvas', 'see', (a, p, url) => a.canvas(p.id, url.searchParams.get('run') || ''));
    view('/:id/runs/:run', 'see', (a, p) => a.runOf(p.id, p.run));
    const act = (action, permission, change) => post(`/api/apps/:id/${action}`, permission, async ({ res, me, input, params }) => {
      const b = await input(), a = await mine(me);
      send(res, 200, await change(a, params.id, b) ?? {});
    });
    const done = (action, permission, change) => act(action, permission, async (a, id, b) => { await change(a, id, b); });
    act('run', 'apps', (a, id, b) => a.run(id, b.parameters, b.flow && String(b.flow)));
    done('secrets', 'secrets', (a, id, b) => a.setSecret(id, String(b.name), b.remove ? '' : String(b.value || '') || null));
    done('settings', 'apps', (a, id, b) => a.settings(id, b.settings));
    done('pause', 'apps', (a, id, b) => a.pause(id, b.paused === true));
    done('mute', 'apps', (a, id, b) => a.mute(id, b.muted === true));
    done('hook', 'apps', (a, id, b) => a.hook(id, b.on === true));
    done('schedule', 'apps', (a, id, b) => a.schedule(id, String(b.flow || 'run'), { cron: String(b.cron || ''), timezone: String(b.timezone || 'UTC') }));
    done('start', 'apps', (a, id) => a.start(id));
    done('back', 'apps', (a, id, b) => a.back(id, Number(b.version), b.data === 'copy'));
    done('awake', 'apps', (a, id, b) => a.awake(id, b.on === true));
    done('anyone', 'apps.network', (a, id, b) => a.anyone(id, b.on === true));
    done('devices', 'apps.network', (a, id, b) => a.devices(id, b.devices ?? null));
    done('claude', 'apps', (a, id, b) => a.claude(id, b.on === true, b.limit));
    done('share', 'apps', (a, id, b) => { if (!a.share) throw fail(404, 'Not found.'); return a.share(id, b.on === true); });
    done('delete', 'apps', (a, id) => a.remove(id));
  }

  if (pipelines) {
    // a pipeline's steps and its deploy are for whoever runs the project; a run is its project's
    const mayRun = (mine, project) => { myWork(mine, project, false, 'run'); if (!mine.runsWork(project)) throw fail(403, 'Only whose project it is, or who leads its team, can do that.'); };
    const onServer = async (mine, project) => { if (pipelines.onServer(project) && !await mayUseServer(mine, project)) throw fail(403, 'This pipeline runs on the server: only an organisation administrator can do that, in a project private to an administrator.'); };
    get('/api/pipelines', 'see', async ({ res, url, me }) => {
      const mine = await me(), at = url.searchParams.get('project') || '';
      if (at) { myWork(mine, at, false, 'project'); return send(res, 200, pipelines.view(at, names(mine))); }
      const v = pipelines.view('', names(mine));
      send(res, 200, { pipelines: Object.fromEntries(Object.entries(v.pipelines).filter(([p]) => mine.seeWork(p))), runs: v.runs.filter((r) => mine.seeWork(r.project)) });
    });
    post('/api/pipelines', 'deploy', async ({ res, me, input }) => { const b = await input(); mayRun(await me(), String(b.project || '')); send(res, 200, { steps: pipelines.savePipeline(String(b.project || ''), b.steps) }); });
    post('/api/pipelines/start', 'work', async ({ res, me, input }) => { const at = String((await input()).project || ''); myWork(await me(), at, true, 'project'); await onServer(await me(), at); send(res, 200, { run: pipelines.startByHand(at, (await me()).user) }); });
    const runOf = async (me, id, write) => { const mine = await me(), at = pipelines.projectOf(id); myWork(mine, at, write, 'run'); return { mine, at }; };
    get('/api/pipelines/:id', 'see', async ({ res, url, me, params }) => { const { mine } = await runOf(me, params.id); send(res, 200, await pipelines.detail(params.id, { step: url.searchParams.get('step') || '', ok: url.searchParams.has('ok'), see: names(mine) })); });
    post('/api/pipelines/:id/ok', 'deploy', async ({ res, me, input, params }) => { const { mine, at } = await runOf(me, params.id); mayRun(mine, at); await onServer(mine, at); send(res, 200, { run: await pipelines.ok(params.id, await input(), mine.user) }); });
    post('/api/pipelines/:id/stop', 'work', async ({ res, me, params }) => { const { mine, at } = await runOf(me, params.id, true); await onServer(mine, at); send(res, 200, { run: await pipelines.stop(params.id) }); });
    post('/api/pipelines/:id/again', 'work', async ({ res, me, params }) => { const { mine, at } = await runOf(me, params.id, true); await onServer(mine, at); send(res, 200, { run: pipelines.again(params.id, mine.user) }); });
  }

  if (tasks) { // the Tasks screen
    // each ticket carries the state of its pipeline run
    const runs = () => pipelines?.byTicket() || {};
    const listed = async (mine, who) => { const v = await boards(mine, who), of = runs(); return { ...v, tasks: v.tasks.map((t) => ({ ...t, run: of[t.id] })) }; };
    const scopeOf = (mine, b) => myBoard(mine, String(b.scope ?? workspace.personKey(mine.user)), true);
    get('/api/tasks', 'see', async ({ res, me, who }) => send(res, 200, await listed(await me(), who)));
    get('/api/tasks/:id', 'see', async ({ res, me, params }) => { myWork(await me(), tasks.projectOf(params.id), false, 'ticket'); send(res, 200, { ...tasks.detail(params.id), run: runs()[params.id] }); });
    post('/api/tasks', 'work', async ({ res, me, who, input }) => { const b = await input(); useProject(await me(), b.project); send(res, 200, { task: await tasks.add(b, 'you', who?.user) }); });
    post('/api/tasks/workflows', 'work', async ({ res, me, who, input }) => {
      const b = await input(), mine = await me(), scope = scopeOf(mine, b);
      if (b.remove) { tasks.removeWorkflow(String(b.remove), scope); drafts?.forget(String(b.remove), scope); }
      else drafts?.drop(tasks.saveWorkflow(b.workflow, scope).id, { user: workspace.personKey(mine.user), scope });
      send(res, 200, await listed(mine, who));
    });
    post('/api/tasks/board', 'work', async ({ res, me, who, input }) => { const b = await input(), mine = await me(); tasks.saveBoard(b.board, scopeOf(mine, b), b.was); send(res, 200, await listed(mine, who)); });
    const act = (action, change) => post(`/api/tasks/:id/${action}`, 'work', async ({ res, me, who, input, params }) => {
      const b = await input(), mine = await me();
      myWork(mine, tasks.projectOf(params.id), true, 'ticket');
      // what sets a run going makes it theirs, so that removing them stops it
      const drives = who && ['move', 'approve', 'answer', 'continue', 'sendback'].includes(action);
      if (drives) tasks.mayDrive(params.id, who.user); // before anything of the ticket changes
      const run = () => change(params.id, b, mine);
      send(res, 200, await (drives ? tasks.driving(params.id, who.user, run) : run()));
    });
    act('edit', (id, b, mine) => { const fields = args({ args: b.fields }); useProject(mine, fields.project); return { task: tasks.edit(id, fields, b.was) }; });
    act('move', async (id, b) => ({ task: await tasks.move(id, String(b.column || '')) }));
    act('approve', (id, b) => tasks.approve(id, String(b.step || '')));
    act('answer', async (id, b) => ({ task: await tasks.answer(id, String(b.step || ''), b.answers) }));
    act('continue', async (id, b) => ({ task: await tasks.resume(id, b.note ?? '') }));
    act('sendback', async (id, b) => ({ task: await tasks.sendBack(id, b) }));
    // read with the owner's GitHub sign-in, in the folder the run works in: whoever may send it back
    get('/api/tasks/:id/feedback', 'work', async ({ res, me, who, params }) => {
      myWork(await me(), tasks.projectOf(params.id), true, 'ticket');
      if (who) tasks.mayDrive(params.id, who.user);
      send(res, 200, await tasks.feedback(params.id));
    });
    act('stop', (id) => { tasks.stop(id); return {}; });
    act('remove', (id) => { tasks.remove(id); return {}; });
  }

  post('/api/schedules', 'chat', async ({ res, me, who, input }) => {
    const b = await input(), mine = await me(), w = workspace.view();
    // each id is made a string once: what is checked is what is acted on
    if (b.remove) {
      const id = String(b.remove);
      if (!w.schedules.some((x) => x.id === id && mine.seeSchedule(x))) throw fail(404, 'That is not scheduled any more.');
      workspace.removeSchedule(id);
      return send(res, 200, {});
    }
    const chat = String(b.chat || ''), project = String(b.project || ''), check = b.check || '';
    if (check && !mine.can('terminal')) throw refused('terminal');
    if (chat) myChat(mine, chat, true);
    else if (!w.projects.some((p) => p.id === project && mine.useProject(p))) throw fail(400, 'Choose a project that has a folder.');
    const replaces = String(b.replaces || ''); // a changed one takes the place of the one it was, once it is known to be good
    if (replaces && !w.schedules.some((x) => x.id === replaces && mine.seeSchedule(x))) throw fail(404, 'That is not scheduled any more.');
    const schedule = await workspace.addSchedule({ replaces, by: who?.user, project, provider: String(b.provider || ''), chat, text: b.text, at: b.at, repeat: b.repeat, zone: b.zone, check, mode: b.mode });
    if (who) workspace.ownSchedule(schedule.id, who.user);
    send(res, 200, { schedule });
  });
  post('/api/projects', 'chat', async ({ res, me, who, input }) => {
    const { projects } = await input();
    if (Array.isArray(projects)) for (const p of projects) ownFolder(p?.cwd);
    const was = new Map(workspace.projects().map((p) => [p.id, p.team]));
    const next = mergeProjects(await me(), workspace.projects(), projects);
    const moved = who && Array.isArray(next) ? next.filter((p) => p && was.get(p.id) !== p.team) : [];
    // secrets stored for a team's project do not follow it elsewhere
    for (const p of moved) if (was.get(p.id) && db && (await db.service((c) => c.query("select 1 from secrets where org_id = $1 and kind = 'project' and owner = $2 limit 1", [who.org, p.id]))).rows.length) throw fail(409, `Remove the secrets stored for ${p.label} before changing whose it is.`);
    workspace.saveProjects(next);
    // a workspace it already has takes its new team's rules
    for (const p of moved) {
      for (const s of workspace.sessions()) if (s.project === p.id && s.chat) hub.reopen(s.chat);
      const team = p.team && { project: p.id, team: p.team };
      if (team && spaces.isolated && await spaces.exists?.(who, team)) { await spaces.halt(spaces.of(who, team).id); await spaces.remake(spaces.of(who, team).id, who, team); }
    }
    send(res, 200, {});
  });
  // quick commands: your own, and those of the project a chat or terminal is in (by name, else by folder)
  get('/api/quick', 'see', async ({ res, url, me, who }) => {
    const mine = await me(), seen = workspace.projects().filter(mine.seeProject), cwd = url.searchParams.get('cwd') || '';
    const p = seen.find((x) => x.id === url.searchParams.get('project'))
      || seen.filter((x) => x.cwd && cwd && within(path.resolve(cwd), path.resolve(x.cwd))).sort((a, b) => b.cwd.length - a.cwd.length)[0];
    send(res, 200, { mine: workspace.quickOf(who?.user), project: p ? { id: p.id, label: p.label, commands: p.commands || [], canEdit: mine.useProject(p) } : null });
  });
  post('/api/quick', 'chat', async ({ res, me, who, input }) => {
    const b = await input();
    if (b.project) {
      const mine = await me(), p = workspace.projects().find((x) => x.id === b.project && mine.seeProject(x));
      if (!p) throw fail(404, 'No such project.');
      if (!mine.useProject(p)) throw fail(403, `You may not change the project ${p.label}.`);
    }
    if (b.remove) workspace.removeQuick({ user: who?.user, project: b.project, id: b.remove });
    else workspace.saveQuick({ user: who?.user, project: b.project, id: b.id, label: b.label, kind: b.kind, text: b.text });
    send(res, 200, {});
  });
  post('/api/sessions', 'chat', async ({ res, me, who, input }) => {
    let b = await input();
    if (b.chat && !CHAT_RE.test(b.chat)) throw fail(400, 'Bad request.');
    const mine = await me();
    if (!b.chat) { ownFolder(b.cwd); useProject(mine, b.project); }
    else myChat(mine, b.chat, true);
    let note = '';
    if (!b.chat && b.worktree === true) { // its own branch and folder, set up as the project says
      const at = placeFor(who, mine, folder(b.cwd, mine, true), true), cwd = await at.addWorktree(b.cwd, String(b.worktreeName || ''));
      const p = workspace.projects().find((x) => x.id === b.project && x.cwd);
      if (p?.copy || p?.setup) {
        const done = await at.setUp(p.cwd, cwd, { copy: p.copy, command: p.setup, drop: true });
        if (!done.ok) throw fail(422, done.text);
        note = done.text;
      }
      b = { ...b, cwd };
    }
    const made = b.chat ? await workspace.reopen(b.chat) : workspace.createSession({ ...b, ticket: '', workflow: '', newTicket: '', setup: null, by: who?.user });
    if (who) workspace.own(made.id, who.user);
    if (note) notices.add({ kind: 'board', title: `New folder: ${made.name}`, text: note, url: `/?s=${made.id}`, session: made.id, to: who?.user, project: b.project });
    send(res, 200, { session: made });
  });
  // an open session, as the person who may write in it
  const session = (action, handle) => post(`/api/sessions/:sid${action && `/${action}`}`, 'chat', async (c) => {
    const id = c.params.sid;
    if (!/^s_\w{1,40}$/.test(id)) throw fail(404, 'Not found.');
    const b = await c.input(), mine = await c.me();
    mySession(mine, id);
    if (c.who) workspace.own(id, c.who.user);
    send(c.res, 200, await handle(id, b, mine, c.who));
  });
  session('send', async (id, b, mine, who) => workspace.send(id, { text: message(b.text), mode: mode(b.mode), files: await mayAttach(attached(b.files), mine, who), steer: b.steer === true, decline: b.decline === true, answers: answers(b.answers), by: who?.user }));
  session('unwait', async (id) => { workspace.cancelWaiting(id); return {}; });
  session('resume', async (id, b) => { if (!['now', 'cancel'].includes(b.action)) throw fail(400, 'Bad request.'); await workspace.resume(id, b.action); return {}; });
  session('fork', async (id, b, mine, who) => ({ session: await workspace.fork(id, { before: b.before && String(b.before), side: !!b.side, by: who?.user }) }));
  session('close', (id) => { workspace.closeSession(id); return {}; });
  session('', (id, b, mine, who) => {
    if (b.shared !== undefined) {
      const s = workspace.sessions().find((x) => x.id === id);
      if (typeof b.shared !== 'boolean' || boardOnly(s)) throw fail(400, 'Bad request.');
      if (!mine.mine(s)) throw fail(403, 'Only whoever started a chat can share it.');
    }
    if (b.project !== undefined) useProject(mine, b.project);
    const from = workspace.sessions().find((x) => x.id === id)?.project;
    const changed = workspace.updateSession(id, b);
    if (b.project !== undefined && changed.chat && changed.project !== from) hub.reopen(changed.chat);
    if (b.shared !== undefined) {
      workspace.share(id, b.shared);
      if (!b.shared) live.cut((it) => it.chat === changed.chat && it.user !== who?.user);
    }
    return { session: changed };
  });

  const chatRoute = (method, action, permission, handle) => on(method, `/api/chats/:id/${action}`, permission, async (c) => {
    const { id } = c.params;
    if (!new RegExp(`^${CHAT}$`).test(id)) throw fail(404, 'Not found.');
    const mine = await c.me();
    myChat(mine, id, method === 'POST');
    if (method === 'GET') await seen(mine, c.who, id, c.req);
    await handle(id, c);
  });
  chatRoute('GET', 'events', 'see', async (id, { res, who }) => {
    const queued = [];
    let write = (e) => queued.push(e);
    const stop = await hub.subscribe(id, (e) => write(e), { quiet: !!who && !(await access(who)).writeChat(id) });
    if (res.destroyed) return void stop(); // closed while we were asking: no 'close' is still to come
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.flushHeaders();
    write = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    queued.forEach(write);
    // a stream does not outlive its sign-in: closed at once when that is ended here, and otherwise within a ping
    const ping = () => res.write(': ping\n\n');
    // what goes on for as long as the stream does is not part of the request that opened it
    traced(undefined, () => {
    const timer = !who && setInterval(ping, streamCheck);
    const still = async () => { const me = await access(who, id); return may(me.role, 'see') && opens(me, id); };
    const release = who ? live.hold(who, () => res.end(), { ping, chat: id, still }) : () => clearInterval(timer);
    res.on('close', () => { release(); stop(); });
    });
  });
  chatRoute('GET', 'last', 'see', async (id, { res }) => send(res, 200, { text: await hub.last(id) }));
  chatRoute('GET', 'older', 'see', async (id, { res, url }) => send(res, 200, await hub.older(id, url.searchParams.get('before') || '')));
  chatRoute('GET', 'inside', 'see', async (id, { res, url }) => send(res, 200, { items: await hub.inside(id, url.searchParams.get('parent') || '') }));
  chatRoute('POST', 'stop', 'chat', async (id, { res, input }) => { await input(); send(res, 200, hub.stop(id)); });
  chatRoute('POST', 'unqueue', 'chat', async (id, { res, input }) => { hub.unqueue(id, String((await input()).queueId)); send(res, 200, {}); });
  chatRoute('POST', 'restart', 'chat', async (id, { res, input }) => { await input(); await hub.restart(id); send(res, 200, {}); });
  chatRoute('POST', 'control', 'chat', async (id, { res, input, who }) => {
    const b = await input();
    if (!ACTIONS.includes(b.action)) throw fail(400, 'That is not supported.');
    send(res, 200, { result: await hub.control(id, b.action, b.args, who?.user) ?? null });
  });
  chatRoute('POST', 'answer', 'chat', async (id, { res, input }) => {
    const b = await input();
    if (!['allow', 'always', 'deny'].includes(b.decision)) throw fail(400, 'Bad answer.');
    const given = Object.fromEntries(Object.entries(b.answers || {}).filter(([, v]) => Array.isArray(v) && v.every((x) => typeof x === 'string')));
    hub.answer(id, String(b.askId), { decision: b.decision, answers: given });
    send(res, 200, {});
  });

  async function route(req, res) {
    const url = new URL(req.url, 'http://agents'), given = digest(req.headers.authorization || '');
    let params;
    const found = routes.find((r) => (r.method === req.method || r.method === '*') && (params = r.match.exec(url.pathname)));
    // a tool route takes only a running chat's own key, and that key opens nothing else. Not Homebot's: Caddy adds
    // that one for any signed-in browser.
    const chat = found?.permission === 'tool' ? hub.keyed(String(req.headers.authorization || '').replace(/^Bearer /, '')) : null;
    if (found?.permission === 'tool' ? !chat : !crypto.timingSafeEqual(given, expected)) throw fail(401, 'Wrong key.');
    res.toAgent = !!chat;
    if (found) Object.assign(res.traced, { name: `${req.method} ${found.path}`, attrs: { ...res.traced.attrs, 'http.route': found.path } });
    // an agent's tool is part of the turn that called it: the service knows which, whatever the caller says
    if (chat) { res.traced.adopt(hub.traceOf?.(chat.key)); res.traced.attrs['homebot.chat_id'] = chat.key; }
    params = Object.fromEntries(Object.entries((found && params.groups) || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
    if (found?.permission === 'public') {
      try { return await found.handler({ req, res, url, params }); } catch (e) {
        if (e.status === 403 && e.who) await record({ action: 'refused', result: 'refused', target: `${found.method} ${found.path}`, user: e.who.user, org: e.who.org, session: e.who.id, address: addressOf(req) }).catch(() => {});
        throw e;
      }
    }
    // the key says it came by way of Caddy; this says who sent it. Agents' tools come with the key alone.
    let who = null;
    // the file library answers a signed-out browser as the reader did
    if (auth && found?.permission !== 'tool' && !(who = await auth.who(req.headers))) throw fail(found?.path.startsWith('/library/') ? 401 : 403, 'Sign in again.');
    if (!found) throw fail(404, 'Not found.'); // what is not listed is refused
    if (who) Object.assign(res.traced.attrs, { 'homebot.user_id': who.user, 'homebot.org_id': who.org });
    if (found.path.startsWith('/api/chats/:id')) res.traced.attrs['homebot.chat_id'] = params.id;
    let role, asked;
    const by = who ? { user: who.user, org: who.org, session: who.id } : chat ? { actor: 'agent', ref: chat.key, ...chatBy(chat.key) } : {};
    const entry = { ...by, address: chat ? '' : addressOf(req), request: requestId() };
    const need = async (permission) => {
      if (!who || await holds(who, permission, await (role ||= roleOf(who)))) return;
      throw may(await role, permission) ? refused(permission, 'This belongs to the organisation this server is for.') : refused(permission);
    };
    let action = found.audit;
    try {
      if (!['account', 'tool'].includes(found.permission)) await need(found.permission);
      const costly = who && costOf(found.path, url), wait = costly && rate(who.user, costly);
      if (wait) {
        res.setHeader('retry-after', wait);
        throw fail(429, `Too many ${costly === 'files' ? 'file' : costly.replace(/s$/, '')} requests at once. Try again in ${wait} seconds.`);
      }
      const me = () => (asked ||= access(who));
      // the body; asking for Auto mode in it takes that permission too
      const input = async () => {
        const b = await body(req);
        if (b?.mode === 'auto') { await need('auto'); await record({ ...entry, action: 'auto.set', target: targetOf(params, b) }); }
        return b;
      };
      if (action) {
        const b = await body(req) || {};
        if (typeof action === 'function') action = action(b);
        if (found.permission === 'tool' && b.askId) action = false; // the same question, asked again while it waits
        if (action) {
          // the server's own record of whose it is; only where the team is what is acted on does the request say
          const team = projectTeam(b.project) || (found.path.startsWith('/api/apps/') && appOwners?.of(params.id)?.team) || (/^\/api\/(teams|space-rules)\b/.test(found.path) && b.team) || entry.team;
          Object.assign(entry, { team, target: targetOf(b.args, b, params) });
          await record({ ...entry, action }); // before anything is done
        }
      }
      await found.handler({ req, res, url, params, who, me, need, input, chat });
    } catch (e) {
      const result = e.status === 403 ? 'refused' : 'failed';
      if ((who || chat) && (action || e.status === 403)) await record({ ...entry, action: action || 'refused', target: entry.target || `${found.method} ${found.path}`, result }).catch(() => {});
      throw e;
    }
  }

  // terminals are passed on whole, so they are not among the routes above
  const server = http.createServer((req, res) => {
    // a trace id a caller sends is never taken as ours: every request starts its own
    const made = res.traced = begin(req.method, { 'http.request.method': req.method }, { parent: null, kind: 'server' });
    const from = performance.now();
    res.on('close', () => {
      // the pattern, never the address asked for
      const at = made.attrs['http.route'] || (req.url.startsWith('/terminal/') ? '/terminal' : 'unknown'), method = ['GET', 'POST', 'HEAD'].includes(req.method) ? req.method : 'other';
      count('homebot_requests_total', { route: at, method, status: `${Math.floor(res.statusCode / 100)}xx` });
      observe('homebot_request_duration_seconds', { route: at, method }, (performance.now() - from) / 1000);
      Object.assign(made.attrs, { 'http.response.status_code': res.statusCode, 'homebot.request_id': uuidOf(made.ctx.trace) });
      made.end(res.statusCode >= 500 ? { error: { status: res.statusCode } } : {});
    });
    traced(made.ctx, () => (req.url.startsWith('/terminal/') ? terminal.request(req, res) : route(req, res)).catch((e) => {
      if (!e.status) console.error(hide(e.stack || e));
      if (res.headersSent) return res.end();
      send(res, e.status || 500, { error: hide(e.status ? e.message : `Something went wrong: ${e.message}`), permission: e.permission, request: requestId() });
    }));
  });
  // whose terminals: the signed-in person's own workspace, or a team project's for who leads that team
  const terminalSpace = async (who, project) => {
    const lead = project && (await access(who)).leads(projectTeam(project));
    if (project && (!spaces.isolated || !projectTeam(project) || !lead)) throw fail(404, 'There is no such terminal.');
    return spaces.isolated ? spaces.of(who, project ? { project, team: projectTeam(project) } : null) : null;
  };
  const terminal = terminalProxy({ at: terminals, auth, live, trusted: (given) => crypto.timingSafeEqual(digest(`Bearer ${given || ''}`), expected), record, allowed: (who) => holds(who, 'terminal'), spaceFor: terminalSpace });
  Object.assign(server, { routes, register: on, secrets, spend, billing, budgets, data });
  server.on('upgrade', (req, socket, head) => terminal.upgrade(req, socket, head).catch((e) => { console.error(e); socket.destroy(); }));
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
    const { DATABASE_URL } = process.env;
  startTracing({ service: 'homebot-agents' });
  exportMetrics('homebot-agents');
  structure('homebot-agents', { hide });
  // no agent's own telemetry follows Homebot's to the collector
  for (const name of Object.keys(process.env)) if (name.startsWith('OTEL_')) delete process.env[name];
  delete process.env.DATABASE_URL; // it names the database's owner: no agent, terminal or command inherits it
  const db = createDb(DATABASE_URL);
  // the reader's two, also from .env; kept out of the environment, which agents and terminals inherit
  const identityKey = setting('AUTH_SECRET'), passphrase = setting('DOCS_PASSWORD');
  delete process.env.AUTH_SECRET;
  delete process.env.DOCS_PASSWORD;
  if (!identityKey) throw new Error('AUTH_SECRET is required: the one in .env');
  const mail = createMail({ url: setting('SMTP_URL'), from: setting('SMTP_FROM') });
  delete process.env.SMTP_URL; // it carries the mail account's password
  const masterKey = process.env.HOMEBOT_MASTER_KEY || '', masterKeyFile = keyFile();
  delete process.env.HOMEBOT_MASTER_KEY;
  const stateFile = process.env.AGENTS_STATE || path.join(os.homedir(), '.config/homebot/workspace.json');
  const had = fs.existsSync(stateFile); // asked before anything writes it
  const kept = await stored(db, DATABASE_URL, stateFile);
  // without SMTP_URL in .env, the organisation's secret of that name is the mail account
  const mailed = mail || (DATABASE_URL && await storedMail(db, createSecrets({ db, record: createAudit(db), file: masterKeyFile, env: masterKey }).own, setting('SMTP_FROM'))
    .catch((e) => { console.error(`mail: ${e.message}`); return null; }));
  const auth = createAuth(db, { passphrase, mail: mailed || null, site: siteAddress(setting('HOMEBOT_URL') || setting('HOMEBOT_SITES')) });
  const store = DATABASE_URL ? createStore(db) : null;
  const port = Number(process.env.AGENTS_PORT) || 7690;
  // how an agent's terminal tools reach this service
  const notices = createNotices({ initial: kept.notices, keep: kept.tables?.keepNotices });
  const phone = ownersOnly(notify, { workspace: { chatOwner: (chat) => workspace.chatOwner(chat), view: () => workspace.view() }, owner: async () => kept.tables?.owner(), appOwner: (id) => owners?.of(id) });
  // an app is on the platform, or an old one until ticket 15 has moved it over. The stage sets HOMEBOT_WEBAPPS, so it never reads the live apps.
  let appSecrets = null; // set once there is a database; told of every secrets file an app's box writes
  const changed = (id, how) => appSecrets?.persist(id, how);
  const restore = (id) => appSecrets?.apply(id);
  const queue = createQueue(); // one for the whole service (queue.js)
  let owners = null;
  // a build waits its turn as its app's owner's, or its team's
  const slot = (id) => { const of = owners?.of(id); return queue.slot({ id: `build:${id}:${crypto.randomUUID()}`, kind: 'builds', person: of?.user || kept.first || '', team: of?.team || '', first: true }); };
  const real = createAppBox({ notices, changed, restore, slot });
  const apps = fake ? fakeApps({ demo: true, notices, changed }) : createAppApi({ box: real, old: createApps({ notices }) });
  // whose each app and upload is: in the database, so there is nobody to keep them from without one
  // (the stage's gate test makes real containers beside the stand-ins: they need an owner too)
  owners = DATABASE_URL ? createAppOwners(db, fake ? () => [...apps.ids(), ...real.list().map((m) => m.id)] : apps.ids) : null;
  await owners?.adopt();
  // taken out of the environment, which every agent, terminal and command started from here inherits
  const { AGENTS_KEY } = process.env;
  delete process.env.AGENTS_KEY;
  const bridge = fake ? null : mcpBridge(`http://127.0.0.1:${port}`);
  const state = path.dirname(process.env.AGENTS_STATE || path.join(os.homedir(), '.config/homebot/workspace.json'));
  // where a module of the board keeps its state: the tables once there are accounts, else its file
  const held = (name) => ({ file: path.join(state, name), initial: kept.board[name], keep: kept.tables?.keeper(name) });
  // nothing is downloaded or started until it is asked for
  const opencode = fake ? null : createOpencode({ bridge: writeBridge(path.join(state, 'opencode-bridge'), { url: bridge.url }) });
  // agents run in workspaces, except where the owner of an upgraded one-person install keeps the host's (and the stand-ins)
  const hostKept = !fake && !!DATABASE_URL && await hostWorkspace(db, { had, env: process.env.HOMEBOT_WORKSPACES, record: createAudit(db) });
  const isolated = !fake && !!DATABASE_URL && !hostKept;
  const spaced = isolated ? createSpaceAgents() : null;
  const uploads = spaced ? SPACE_UPLOADS : process.env.AGENTS_UPLOADS || UPLOADS;
  const hub = createHub(spaced ? spaced.providers : fake ? Object.fromEntries(['claude', 'codex', 'opencode'].map((a) => [a, fakeProvider(a, process.env.AGENTS_FAKE_KEPT && (() => hub.kept(a)))])) : { claude: { ...claudeProvider(), history: readHistory }, codex: codexProvider(), opencode: opencodeProvider(opencode) }, { uploads, store, bridge, apps, notify: fake ? null : phone, away: !!spaced });
  // chats copied before anyone was named for them are in use all the same
  const copied = new Set(await store?.keys().catch((e) => { console.error(`database: ${e.message}`); return []; }));
  hub.taken((key) => copied.has(key));
  if (store) { // new and changed chats are copied shortly after they go quiet
    setTimeout(() => hub.sync(), 10_000).unref();
    setInterval(() => hub.sync(), 120_000).unref();
  }
  if (DATABASE_URL) { // what is older than the organisation keeps goes once a day
    const purge = () => db.query('select homebot_audit_purge()').catch((e) => console.error(`audit: ${e.message}`));
    purge();
    setInterval(purge, 86_400_000).unref();
  }
  const workspace = createWorkspace({ hub, notices, away: !!spaced, tables: kept.tables, initial: kept.initial, owners: kept.owners, record: store?.own, first: kept.first, appOwner: (id) => owners?.of(id),
    file: stateFile,
    seed: process.env.AGENTS_SEED ?? path.join(os.homedir(), '.config/tmuxlab/projects.json') });
  // stand-ins never touch your real settings
  const pretend = fake ? path.join(path.dirname(process.env.AGENTS_STATE || os.tmpdir()), 'home') : '';
  const working = () => hub.active().map(({ chat, title }) => ({ chat, name: tasks.nameOf(chat) || workspace.view().sessions.find((s) => s.chat === chat)?.name || title }));
  const pipelines = createPipelines({ server: { project: process.env.HOMEBOT_SERVER_PIPELINE || '' }, projects: () => workspace.projects(), busy: working, apps: apps.old, notices, notify: fake ? null : phone, ...(fake ? { homebot: 'stand-in', key: 'stand-in' } : {}), ...held('pipelines.json') });
  setInterval(() => pipelines.sweep(), 60_000).unref();
  setInterval(() => pipelines.quiet().catch((e) => console.error(e.message)), 5000).unref();
  const tasks = createTasks({ workspace, hub, apps: apps.old, addWorktree: host.addWorktree, pullRequest: host.pullRequest, merged: pipelines.merged, checkBranch, notices, notify: fake ? null : phone, ...(fake ? { homebot: 'stand-in', key: 'stand-in' } : {}), ...held('tasks.json'), reach: DATABASE_URL ? mayWork(db, workspace) : null });
  setInterval(() => tasks.sweep(), 60_000).unref(); // each ticket's pull request is asked about every few minutes at most
  // stand-ins have Claude, whatever this machine has
  const helpers = fake ? undefined : createHelpers({ opencode, spaced });
  const drafts = createDrafts({ workspace, hub, tasks, helpers, ...held('workflow-drafts.json') });
  const ticketDrafts = createTicketDrafts({ workspace, hub, tasks, helpers, ...held('ticket-drafts.json') });
  if (fake) { board.tool = tasks.tool; board.workflow = drafts.tool; board.ticket = ticketDrafts.tool; board.apps = apps; board.appTool = (key, tool, args) => hub.appTool(hub.terminalId(key), tool, args); apps.old.runTask = async ({ task }) => { fakeFlow(task.startsWith('p_') ? pipelines : tasks, task).catch(() => {}); return { run: 'stand-in' }; }; } // catch: forgotten while it ran
  const appFailed = (app, text) => {
    notices.add({ kind: 'failed', title: `App failed: ${app}`, text, url: `/?app=${encodeURIComponent(app)}`, app });
    if (!fake) phone({ kind: 'failed', title: app, text, app }).catch(() => {}); // ntfy out of reach must not stop the service
  };
  if (!fake) apps.old.dropOldKey().then((found) => found && console.log('Removed the old homebot-task-key from Prefect. Change ASK_KEY now (docs/guide.md).'), () => {}); // tried again at the next start
  apps.old.watch(({ app, run }) => appFailed(app, run.message), fake ? 1000 : undefined);
  const box = fake ? apps.box : real;
  const watch = () => box.watch({ onFailed: ({ app, message }) => appFailed(app, message), onStopped: ({ app, why }) => appFailed(app, why) }, fake ? 1000 : undefined);
  // the gate: who may open which app. The stage's also knows the real containers that its gate test makes.
  const own = (id) => (box.find({ id }) ? box : real);
  const doors = fake ? { find: (q) => box.find(q) || real.find(q), address: (id) => own(id).address(id), wake: (id) => own(id).wake(id) } : box;
  const gate = createGate({ box: doors, key: AGENTS_KEY, auth, may: owners?.mayOpen });
  // health, metrics and alerts (health.js)
  const manager = managerClient();
  const prefect = process.env.PREFECT_API || 'http://127.0.0.1:4200/prefect/api';
  const config = path.join(os.homedir(), '.config', 'homebot');
  let admins = [];
  // to each administrator of the organisation the server is for; as last known while the database does not answer
  const tellAdmins = async (n) => {
    if (DATABASE_URL) {
      try {
        const [first] = await db.query('select org_id, user_id from homebot_first_owner()');
        if (first) admins = await db.as({ org: first.org_id, user: first.user_id }, async (c) => (await c.query("select m.user_id from memberships m join users u on u.id = m.user_id where m.role = 'admin' and u.removed is null")).rows.map((r) => r.user_id));
      } catch (e) { console.error(`alerts: ${e.message}`); }
    }
    for (const to of admins.length ? admins : [undefined]) notices.add({ ...n, url: '/', to });
    if (!fake) await notify(n);
  };
  const needs = (label, title, todo, run) => ({ label, title, todo, run, ready: true, strikes: 2 });
  const monitor = createMonitor({ send: tellAdmins, file: path.join(state, 'alerts.json'),
    checks: {
      ...(DATABASE_URL ? { database: needs('Database', 'The database is down', 'Start it with: docker compose up -d db', async () => { await db.query('select 1'); }) } : {}),
      manager: needs('Workspace manager', 'The workspace manager is down', 'Start it with: systemctl --user start homebot-workspaces, and check that Docker runs.', async () => { if (!(await manager('health.ready')).ok) throw problem('Docker does not answer it.'); }),
      ...(fake ? {} : { prefect: needs('Prefect', 'Prefect is down', 'Start it with: docker compose -f prefect/docker-compose.yml up -d', responds(`${prefect}/health`)) }),
      disk: { ...needs('Disk space', 'The disk is nearly full', 'Remove what is not needed, such as old files in /tmp or unused Docker images.', diskRoom([os.homedir(), os.tmpdir()])), strikes: 1 },
      // told, but the service itself works without them
      ...(fake ? {} : {
        web: { label: 'Web app', title: 'The web app is down', todo: 'Start it with: docker compose up -d reader', strikes: 2, run: responds(`http://127.0.0.1:${setting('READER_PORT') || 13000}/api/health`) },
        ...(isolated ? {} : { terminals: { label: 'Terminal server', title: 'The terminal server is down', todo: 'Start tmuxlab again on the server.', strikes: 2, run: responds(`http://${setting('TMUXLAB_UPSTREAM') || '127.0.0.1:7681'}/`, { any: true }) } }),
      }),
      backup: { label: 'Backups', title: 'Backup missed or failed', todo: 'Look at the backup’s log, then run a backup by hand.', run: lastBackup(path.join(config, 'backup-status.json')) },
      ...(DATABASE_URL ? { audit: { label: 'Audit log', title: 'The audit log check failed', todo: 'Keep the database as it is and run agents/audit-check.js to see which rows.', run: auditWhole(() => checkAudit(DATABASE_URL)) } } : {}),
      errors: { label: 'Requests', title: 'Many requests are failing', todo: 'Look at the log: journalctl --user -u homebot-agents', run: errorRate() },
      signins: { label: 'Sign-ins', title: 'Many failed sign-ins', todo: 'Look at the audit log for the addresses, and reset the password of any account being tried.', run: signInFailures() },
    },
    async numbers() {
      const { running, waiting, queued } = hub.load();
      gauge('homebot_agents', { state: 'running' }, running);
      gauge('homebot_agents', { state: 'waiting' }, waiting);
      gauge('homebot_queue_length', {}, queued);
      for (const [name, value] of Object.entries(db.stats() || {})) gauge('homebot_db_connections', { state: name }, value);
      const used = await manager('workspace.usage').catch(() => null); // the manager's own check says why not
      if (!used) return;
      for (const name of ['running', 'asleep']) gauge('homebot_workspaces', { state: name }, used[name]);
      gauge('homebot_workspace_memory_bytes', {}, used.memoryBytes);
      gauge('homebot_workspace_disk_bytes', {}, used.diskBytes);
    },
  });
  const server = createServer({ dataDir: DATABASE_URL ? state : '', backupDir: process.env.HOMEBOT_BACKUP_DIR || '', queue, monitor, spaced, isolated, hostKept, keyFile: masterKeyFile, masterKey, hub, workspace, auth, db, teams: createTeams(db), identityKey, terminals: setting('TMUXLAB_UPSTREAM') || '127.0.0.1:7681', opencode, apps, appOwners: owners, gate, helpers, ready: fake ? () => ['claude', 'codex', 'opencode'] : helpers.ready, tasks, pipelines, drafts, ticketDrafts, notices, uploads, key: AGENTS_KEY, config: fake ? createConfig({ home: pretend, run: fakeRun(pretend) }) : createConfig(), opencodeConfig: createOpencodeConfig(fake ? { home: pretend, env: {} } : {}) });
  // the days before turns were counted, once
  if (!fake) server.spend?.bringIn(() => usageHistory(3650, os.homedir(), opencode));
  if (DATABASE_URL && server.secrets) {
    server.secrets.check().then((wrong) => wrong && console.error(`secrets: ${wrong}`)).catch((e) => console.error(`secrets: ${e.message}`));
    const keeping = createAppSecrets({ store: server.secrets.own, dir: box.dir, orgOf: (id) => owners.of(id)?.org });
    server.secrets.onChange((org, s) => s.kind === 'app' && keeping.apply(s.owner));
    // every app's secrets go into the store and onto memory-backed storage, before anything looks after the apps
    for (const { id } of box.list()) {
      try { if (await keeping.start(id)) box.remount(id).catch((e) => console.error(`apps: ${id}: ${e.message}`)); }
      catch (e) { console.error(`secrets: ${id}: ${e.message}`); }
    }
    appSecrets = keeping;
    for (const { id } of box.list()) await box.rewrite(id).catch((e) => console.error(`secrets: ${id}: ${e.message}`));
  }
  if (server.data) {
    const { exports, deletions } = server.data;
    // before anyone is served: a restored backup may bring back what has since been deleted
    await exports.restarted().catch((e) => console.error(`exports: ${e.message}`));
    await deletions.run().catch((e) => console.error(`deletion: ${e.message}`));
    setInterval(() => { exports.sweep().catch((e) => console.error(`exports: ${e.message}`)); deletions.run().catch((e) => console.error(`deletion: ${e.message}`)); }, 3_600_000).unref();
    setInterval(() => deletions.apply().catch((e) => console.error(`retention: ${e.message}`)), 86_400_000).unref();
    setTimeout(() => deletions.apply().catch((e) => console.error(`retention: ${e.message}`)), 300_000).unref();
  }
  watch(); // only now: a container made again mounts the file where the store put it
  const metricsPort = Number(process.env.HOMEBOT_METRICS_PORT ?? 9464); // 0: off
  if (metricsPort) serveMetrics(metricsPort);
  setTimeout(() => monitor.tick(), 10_000).unref();
  setInterval(() => monitor.tick(), 30_000).unref();
  server.listen(port, '127.0.0.1', () => console.log(`homebot-agents on 127.0.0.1:${port}${fake ? ' (stand-in agents)' : ''}`));
  // whose account an app's question uses: its owner's, or its team's (never anyone's own); the shared key is the owner's
  const accountFor = async (app) => {
    const of = app && owners?.of(app);
    // its question runs in its creator's workspace, so that must still be someone of the app's team
    if (of?.team && isolated) {
      const [{ id: org }] = await db.query('select homebot_org_of($1) as id', [of.user]);
      const may = org && await db.as({ org, user: of.user }, async (c) => (await c.query("select homebot_admin() or exists (select 1 from homebot_teams() where team_id = $1 and role <> 'viewer') as yes", [of.team])).rows[0].yes);
      if (!may) throw fail(409, 'Whoever made this app has left its team, so it cannot ask a model. Someone in the team can make it again, or an administrator can hand it over.');
    }
    return of ? { by: of.user, ...(of.team ? { team: of.team, shared: true } : {}) } : { by: kept.first };
  };
  const stopAsk = fake ? () => {} : listenAsk({ tasks, pipelines, legacy: () => apps.ids().some(apps.isOld), apps: { keyId: (id) => box.keyId(id), notify: apps.notify, useClaude: (id) => box.useClaude(id), record: (id, report) => box.record(id, report) }, run: async (prompt, model, system, app) => helpers.ask(prompt, { model, system, timeout: 240_000, for: DATABASE_URL ? { ...await accountFor(app), app } : undefined }) });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopAsk(); hub.close(); opencode?.close(); spaced?.close();
    // what was last said is written before the service goes, if the database still answers
    Promise.race([Promise.all([kept.tables?.saved(), server.spend?.saved()]), new Promise((ok) => setTimeout(ok, 5000))]).finally(() => process.exit(0)); });
}
