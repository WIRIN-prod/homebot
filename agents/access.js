// What a person may see and change of what the service holds in memory: projects, chats, scheduled messages and
// notices. Two checks, and both must pass: the rules here, and row-level security, which says which rows are theirs.
// permissions.js says what a role may do at all; this says on whose records.
import { fail } from './check.js';
import { may, roleOf, SERVER_WIDE } from './permissions.js';
import { asStored, wellFormed } from './workspace.js';

const BOARD = (s) => !!(s.ticket || s.workflow || s.newTicket); // a chat of the board's: its team's, not one person's
const yes = () => true;
// no accounts (stand-ins and tests): there is nobody to keep anything from
export const EVERYTHING = { user: undefined, can: yes, admin: true, seeProject: yes, useProject: yes, leads: yes, canJoin: yes, ownProject: yes, mine: yes, byRank: () => false, readsOthers: () => false, seeChat: yes, writeChat: yes, seeSchedule: yes, seeNotice: yes, seeWork: yes, useWork: yes, runsWork: yes, seeBoard: yes, useBoard: yes, seeApp: yes, useApp: yes, leadsApp: yes, runsServer: true, home: true };

// every select here is under row-level security: what is listed is what is theirs
const EVERYTHING_OF = `select (select role from memberships where user_id = $1) as org,
  (select row_to_json(f) from homebot_first_owner() f) as first,
  (select json_agg(t) from homebot_teams() t) as teams,
  (select json_agg(id) from projects) as projects, (select json_agg(id) from open_chats) as sessions,
  (select json_agg(id) from schedules) as schedules, (select json_agg(id) from notices) as notices,
  (select json_agg(key) from chats) as chats,
  -- those in a project of a team this person leads, whoever's they are
  (select json_agg(c.key) from chats c join projects p on p.org_id = c.org_id and p.id = c.project and p.team_id = c.project_team
    join homebot_teams() h on h.team_id = p.team_id and h.role = 'admin') as led,
  (select json_agg(a) from (select id, team_id, user_id from apps) a) as apps,
  -- nobody else and no team: the screens leave out what only several people need
  not exists (select 1 from users where id <> $1 and removed is null) and not exists (select 1 from teams) as alone`;

// only what decides who may read one chat: every open stream asks every few seconds, and the lists above grow with the chats
const EVERYTHING_OF_ONE_CHAT = `select (select role from memberships where user_id = $1) as org,
  (select row_to_json(f) from homebot_first_owner() f) as first,
  (select json_agg(t) from homebot_teams() t) as teams,
  (select json_agg(id) from open_chats where id = $3) as sessions,
  (select json_agg(key) from chats where key = $2) as chats,
  (select json_agg(c.key) from chats c join projects p on p.org_id = c.org_id and p.id = c.project and p.team_id = c.project_team
    join homebot_teams() h on h.team_id = p.team_id and h.role = 'admin' where c.key = $2) as led`;

export function createAccess({ db, workspace, stored = () => false, saved = async () => {}, appOwners = null }) {
  // `chat`: the answer is good for reading that one chat and nothing else
  return async (who, chat = null) => {
    if (!who) return EVERYTHING;
    await saved(); // so the database holds whose each thing is, as memory does
    await appOwners?.adopt();
    // one statement, so one round trip: this is asked for every request and every open stream
    // named: planned once for each connection. Planning it took longer than running it
    const ask = chat ? { name: 'access-chat', text: EVERYTHING_OF_ONE_CHAT, values: [who.user, chat, workspace.sessionOf(chat)?.id || ''] } : { name: 'access', text: EVERYTHING_OF, values: [who.user] };
    const row = await db.as(who, async (c) => (await c.query(ask)).rows[0]);
    const found = {
      org: row.org, first: row.first, alone: row.alone,
      teams: new Map((row.teams || []).map((r) => [r.team_id, r.role])),
      ...Object.fromEntries(['projects', 'sessions', 'schedules', 'notices', 'chats', 'led'].map((k) => [k, new Set(row[k] || [])])),
      apps: new Map((row.apps || []).map((r) => [r.id, r])),
    };
    workspace.setFirst?.(found.first?.user_id); // a stand-in has no board
    return person(who.user, { ...found, owner: found.first?.user_id === who.user, home: found.first?.org_id === who.org }, workspace, stored);
  };
}

