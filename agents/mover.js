// Takes today's JSON files into tables, once each, and can write them back. The original is left as it was, with a
// dated copy beside it. What was there belongs to the organisation's first administrator.
import fs from 'node:fs';
import path from 'node:path';
import { column, insert } from './owned.js';

// Each file: { name: 'tasks.json', rows(json) -> { table: [row] }, json({ table: [row] }) -> json }.
// A row has an id and may have a team_id. `rows` must name every table, empty or not, or writing back misses it.
// The tables are listed parents first. Tickets 4.2 to 4.4 add theirs here.
export const FILES = [];

const keep = (file) => {
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.${new Date().toISOString().replace(/:/g, '-')}.bak`, fs.constants.COPYFILE_EXCL);
};
async function firstOwner(db) {
  const [found] = await db.query('select * from homebot_first_owner()');
  return found ? { org: found.org_id, user: found.user_id } : null;
}

// false while there is nobody to own anything yet: run it again once there is
export async function moveIn(db, dir, files = FILES) {
  const who = await firstOwner(db);
  if (!who) return false;
  for (const file of files) {
    const at = path.join(dir, file.name);
    if (!fs.existsSync(at)) continue;
    let tables;
    try { tables = file.rows(JSON.parse(fs.readFileSync(at, 'utf8'))); } catch (e) { throw new Error(`${file.name} cannot be read: ${e.message}`); }
    await db.as(who, async (c) => { // all of a file or none of it
      if (!(await c.query('insert into moved_files (org_id, name) values ($1, $2) on conflict do nothing', [who.org, file.name])).rowCount) return;
      keep(at);
      for (const [table, rows] of Object.entries(tables)) {
        for (const row of rows) {
          const [sql, values] = insert(table, { ...row, org_id: who.org, user_id: who.user });
          await c.query(`${sql} on conflict do nothing`, values);
        }
      }
    });
  }
  return true;
}

// The way back: the files as the version before reads them, from what the tables hold now.
export async function moveBack(db, dir, files = FILES) {
  const who = await firstOwner(db);
  if (!who) return false;
  for (const file of files) {
    const at = path.join(dir, file.name);
    await db.as(who, async (c) => {
      if (!(await c.query('delete from moved_files where name = $1', [file.name])).rowCount) return;
      const tables = {};
      for (const table of Object.keys(file.rows(JSON.parse(fs.readFileSync(at, 'utf8'))))) tables[table] = (await c.query(`select * from ${column(table)}`)).rows;
      const text = `${JSON.stringify(file.json(tables), null, 2)}\n`;
      keep(at);
      fs.writeFileSync(`${at}.tmp`, text, { mode: 0o600 });
      fs.renameSync(`${at}.tmp`, at);
    });
  }
  return true;
}
