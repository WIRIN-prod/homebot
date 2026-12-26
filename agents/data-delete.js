// Deleting a person's or a team's data for good, and clearing what is older than the organisation keeps.
// A deletion waits WAIT_DAYS, in which it can be cancelled. Every one that is done is also written to a ledger outside
// the database (ids only), so that restoring an older backup deletes the same again (backup.js).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAudit } from './audit.js';
import { fail } from './check.js';
import { forgetFiles } from './forget.js';
import { removeTree } from './safe-fs.js';
import { keyId } from './secrets.js';

export const WAIT_DAYS = 7;
const DAY = 86_400_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// what is left after a deletion, and why: shown before anyone asks for one
export const STAYS = [
  'The audit log: who did what, including their sign-ins and address, for as long as the log is kept.',
  'Backups made before the deletion, until they run out. Restoring one deletes the same data again.',
  'Cost totals, without who or which chat.',
  'For a person: what they made in a team’s projects (shared chats, tickets, files there) stays with the team, under an account with no name or address.',
  'For a team: its members keep their own private chats and their own copy of its project folders.',
  'Project folders and agent transcripts on the server itself (the host workspace), apps still on Prefect, and apps deleted before this version.',
  'What was already sent elsewhere: to model providers, GitHub, mail and notifications.',
];

// days each kind is kept unless the organisation says otherwise (null: until deleted), and what may be said
export const RETENTION = {
  chats: { label: 'Chats', days: null, min: 30, max: 3650 },
  runs: { label: 'Pipeline runs', days: null, min: 7, max: 3650 },
  logs: { label: 'Pipeline step logs', days: null, min: 7, max: 3650 },
  uploads: { label: 'Uploaded files', days: null, min: 7, max: 3650 },
  usage: { label: 'Usage and cost', days: 730, min: 62, max: 3650 },
  sessions: { label: 'Ended sessions and used invitations', days: 30, min: 1, max: 3650 },
  exports: { label: 'Exports', days: 7, min: 1, max: 30 },
};
export const daysOf = (retention = {}) => Object.fromEntries(Object.entries(RETENTION).map(([k, r]) => [k, retention[k] === undefined ? r.days : retention[k]]));
export function checkDays(days) {
  const out = {};
  for (const [kind, value] of Object.entries(days || {})) {
    const r = Object.hasOwn(RETENTION, kind) && RETENTION[kind];
    if (!r || !(value === null ? kind !== 'exports' : Number.isInteger(value) && value >= r.min && value <= r.max)) throw fail(400, `Keep ${r ? `${r.label.toLowerCase()} between ${r.min} and ${r.max} days` : 'something Homebot knows about'}.`);
    out[kind] = value;
  }
  return out;
}

// ---- the ledger ----