function person(user, { org, owner, home, alone, teams, projects, sessions, schedules, notices, chats, led, apps }, workspace, stored) {
  const role = roleOf({ org, teams: teams.values() }), admin = role === 'admin';
  const writes = may(role, 'chat'); // false for a viewer, whose own things from before are theirs to read
  const mine = (x) => (x.by ? x.by === user : owner); // what nobody is named for is the owner's
  const member = (team) => teams.has(team);
  const works = (team) => member(team) && teams.get(team) !== 'viewer';
  const ofProject = (p) => (p.team ? member(p.team) : mine(p));
  const shared = (x) => !!x.team && (admin || member(x.team));
  const me = {
    user, role, admin, mine, owner, home, alone,
    can: (permission) => may(role, permission) && (home || !SERVER_WIDE.includes(permission)),
    // the server's own things that are nobody's in particular (Prefect): the first organisation's administrators
    runsServer: home && admin,
    // an app: the database lists those of their own and their teams'. One Prefect still runs (no row) is the server's
    seeApp: (id) => apps.has(id),
    useApp: (id) => { const a = apps.get(id); return writes && !!a && (admin || (a.team_id ? works(a.team_id) : a.user_id === user)); },
    leadsApp: (id) => { const a = apps.get(id); return writes && !!a && (admin || (a.team_id ? me.leads(a.team_id) : a.user_id === user)); },
    // a table that could not be written yet hides the record rather than shows it
    seeProject: (p) => projects.has(p.id) && (admin || ofProject(p)),
    useProject: (p) => writes && me.seeProject(p) && (admin || (p.team ? works(p.team) : mine(p))),
    leads: (team) => admin || teams.get(team) === 'admin',
    canJoin: (team) => admin || works(team),
    // theirs, or a team's they work in: what a chat of theirs may be filed under. Rank alone does not count
    ownProject: (p) => writes && (p.team ? works(p.team) : mine(p)),
    // `s`: an open chat; `key`: a chat, open or not
    seeChat(key, s = workspace.sessionOf(key)) {
      if (s?.id && !sessions.has(s.id)) return false;
      if (key && stored(key) && !chats.has(key)) return false;
      const it = s || workspace.chatOwner(key);
      return mine(it) || shared(it);
    },
    // another's chat that is not shared with them, open to them read-only by rank: the organisation's
    // administrator any, a team's those in its projects. Nothing but reading asks this (server.js).
    readsOthers(key) {
      // one the database has no copy of is known only to this server's files, which are the first organisation's
      return may(role, 'chats.others') && (led.has(key) || (org === 'admin' && (chats.has(key) || (home && !stored(key)))));
    },
    // another's chat that only their rank shows them: each such reading is recorded
    byRank(key, s = workspace.sessionOf(key)) {
      const it = s || workspace.chatOwner(key);
      return !mine(it) && !(it.team && member(it.team));
    },
    // your own; a ticket's chats also those who work in its team. Nobody writes in another's chat
    writeChat(key, s = workspace.sessionOf(key)) {
      if (!writes || !me.seeChat(key, s)) return false;
      const it = s || workspace.chatOwner(key);
      return mine(it) || (!!s && BOARD(s) && !!s.team && (admin || works(s.team)));
    },
    seeSchedule: (sc) => schedules.has(sc.id) && mine(sc),
    // for the person it is for: an administrator is not sent other people's
    seeNotice: (n) => notices.has(String(n.id)) && ofProject(n),
    // a ticket or a run, by its project; without one it is the owner's
    seeWork(id) {
      const p = workspace.projects().find((x) => x.id === id);
      return p ? me.seeProject(p) : owner;
    },
    useWork(id) {
      const p = workspace.projects().find((x) => x.id === id);
      return p ? me.useProject(p) : writes && owner;
    },
    // what a merge and a deploy are set to do: for whose project it is, or who leads its team
    runsWork(id) {
      const p = workspace.projects().find((x) => x.id === id);
      return p ? writes && me.seeProject(p) && (p.team ? me.leads(p.team) : admin || mine(p)) : writes && owner;
    },
    // a board, by its scope (workspace.boardOf). The boards are the first organisation's, but for your own.
    seeBoard: (scope) => (scope !== '' && scope === user) || (home && (admin || (scope === '' ? owner : member(scope)))),
    useBoard: (scope) => writes && ((scope !== '' && scope === user) || (home && (admin || (scope === '' ? owner : works(scope))))),
  };
  return me;
}

