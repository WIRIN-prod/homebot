// The service works from memory and keeps it in Postgres: each change is written shortly after, one after another.
// Until there is an account to own them, records stay in the JSON file; then mover.js takes it in, once.
import fs from 'node:fs';
import path from 'node:path';
import { FILES, moveIn, rowOf } from './mover.js';

export function createTables(db, dir) {
  const written = new Map(); // table -> id -> what was last written
  let chain = Promise.resolve();
  const then = (work) => (chain = chain.then(work).catch((e) => console.error(`database: ${e.message}`)));
  const owner = async () => (await db.query('select * from homebot_first_owner()'))[0]?.user_id;
  const known = (table, rows) => written.set(table, new Map(rows.map((r) => [r.id, JSON.stringify(r)])));

  async function read(table) {
    const found = await db.service(async (c) => (await c.query(`select id, pos, body from ${table} order by pos`)).rows);
    known(table, found.map((r) => rowOf(r.body, Number(r.pos), r.id)));
    return found.map((r) => r.body);
  }
  async function write(table, rows) {
    const nobody = await owner();
    if (!nobody) return;
    const was = written.get(table) || new Map(), now = new Map(rows.map((r) => [r.id, JSON.stringify(r)]));
    const changed = rows.filter((r) => was.get(r.id) !== now.get(r.id)), gone = [...was.keys()].filter((id) => !now.has(id));
    if (changed.length || gone.length) {
      await db.service(async (c) => {
        if (gone.length) await c.query(`delete from ${table} where id = any($1)`, [gone]);
        for (const r of changed) {
          await c.query(`insert into ${table} (id, user_id, team_id, pos, body) values ($1, $2, $3, $4, $5)
            on conflict (org_id, id) do update set user_id = $2, team_id = $3, pos = $4, body = $5`, [r.id, r.user_id || nobody, r.team_id || null, r.pos, JSON.stringify(r.body)]);
        }
      });
    }
    written.set(table, now);
  }
  // a copy as it is now: what is in memory goes on changing while this waits its turn
  const put = (table, rows) => { const copy = structuredClone(rows); return then(() => write(table, copy)); };

  let moved = false;
  async function load(file) {
    if (!await moveIn(db, dir, FILES)) return null;
    const [projects, sessions, schedules, settings] = [await read('projects'), await read('open_chats'), await read('schedules'), await read('settings')];
    moved = true;
    return { projects, sessions, schedules, ...(settings[0] ? { limits: settings[0] } : {}) };
  }

  return {
    owner,
    // the workspace's records, or null while they are still only in the file
    load,
    save(state, writeFile) {
      const parts = () => Object.entries(FILES.find((f) => f.name === 'workspace.json').rows(state));
      if (moved) { for (const [table, rows] of parts()) put(table, rows); return; }
      writeFile(); // the file just written is what is taken in
      // and what changed while that was going on is written after it
      then(async () => { if (!moved && !await load()) return; for (const [table, rows] of parts()) await write(table, structuredClone(rows)); });
    },
    notices: async () => read('notices'),
    keepNotices: (list) => { put('notices', list.map((n) => rowOf(n, n.id))); },
    // until everything said so far is written
    saved: () => chain,
  };
}