const NAME = 'deletions.jsonl';
const mac = (key, e) => crypto.createHmac('sha256', key).update(`homebot deletion\n${e.kind}\n${e.org}\n${e.target}\n${e.at}`).digest('hex');
export function writeLedger(dirs, keys, entry) {
  const [key] = keys();
  const line = `${JSON.stringify({ ...entry, ...(key ? { key: keyId(key), mac: mac(key, entry) } : {}) })}\n`;
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    const file = path.join(dir, NAME);
    let torn = false;
    try { const text = fs.readFileSync(file, 'utf8'); torn = !!text && !text.endsWith('\n'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    fs.appendFileSync(file, `${torn ? '\n' : ''}${line}`, { mode: 0o600 });
  }
}
const parsed = (line) => { try { return JSON.parse(line); } catch { return null; } };
const signed = (e, ring) => ['person', 'team'].includes(e?.kind) && UUID.test(e.org) && UUID.test(e.target) && ring.some((key) => mac(key, e) === e.mac);
// every deletion written in these folders. A line none of the keys signed stops the reading: it may be a deletion
export function readLedger(dirs, keys) {
  const found = new Map(), ring = keys();
  for (const dir of dirs) {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, NAME), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const [i, line] of text.split('\n').entries()) {
      if (!line.trim()) continue;
      const e = parsed(line);
      if (!signed(e, ring)) throw new Error(`Line ${i + 1} of ${path.join(dir, NAME)} cannot be checked, so a deletion could be missed. ${e?.key ? `It needs the master key with id ${e.key}: put that key’s file beside the master key, ending in .old. ` : ''}If you know the line is not a deletion, remove it.`);
      found.set(`${e.kind} ${e.target}`, e);
    }
  }
  return [...found.values()];
}
// signs with the current first key what an older one signed (rotate-key.js). Lines no key knows stay as they are
export function resignLedger(dirs, keys) {
  const ring = keys();
  if (!ring.length) return;
  for (const dir of dirs) {
    const file = path.join(dir, NAME);
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    const next = text.split('\n').map((line) => {
      const e = parsed(line);
      return signed(e, ring) ? JSON.stringify({ ...e, key: keyId(ring[0]), mac: mac(ring[0], e) }) : line;
    }).join('\n');
    // shortcut: a deletion finishing in this instant is lost from the ledger; rotation is a rare, attended step
    fs.writeFileSync(`${file}.tmp`, next, { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }
}

// ---- the service's side ----

export function createDeletions({ db, workspace, hub, tasks = null, pipelines = null, drafts = null, ticketDrafts = null, notices, apps = null, owners = null, spaces, record = createAudit(db),
  uploads, webapps, home = os.homedir(), ledger = [], keys = () => [], now = Date.now }) {
  const rows = (sql, values) => db.service(async (c) => (await c.query(sql, values)).rows);
  const openKeys = () => workspace.view().sessions.map((s) => s.chat).filter(Boolean);

  // moved-aside folders of the apps that were theirs; an id is used again, so the time must fit
  async function emptyTrash(org, column, id, left) {
    const trash = path.join(webapps, '.trash');
    let names = [];
    try { names = fs.readdirSync(trash); } catch {}
    for (const app of await rows(`select id, extract(epoch from at) * 1000 as at from app_trash where org_id = $1 and ${column} = $2`, [org, id])) {
      for (const name of names) {
        const at = name.startsWith(`${app.id}-`) && Number(name.slice(app.id.length + 1));
        if (!at || Math.abs(at - app.at) >= 600_000) continue;
        try { removeTree(path.join(trash, name)); } catch (e) { left.push(`the removed app’s folder ${path.join(trash, name)}: ${e.message}`); }
      }
    }
    await rows(`delete from app_trash where org_id = $1 and ${column} = $2`, [org, id]);
  }
  async function removeApps(ids) {
    for (const id of ids) {
      if (apps.isOld(id)) continue; // Prefect's: listed in STAYS
      await apps.remove(id);
      await owners.release(id);
    }
  }
  // files of chats and uploads, wherever their owner's agents run
  // what runs in one workspace can make its files refuse to go: that is reported, and keeps nothing else from going
  async function forget(org, byUser, left) {
    for (const [user, what] of byUser) {
      try {
        if (!spaces.isolated) forgetFiles(home, uploads, what);
        else if (await spaces.exists({ org, user })) await spaces.of({ org, user }).forget(what);
      } catch (e) { left.push(`the files of ${user}: ${e.message}`); }
    }
  }
  const sweep = (org, statements) => db.service(async (c) => {
    await c.query("select set_config('homebot.org', $1, true)", [org]);
    for (const [sql, ...values] of statements) await c.query(sql, values);
  });
  // cost stays, without who and what
  const usage = (where) => `update usage set chat = '', source = 'deleted:' || id, ${where} where org_id = $1`;

  async function person(org, id) {
    const left = [];
    const who = { org, user: id };
    await owners?.adopt();
    const projects = new Set(workspace.view().projects.filter((p) => !p.team && p.by === id).map((p) => p.id));
    const chats = (await rows('select key from chats where org_id = $1 and user_id = $2 and team_id is null', [org, id])).map((r) => r.key);
    const files = (await rows('select id from uploads where org_id = $1 and user_id = $2', [org, id])).map((r) => r.id);
    const why = 'Its owner was deleted.';
    tasks?.stopFor(id, why);
    workspace.stopFor(id, why);
    pipelines?.stopFor(id);
    hub.forget(chats);
    pipelines?.purge({ projects });
    tasks?.purge({ projects, scope: id });
    drafts?.purge(id);
    ticketDrafts?.purge({ user: id, projects });
    workspace.purge({ user: id, projects, gone: chats });
    notices.remove((n) => n.by === id && !n.team);
    if (apps && owners) await removeApps(owners.privateOf(id));
    if (webapps) await emptyTrash(org, 'team_id is null and user_id', id, left);
    await spaces.drop?.(who); // their own workspace and its files
    if (!spaces.isolated) await forget(org, new Map([[id, { chats, files }]]), left);
    await workspace.saved();
    const [{ email } = {}] = await rows('select lower(email) as email from users where org_id = $1 and id = $2', [org, id]);
    await sweep(org, [
      ['delete from usage_marks where exists (select 1 from unnest($1::text[]) k where usage_marks.key like \'%\' || split_part(k, \':\', 2) || \'%\')', chats],
      ['delete from chats where org_id = $1 and user_id = $2 and team_id is null', org, id],
      [`${usage("user_id = null, project = case when team_id is null then '' else project end, ticket = case when team_id is null then '' else ticket end")} and user_id = $2`, org, id],
      ['delete from budgets where org_id = $1 and user_id = $2', org, id],
      ["delete from secrets where org_id = $1 and ((kind = 'person' and owner = $2) or name = 'two-step.' || $2)", org, id],
      ['delete from uploads where org_id = $1 and user_id = $2', org, id],
      ['delete from app_trash where org_id = $1 and user_id = $2', org, id],
      // theirs, and any of the whole organisation or a team, which hold their data too
      ["delete from exports where org_id = $1 and (user_id = $2 or target = $2 or kind <> 'person')", org, id],
      ['delete from invitations where org_id = $1 and (lower(email) = $2 or invited_by = $3)', org, email || '', id],
      ...['resets', 'auth_sessions', 'identities', 'two_step', 'recovery_codes', 'team_members'].map((t) => [`delete from ${t} where org_id = $1 and user_id = $2`, org, id]),
      // the row stays, empty: the audit log, cost totals and a team's records point at it
      ["update users set email = '', name = '', told_reads = null, seen = null where org_id = $1 and id = $2", org, id],
    ]);
    return left;
  }

  async function team(org, id) {
    const left = [];
    await owners?.adopt();
    const projects = new Set(workspace.view().projects.filter((p) => p.team === id).map((p) => p.id));
    const found = await rows('select key, user_id, work from chats where org_id = $1 and team_id = $2', [org, id]);
    const chats = found.map((r) => r.key);
    hub.forget(chats);
    pipelines?.purge({ projects });
    tasks?.purge({ projects, scope: id });
    drafts?.purge(id);
    ticketDrafts?.purge({ projects });
    workspace.purge({ team: id, projects, gone: chats });
    notices.remove((n) => n.team === id || projects.has(n.project));
    if (apps && owners) await removeApps(owners.ofTeam(id));
    if (webapps) await emptyTrash(org, 'team_id', id, left);
    for (const project of projects) await spaces.drop?.({ org }, { project, team: id });
    const byUser = new Map();
    for (const r of found) if (!r.work && r.user_id) byUser.set(r.user_id, { chats: [...byUser.get(r.user_id)?.chats || [], r.key] });
    await forget(org, byUser, left);
    await workspace.saved();
    await sweep(org, [
      ['delete from chats where org_id = $1 and team_id = $2', org, id],
      ['update chats set project_team = null, project = null where org_id = $1 and project_team = $2', org, id],
      [`${usage("team_id = null, project = '', ticket = ''")} and team_id = $2`, org, id],
      ["delete from secrets where org_id = $1 and kind = 'team' and owner = $2::text", org, id],
      ["delete from exports where org_id = $1 and (target = $2 or kind = 'org')", org, id],
      ...['projects', 'open_chats', 'schedules', 'notices', 'settings', 'tickets', 'boards', 'workflows', 'workflow_drafts', 'ticket_drafts', 'pipelines', 'pipeline_runs',
        'apps', 'app_trash', 'budgets', 'shared_defaults', 'space_rules', 'invitations', 'team_members'].map((t) => [`delete from ${t} where org_id = $1 and team_id = $2`, org, id]),
      ['delete from teams where org_id = $1 and id = $2', org, id],
    ]);
    await owners?.adopt();
    return left;
  }

  // still to be deleted: removed for good, or archived. Anything else is a deletion somebody took back another way
  const still = {
    person: "select 1 from users where org_id = $1 and id = $2 and removed is not null and not suspended and email <> ''",
    team: 'select 1 from teams where org_id = $1 and id = $2 and archived is not null',
  };
  let running = null;
  async function runDue() {
    for (const d of await rows('select * from deletions where done is null and due <= $1', [new Date(now())])) {
      try {
        // Claimed before anything is touched: from then on it cannot be cancelled or taken back, and a retry finishes it
        if (!d.started && !(await rows(still[d.kind], [d.org_id, d.target])).length) { await rows('delete from deletions where id = $1 and started is null', [d.id]); continue; }
        if (!(await rows('update deletions set started = coalesce(started, now()) where id = $1 and done is null returning id', [d.id])).length) continue; // cancelled meanwhile
        // the ledger first: once the data is gone, a retry may find nothing that says it was to be deleted
        try { writeLedger(ledger, keys, { kind: d.kind, org: d.org_id, target: d.target, at: now() }); } catch (e) {
          if (!d.started) await rows('update deletions set started = null where id = $1', [d.id]);
          throw e;
        }
        const left = await (d.kind === 'person' ? person : team)(d.org_id, d.target);
        for (const what of left) console.error(`deletion: left behind: ${what}`);
        await record({ action: 'data.purge', actor: 'server', org: d.org_id, target: `kind=${d.kind} id=${d.target}` });
        await rows('update deletions set done = now(), problem = $2 where id = $1', [d.id, left.length ? `Deleted, but some files are still there: ${left.join('; ')}`.slice(0, 300) : '']);
      } catch (e) { // tried again within the hour: each step can be done twice
        console.error(`deletion: ${e.message}`);
        await rows('update deletions set problem = $2 where id = $1', [d.id, String(e.message).slice(0, 300)]);
      }
    }
  }

  // ---- retention ----

  const settings = async (org) => {
    const [r] = await rows('select retention, retention_on from orgs where id = $1', [org]);
    return { on: !!r?.retention_on, days: daysOf(r?.retention) };
  };
  const ENDED = "(expires < $2 or seen < $2::timestamptz - interval '7 days')";
  // what is older than `days` allows; `dry`: only how many there are
  async function clear(org, days, dry) {
    const before = (kind) => (days[kind] === null ? null : new Date(now() - days[kind] * DAY));
    const found = {};
    const projects = new Set((await rows('select id from projects where org_id = $1', [org])).map((r) => r.id));
    for (const [kind, logs] of [['runs', false], ['logs', true]]) found[kind] = before(kind) && pipelines ? pipelines.clear({ projects, before: before(kind).getTime(), logs, dry }) : 0;
    // one that is open on someone's screen is in use
    const chats = before('chats') ? await rows('select key, user_id from chats where org_id = $1 and copied < $2 and key <> all($3::text[])', [org, before('chats'), openKeys()]) : [];
    const files = before('uploads') ? await rows('select id, user_id from uploads where org_id = $1 and created < $2', [org, before('uploads')]) : [];
    found.chats = chats.length;
    found.uploads = files.length;
    const count = async (kind, sql) => (before(kind) ? (await rows(sql, [org, before(kind)]))[0].n : 0);
    found.usage = await count('usage', 'select count(*)::int as n from usage where org_id = $1 and at < $2');
    found.sessions = await count('sessions', `select ((select count(*) from auth_sessions where org_id = $1 and ${ENDED})
      + (select count(*) from invitations where org_id = $1 and coalesce(used, expires) < $2) + (select count(*) from resets where org_id = $1 and coalesce(used, expires) < $2))::int as n`);
    if (dry) return found;
    const byUser = new Map(), of = (user) => byUser.get(user) || byUser.set(user, { chats: [], files: [] }).get(user);
    for (const c of chats) of(c.user_id || workspace.firstUser()).chats.push(c.key);
    for (const f of files) of(f.user_id).files.push(f.id);
    if (chats.length) {
      const keys_ = chats.map((c) => c.key);
      hub.forget(keys_);
      workspace.purge({ projects: new Set(), gone: keys_ });
      await workspace.saved();
    }
    const left = [];
    await forget(org, byUser, left);
    for (const what of left) console.error(`retention: left behind: ${what}`);
    await sweep(org, [
      ['delete from chats where org_id = $1 and key = any($2)', org, chats.map((c) => c.key)],
      ['delete from uploads where org_id = $1 and id = any($2)', org, files.map((f) => f.id)],
      ...(before('usage') ? [['delete from usage where org_id = $1 and at < $2', org, before('usage')]] : []),
      ...(before('sessions') ? [[`delete from auth_sessions where org_id = $1 and ${ENDED}`, org, before('sessions')],
        ['delete from invitations where org_id = $1 and coalesce(used, expires) < $2', org, before('sessions')],
        ['delete from resets where org_id = $1 and coalesce(used, expires) < $2', org, before('sessions')]] : []),
    ]);
    if (Object.values(found).some(Boolean)) await record({ action: 'data.clear', actor: 'server', org, target: Object.entries(found).filter(([, n]) => n).map(([k, n]) => `${k}=${n}`).join(' ') });
    return found;
  }

  const admin = async (c) => { if (!(await c.query('select homebot_admin() as ok')).rows[0].ok) throw fail(403, 'Only an administrator can do that.'); };

  return {
    // every due deletion, one run at a time
    run: () => (running ||= runDue().finally(() => { running = null; })),
    async request(who, { kind, id }) {
      if (!['person', 'team'].includes(kind) || !UUID.test(id)) throw fail(400, 'Choose whose data to delete.');
      if (!(await rows(still[kind], [who.org, id])).length) throw fail(409, kind === 'person' ? 'Remove the person first: only a removed person’s data can be deleted.' : 'Archive the team first: only an archived team’s data can be deleted.');
      await db.as(who, async (c) => {
        await admin(c);
        await c.query('insert into deletions (org_id, kind, target, requested_by, due) values ($1, $2, $3, $4, $5) on conflict (org_id, kind, target) where done is null do nothing',
          [who.org, kind, id, who.user, new Date(now() + WAIT_DAYS * DAY)]);
      });
    },
    async cancel(who, id) {
      if (!UUID.test(id)) throw fail(404, 'No such deletion.');
      await db.as(who, async (c) => {
        await admin(c);
        if (!(await c.query('delete from deletions where id = $1 and done is null and started is null', [id])).rowCount) throw fail(404, 'No such deletion: it may be under way or done already.');
      });
    },
    // what waits and what was done, and whose data could be asked for
    list: (who) => db.as(who, async (c) => {
      await admin(c);
      const all = (await c.query(`select d.id, d.kind, d.target, d.requested, d.due, d.done, d.problem, coalesce(nullif(u.name, ''), nullif(u.email, ''), t.name, '') as name
        from deletions d left join users u on d.kind = 'person' and u.id = d.target left join teams t on d.kind = 'team' and t.id = d.target order by d.requested desc limit 200`)).rows;
      const waiting = new Set(all.filter((d) => !d.done).map((d) => d.target));
      return { waitDays: WAIT_DAYS, stays: STAYS, deletions: all,
        people: (await c.query("select id, coalesce(nullif(name, ''), email) as name from users where removed is not null and not suspended and email <> '' order by 2")).rows.filter((p) => !waiting.has(p.id)),
        teams: (await c.query('select id, name from teams where archived is not null order by name')).rows.filter((t) => !waiting.has(t.id)) };
    }),
    settings,
    // what clearing with these days would remove now; nothing is touched
    preview: async (org, days) => clear(org, { ...(await settings(org)).days, ...checkDays(days) }, true),
    // daily: only where an administrator turned it on
    async apply() {
      for (const { id } of await rows('select id from orgs where retention_on')) await clear(id, (await settings(id)).days, false).catch((e) => console.error(`retention: ${e.message}`));
    },
  };
}
