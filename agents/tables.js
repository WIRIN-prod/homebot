// The service works from memory and keeps it in Postgres: each change is written shortly after, one after another.
// Until there is an account to own them, records stay in the JSON file; then mover.js takes it in, once.
import fs from 'node:fs';
import path from 'node:path';
import { FILES, moveIn, rowOf } from './mover.js';

export function createTables(db, dir) {
  const written = new Map(); // table -> id -> what was last written
  // Two queues. A permission check waits for whose things are (workspace.json), so that is never behind the board's
  // files, which are slow and which it does not read. Those are written only once what they are filed under is.
  let chain = Promise.resolve(), rest = Promise.resolve();
  const lost = (e) => console.error(`database: ${e.message}`);
  const then = (name, work) => (name === 'workspace.json' ? (chain = chain.then(work).catch(lost)) : (rest = rest.then(() => ownedAt).then(work).catch(lost)));
  const owner = async () => (await db.query('select * from homebot_first_owner()'))[0]?.user_id;
  const known = (table, rows) => written.set(table, new Map(rows.map((r) => [r.id, JSON.stringify(r)])));

  async function read(table) {
    const found = await db.service(async (c) => (await c.query(`select id, pos, body from ${table} order by pos`)).rows);
    known(table, found.map((r) => rowOf(r.body, Number(r.pos), r.id)));
    return found.map((r) => r.body);
  }
  async function write(table, rows) {
    const was = written.get(table) || new Map(), now = new Map(rows.map((r) => [r.id, JSON.stringify(r)]));
    const changed = rows.filter((r) => was.get(r.id) !== now.get(r.id)), gone = [...was.keys()].filter((id) => !now.has(id));
    if (!changed.length && !gone.length) return;
    const done = await db.serviceKept(async (c) => {
      const { rows: [first] } = await c.query('select user_id from homebot_first_owner()');
      if (!first) return false; // nobody to own it yet
      if (gone.length) await c.query(`delete from ${table} where id = any($1)`, [gone]);
      for (const r of changed) {
        await c.query(`insert into ${table} (id, user_id, team_id, pos, body) values ($1, $2, $3, $4, $5)
          on conflict (org_id, id) do update set user_id = $2, team_id = $3, pos = $4, body = $5`, [r.id, r.user_id || first.user_id, r.team_id || null, r.pos, JSON.stringify(r.body)]);
      }
      return true;
    });
    if (done) written.set(table, now);
  }
  // by file name: which the tables hold now, and what was last said for each
  const moved = new Set(), latest = new Map();
  let filed = ''; // who the projects belonged to when the rest was last filed under them
  // whose each project, open chat and schedule is, as last said, and the write that carries it
  let whose = '', ownedAt = Promise.resolve();
  const fileOf = (name) => FILES.find((f) => f.name === name);
  // who each project is filed under, as that table was last written
  const projects = () => new Map([...written.get('projects') || []].map(([id, r]) => [id, JSON.parse(r)]));
  const writeAll = async (name, state) => { for (const [table, rows] of Object.entries(fileOf(name).rows(state, projects()))) await write(table, rows); };

  // what the file holds, from the tables; undefined while there is nobody to own it
  async function load(name) {
    const file = fileOf(name);
    if (!await moveIn(db, dir, [file])) return undefined;
    const tables = {};
    for (const table of file.tables) tables[table] = await read(table);
    moved.add(name);
    const rows = Object.fromEntries(Object.entries(tables).map(([table, bodies]) => [table, bodies.map((body, pos) => ({ pos, body }))]));
    return file.json(rows);
  }
  // One write waits for each file at most, and takes its copy when its turn comes, so it holds every change made
  // meanwhile. One write for each change fell behind, and every permission check waits for what is still to be written.
  const due = new Set();
  const rewrite = (name) => {
    if (due.has(name)) return;
    due.add(name);
    then(name, () => { due.delete(name); return writeAll(name, structuredClone(latest.get(name))); });
  };

  function save(name, state, writeFile) {
    latest.set(name, state);
    if (moved.has(name)) rewrite(name);
    else {
      writeFile(); // the file just written is what is taken in
      // and what changed while that was going on is written after it
      then(name, async () => { if (!moved.has(name)) await load(name); if (moved.has(name)) await writeAll(name, structuredClone(state)); });
    }
    if (name !== 'workspace.json') return;
    const whom = JSON.stringify([state.projects, state.sessions, state.schedules || []].map((list) => list.map((x) => [x.id, x.by, x.team, x.project])));
    if (whom !== whose) { whose = whom; ownedAt = chain; }
    // what is filed under a project follows it
    const owners = JSON.stringify(state.projects.map((p) => [p.id, p.by, p.team]));
    if (owners === filed) return;
    filed = owners;
    for (const other of latest.keys()) if (other !== name && moved.has(other)) rewrite(other);
  }

  // Notices have a queue of their own, as nothing is filed under them, and are combined as the files are: a write for
  // each, behind the big files, kept every permission check waiting.
  let notices = null, noticed = Promise.resolve();
  const keepNotices = (list) => {
    const queued = notices;
    notices = list;
    if (queued) return;
    noticed = noticed.then(() => { const rows = structuredClone(notices.map((n) => rowOf(n, n.id))); notices = null; return write('notices', rows); }).catch(lost);
  };

  return {
    owner,
    load,
    holds: (name) => moved.has(name),
    // how one module of the service keeps its state
    keeper: (name) => (state, writeFile) => save(name, state, writeFile),
    notices: async () => read('notices'),
    keepNotices,
    // until everything said so far is written
    saved: () => Promise.all([chain, rest, noticed]),
    // what every permission check asks the database about: whose each thing is
    filed: () => ownedAt,
    // what listing notices asks too: which there are. Not in `filed`: sending a message waited for these writes
    noticed: () => noticed,
  };
}