// Work goes on as whoever it was started for, as they stand now. `user`: nobody named is the first owner, and until
// there is an account there is nobody to keep anything from. null: they may no longer use Homebot.
export const actingAs = (db, access) => async (user) => {
  const by = user || (await db.query('select user_id from homebot_first_owner()'))[0]?.user_id;
  if (!by) return EVERYTHING;
  const [{ id: org }] = await db.query('select homebot_org_of($1) as id', [by]);
  return org ? access({ org, user: by }) : null;
};

// may this person still work in that project: asked before a run goes on as whoever started it
export const mayWork = (db, workspace) => async (user, project) => {
  await workspace.saved();
  return (await db.query('select homebot_may_work($1, $2) as ok', [user, project]))[0].ok;
};

// ntfy is one topic, the owner's: what is another person's is not sent there (their page and Android notices reach them)
export function ownersOnly(send, { workspace, owner, appOwner = () => undefined }) {
  return async (n) => {
    const by = n.app ? appOwner(n.app)?.user : n.chat ? workspace.chatOwner(n.chat).by : workspace.projects().find((p) => p.id === n.project)?.by;
    return (!by || by === await owner()) && send(n);
  };
}

// The page saves its whole list of projects. Its list is only what this person sees: the others stay as they were.
export function mergeProjects(me, old, list) {
  if (!Array.isArray(list) || !list.every(wellFormed)) return list; // refused with its own words
  if (me === EVERYTHING) return list;
  const plain = (p) => JSON.stringify(asStored(p)); // every field, in the form it is kept
  const mayChange = (p) => { if (!me.useProject(p)) throw fail(403, `You may not change the project ${p.label}.`); };
  const next = list.map((p) => {
    const was = old.find((o) => o.id === p?.id);
    if (was && !me.seeProject(was)) throw fail(409, 'That project id is taken. Give it another name.');
    const team = p?.team === undefined ? was?.team : p.team || undefined;
    const made = { ...p, by: was ? was.by : me.user, team, commands: was?.commands };
    if (was && plain(was) !== plain(made)) mayChange(was);
    if (team !== was?.team) {
      // who sees a project is for whoever it belongs to, or who leads its team
      if (was && !(was.team ? me.leads(was.team) : me.mine(was))) throw fail(403, `You may not change who sees ${was.label}.`);
      if (team && !me.canJoin(team)) throw fail(400, 'No such team.');
    }
    return made;
  });
  const kept = new Set(list.map((p) => p?.id));
  for (const was of old) if (!kept.has(was.id) && me.seeProject(was)) {
    mayChange(was);
    // its stored secrets go with it
    if (was.team && !me.leads(was.team)) throw fail(403, `Only a team administrator can remove ${was.label}.`);
  }
  return [...next, ...old.filter((p) => !kept.has(p.id) && !me.seeProject(p))];
}
