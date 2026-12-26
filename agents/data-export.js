// Everything held about one person, one team or the organisation, as a .tar.gz of JSON lines and files. Made in the
// background, kept for as many days as the organisation says, downloaded only by who asked. Secrets are named, never
// included.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { LEFT_OUT } from './archive.js';
import { createAudit, targetOf } from './audit.js';
import { fail } from './check.js';
import { daysOf } from './data-delete.js';
import { copyOwn } from './safe-fs.js';

// What a workspace may send into an export: no more than its files may hold, with some over, and never into the last of
// this server's disk. The workspace says how much there is, so it is counted here.
const SPARE = 2 * 2 ** 30;
export function intoFile(fd, most, free) {
  let size = 0;
  return (part) => {
    if ((size += part.length) > most) throw fail(507, 'The workspace sent more than its files may hold.');
    if (free() - part.length < SPARE) throw fail(507, 'This server’s disk is too full for the export.');
    fs.writeSync(fd, part);
  };
}
// the most one export is built from, and how many of one person's are kept
const MOST = 50 * 2 ** 30;
const KEPT = 3;
// an app's keys stay on the server, wherever they lie but in its own data
const KEYS = new Set(['control.json', 'ask.json']);
export const leftOut = (rel, name) => ['secrets.json', '.env', 'node_modules'].includes(name) || rel === '.tests' || (KEYS.has(name) && !/^(data|copies)\//.test(rel));
// a team's things are in a person's export only while they are in the team
const MINE = 'user_id = $2 and (team_id is null or team_id in (select team_id from team_members where org_id = $1 and user_id = $2))';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const RECORDS = ['projects', 'open_chats', 'schedules', 'notices', 'settings', 'tickets', 'boards', 'workflows', 'workflow_drafts', 'ticket_drafts', 'pipelines', 'pipeline_runs'];
const SECRET = 'select kind, owner, name, created, updated, used from secrets where org_id = $1'; // never the value or its key

// per table: what of it is in an export of each kind. $1 the organisation, $2 the person or team
const owned = (column) => `select * from ${column} where org_id = $1`;
const TABLES = {
  organisation: { org: 'select id, name, created, audit_days, retention, retention_on from orgs where id = $1' },
  users: { person: 'select id, email, name, created, removed, suspended, seen from users where org_id = $1 and id = $2', team: 'select u.id, u.email, u.name from users u join team_members m on m.user_id = u.id where m.org_id = $1 and m.team_id = $2', org: 'select id, email, name, created, removed, suspended, seen from users where org_id = $1' },
  memberships: { person: `${owned('memberships')} and user_id = $2`, org: owned('memberships') },
  teams: { person: 'select t.* from teams t join team_members m on m.team_id = t.id where m.org_id = $1 and m.user_id = $2', team: `${owned('teams')} and id = $2`, org: owned('teams') },
  team_members: { person: `${owned('team_members')} and user_id = $2`, team: `${owned('team_members')} and team_id = $2`, org: owned('team_members') },
  sign_in_methods: { person: 'select provider, subject, created from identities where org_id = $1 and user_id = $2', org: 'select user_id, provider, subject, created from identities where org_id = $1' },
  sessions: { person: 'select id, created, seen, expires, address, agent from auth_sessions where org_id = $1 and user_id = $2', org: 'select id, user_id, created, seen, expires, address, agent from auth_sessions where org_id = $1' },
  invitations: { person: "select id, email, role, created, expires, used from invitations where org_id = $1 and (invited_by = $2 or lower(email) = (select lower(email) from users where id = $2))", team: 'select id, email, role, team_role, created, expires, used from invitations where org_id = $1 and team_id = $2', org: 'select id, email, role, team_id, team_role, invited_by, created, expires, used from invitations where org_id = $1' },
  ...Object.fromEntries(RECORDS.map((t) => [t, { person: `${owned(t)} and ${MINE} order by pos`, team: `${owned(t)} and team_id = $2 order by pos`, org: `${owned(t)} order by pos` }])),
  apps: { person: `${owned('apps')} and ${MINE}`, team: `${owned('apps')} and team_id = $2`, org: owned('apps') },
  uploads: { person: `${owned('uploads')} and ${MINE}`, team: `${owned('uploads')} and team_id = $2`, org: owned('uploads') },
  secret_names: { person: `${SECRET} and kind = 'person' and owner = $2`, team: `${SECRET} and ((kind = 'team' and owner = $2) or (kind = 'project' and owner in (select id from projects where team_id = $2::uuid)) or (kind = 'app' and owner in (select id from apps where team_id = $2::uuid)))`, org: SECRET },
  usage: { person: `${owned('usage')} and user_id = $2 order by id`, team: `${owned('usage')} and team_id = $2 order by id`, org: `${owned('usage')} order by id` },
  budgets: { person: `${owned('budgets')} and user_id = $2`, team: `${owned('budgets')} and team_id = $2`, org: owned('budgets') },
  shared_defaults: { team: `${owned('shared_defaults')} and team_id = $2`, org: owned('shared_defaults') },
  space_rules: { team: `${owned('space_rules')} and team_id = $2`, org: owned('space_rules') },
  audit: { person: 'select id, at, actor, user_id, team_id, action, target, result, address from audit where org_id = $1 and user_id = $2 order by id', team: 'select id, at, actor, user_id, team_id, action, target, result, address from audit where org_id = $1 and team_id = $2 order by id', org: 'select id, at, actor, user_id, team_id, action, target, result, address from audit where org_id = $1 order by id' },
};
const CHATS = { person: MINE, team: 'team_id = $2', org: 'true' };

const readme = (kind, id, missing) => `# Homebot export

Made ${new Date().toISOString()}. Holds: ${kind === 'org' ? 'the whole organisation' : `one ${kind}, id ${id}`}.

A gzipped tar. Text is UTF-8. A \`.jsonl\` file has one JSON object on each line, one line for each stored record,
with the database's column names; times are ISO 8601, ids are UUIDs.

- \`data/<table>.jsonl\`: the records. In the board, pipeline and open-chat files, \`body\` is the record as Homebot keeps it.
- \`data/chats.jsonl\` and \`data/items.jsonl\`: chats, and their messages and tool calls in order (\`chat\` is the chat's \`key\`, then \`seq\`).
- \`data/secret_names.jsonl\`: which secrets there are. Their values are never exported, nor are passwords, sign-in tokens or keys.
- \`uploads/\`: uploaded files. \`apps/<id>/\`: an app's code, data and settings, without its secrets.
- \`workspaces/<name>.tar.gz\`: a workspace's home folder. ${LEFT_OUT}
${missing.length ? `\n**Not included:** ${missing.join('; ')}.\n` : ''}`;

const tar = (from, to) => new Promise((resolve, reject) => {
  const child = spawn('tar', ['-C', from, '-czf', to, '.'], { stdio: 'ignore' });
  child.on('error', reject).on('close', (code) => (code === 0 ? resolve() : reject(new Error('The export could not be packed.'))));
});

export function createExports({ db, dir, spaces, uploads, webapps, record = createAudit(db), now = Date.now }) {
  const rows = (sql, values) => db.service(async (c) => (await c.query(sql, values)).rows);
  const fileOf = (id) => path.join(dir, `${id}.tar.gz`);
  let chain = Promise.resolve();

  async function collect(x, into) {
    const { org_id: org, kind, target } = x, missing = [];
    let room = MOST;
    const free = () => { const s = fs.statfsSync(into); return s.bavail * s.bsize; };
    // a file's pieces, counted against the export's room and the disk's
    const counted = (fd, most = room) => {
      const put = intoFile(fd, Math.min(most, room), free);
      return (part) => { put(part); room -= part.length; };
    };
    const write = (name, list) => fs.appendFileSync(path.join(into, 'data', `${name}.jsonl`), list.map((r) => `${JSON.stringify(r)}\n`).join(''), { mode: 0o600 });
    fs.mkdirSync(path.join(into, 'data'), { recursive: true, mode: 0o700 });
    for (const [name, of] of Object.entries(TABLES)) {
      const sql = of[kind] || (name === 'organisation' && of.org);
      if (sql) write(name, await rows(sql, sql.includes('$2') ? [org, target] : [org]));
    }
    const chats = await rows(`select * from chats where org_id = $1 and ${CHATS[kind]} order by created`, kind === 'org' ? [org] : [org, target]);
    write('chats', chats);
    for (const chat of chats) {
      // an export of another's words is a reading of them, recorded as one
      if (chat.user_id !== x.user_id) await record({ action: 'chat.read', target: targetOf({ chat: chat.key, whose: chat.user_id || '', via: 'export' }), user: x.user_id, org, team: chat.team_id || chat.project_team });
      write('items', await rows('select * from items where chat = $1 order by seq', [chat.key]));
    }

    const files = await rows(`select id from uploads where org_id = $1 and ${kind === 'org' ? 'true' : `${CHATS[kind]}`}`, kind === 'org' ? [org] : [org, target]);
    fs.mkdirSync(path.join(into, 'uploads'), { mode: 0o700 });
    if (!spaces.isolated) for (const f of files) { try { fs.copyFileSync(path.join(uploads, f.id), path.join(into, 'uploads', f.id)); } catch { missing.push(`the upload ${f.id}, which is gone`); } }

    for (const app of await rows(`select id from apps where org_id = $1 and ${kind === 'org' ? 'true' : `${CHATS[kind]}`}`, kind === 'org' ? [org] : [org, target])) {
      const from = path.join(webapps, app.id);
      if (!fs.existsSync(from)) { missing.push(`the app ${app.id}, which is still on Prefect or gone`); continue; }
      const to = path.join(into, 'apps', app.id), unread = [];
      try {
        await copyOwn(from, to, { skip: leftOut, write: counted, left: (rel) => unread.push(rel) });
      } catch (e) { console.error(`export: ${e.message}`); missing.push(`part of the app ${app.id}: ${e.message}`); }
      if (unread.length) missing.push(`${unread.length} file(s) of the app ${app.id} that could not be read`);
      // the webhook token starts the app without signing in
      try {
        const manifest = path.join(to, 'app.json');
        if (fs.lstatSync(manifest).isFile()) {
          let kept;
          try { const { hook, ...rest } = JSON.parse(fs.readFileSync(manifest, 'utf8')); kept = rest; } catch { kept = {}; }
          fs.writeFileSync(manifest, `${JSON.stringify(kept, null, 2)}\n`);
        }
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }

    if (spaces.isolated) {
      const people = kind === 'person' ? [{ id: target }] : kind === 'org' ? await rows("select id from users where org_id = $1 and email <> ''", [org]) : [];
      const projects = kind === 'person' ? [] : await rows(`select id, team_id from projects where org_id = $1 and team_id ${kind === 'team' ? '= $2' : 'is not null'}`, kind === 'team' ? [org, target] : [org]);
      const spots = [...people.map((p) => [`person-${p.id}`, { org, user: p.id }, null]), ...projects.map((p) => [`project-${p.id}`, { org, user: x.user_id }, { project: p.id, team: p.team_id }])];
      fs.mkdirSync(path.join(into, 'workspaces'), { mode: 0o700 });
      for (const [name, who, team] of spots) {
        const file = path.join(into, 'workspaces', `${name}.tar.gz`);
        try {
          if (!await spaces.exists(who, team)) continue;
          const space = spaces.of(who, team), most = (await space.diskLimit?.() ?? 10 * 2 ** 30) + 2 ** 30;
          const fd = fs.openSync(file, 'w', 0o600);
          try { await space.archive(counted(fd, most)); } finally { fs.closeSync(fd); }
        } catch (e) { fs.rmSync(file, { force: true }); console.error(`export: ${e.message}`); missing.push(`the workspace ${name}: ${e.message}`); }
      }
    }
    fs.writeFileSync(path.join(into, 'README.md'), readme(kind, target, missing), { mode: 0o600 });
    return missing;
  }

  async function drop(x) {
    const old = await rows(`delete from exports where org_id = $1 and user_id = $2 and id <> $3 and state <> 'queued' and ((kind = $4 and target = $5)
      or id not in (select id from exports where org_id = $1 and user_id = $2 and state = 'ready' order by created desc limit ${KEPT})) returning id`,
    [x.org_id, x.user_id, x.id, x.kind, x.target]);
    for (const { id } of old) fs.rmSync(fileOf(id), { force: true });
  }

  async function build(x) {
    const into = path.join(dir, `${x.id}.tmp`);
    try {
      fs.mkdirSync(into, { recursive: true, mode: 0o700 });
      const missing = await collect(x, into);
      fs.writeFileSync(fileOf(x.id), '', { mode: 0o600 }); // tar keeps the mode of a file that is there
      await tar(into, fileOf(x.id));
      const [org] = await rows('select retention from orgs where id = $1', [x.org_id]);
      const done = await rows("update exports set state = 'ready', size = $2, problem = $3, expires = $4 where id = $1 returning id",
        [x.id, fs.statSync(fileOf(x.id)).size, missing.length ? `Some things are missing; README.md in the export says which.` : '', new Date(now() + daysOf(org.retention).exports * 86_400_000)]);
      if (!done.length) fs.rmSync(fileOf(x.id), { force: true }); // deleted while it was made
      // the same thing made before is replaced, and only the newest few of anyone's are kept
      else await drop(x);
    } catch (e) {
      console.error(`export: ${e.message}`);
      fs.rmSync(fileOf(x.id), { force: true });
      await rows("update exports set state = 'failed', problem = $2 where id = $1", [x.id, 'The export could not be made. Ask again; the service’s log says why.']).catch(() => {});
    } finally { fs.rmSync(into, { recursive: true, force: true }); }
  }

  return {
    // `who` may only be asked about what the caller has checked (server.js): their own data, or anyone's for an administrator
    async request(who, { kind, id }) {
      if (!['person', 'team', 'org'].includes(kind)) throw fail(400, 'Choose what to export.');
      const target = kind === 'org' ? who.org : kind === 'person' ? id || who.user : id;
      if (!UUID.test(target)) throw fail(400, 'Choose what to export.');
      const there = { person: "select 1 from users where org_id = $1 and id = $2 and email <> ''", team: 'select 1 from teams where org_id = $1 and id = $2', org: 'select 1 from orgs where id = $1 and id = $2' };
      if (!(await rows(there[kind], [who.org, target])).length) throw fail(404, `No such ${kind}.`);
      // the index on queued ones lets one through, however many ask at once
      const x = await db.as(who, async (c) => (await c.query('insert into exports (org_id, user_id, kind, target) values ($1, $2, $3, $4) returning *', [who.org, who.user, kind, target])).rows[0])
        .catch((e) => { throw e.code === '23505' ? fail(409, 'An export of yours is still being made.') : e; });
      chain = chain.then(() => build(x));
      return x.id;
    },
    // until everything asked for so far is made
    idle: () => chain,
    list: (who) => db.as(who, async (c) => (await c.query(`select e.id, e.kind, e.target, e.state, e.size::float8 as size, e.problem, e.created, e.expires,
      coalesce(nullif(u.name, ''), nullif(u.email, ''), t.name, '') as name from exports e left join users u on e.kind = 'person' and u.id = e.target left join teams t on e.kind = 'team' and t.id = e.target
      where e.expires is null or e.expires > now() order by e.created desc limit 50`)).rows),
    // the file, for who asked and while it lasts
    async file(who, id) {
      const [x] = UUID.test(id) ? await db.as(who, async (c) => (await c.query("select * from exports where id = $1 and state = 'ready' and expires > $2", [id, new Date(now())])).rows) : [];
      if (!x || !fs.existsSync(fileOf(x.id))) throw fail(404, 'That export is not there any more.');
      return { kind: x.kind, target: x.target, file: fileOf(x.id), size: Number(x.size), name: `homebot-${x.kind}-${x.created.toISOString().slice(0, 10)}.tar.gz` };
    },
    // at the service's start: what was half made is made again by asking again
    async restarted() {
      await rows("update exports set state = 'failed', problem = 'The service restarted while this was being made. Ask again.' where state = 'queued'");
      for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (name.endsWith('.tmp')) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    },
    // files past their time, and files whose record is gone (deleted data)
    async sweep() {
      await rows('delete from exports where expires <= $1', [new Date(now())]);
      const kept = new Set((await rows('select id from exports')).map((r) => r.id));
      for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (!kept.has(name.split('.')[0])) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    },
  };
}
