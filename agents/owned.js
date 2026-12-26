// The one way to owned records. Every call is for the person asking (`who`, from auth.who): their id and organisation
// are set for the transaction, so row-level security (homebot_protect) refuses what is not theirs even where a caller
// forgets to check. What is not yours is "not found", the same as what does not exist.
import { fail } from './check.js';

const FIXED = ['id', 'org_id', 'user_id', 'team_id']; // who owns a record is not changed with its fields

export const column = (name) => { if (!/^[a-z_]+$/.test(name)) throw new Error(`not a column: ${name}`); return `"${name}"`; };
// objects and lists go into jsonb columns
const value = (v) => (v && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v) ? JSON.stringify(v) : v);

export function insert(table, row) {
  const names = Object.keys(row);
  return [`insert into ${column(table)} (${names.map(column).join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')})`, names.map((n) => value(row[n]))];
}

export function createOwned(db, table, what = 'record') {
  const at = column(table);
  const none = () => fail(404, `No such ${what}.`);
  async function run(who, sql, values) {
    try { return (await db.as(who, (c) => c.query(sql, values))).rows; } catch (e) {
      // refused by row-level security, a team that is not there, or an id that cannot be one
      if ((e.code === '42501' && /row-level security/.test(e.message)) || e.code === '23503' || e.code === '22P02') throw none();
      throw e;
    }
  }
  const one = async (who, sql, values) => { const [row] = await run(who, sql, values); if (!row) throw none(); return row; };
  const get = (who, id) => one(who, `select * from ${at} where id = $1`, [id]);
  return {
    list: (who) => run(who, `select * from ${at} order by id`),
    get,
    add(who, row) {
      const [sql, values] = insert(table, { ...row, org_id: who.org, user_id: who.user });
      return one(who, `${sql} returning *`, values);
    },
    async change(who, id, fields) {
      const names = Object.keys(fields);
      const fixed = names.find((n) => FIXED.includes(n));
      if (fixed) throw new Error(`${fixed} cannot be changed`);
      if (!names.length) return get(who, id);
      return one(who, `update ${at} set ${names.map((n, i) => `${column(n)} = $${i + 2}`).join(', ')} where id = $1 returning *`, [id, ...names.map((n) => value(fields[n]))]);
    },
    async remove(who, id) { await one(who, `delete from ${at} where id = $1 returning id`, [id]); },
  };
}
