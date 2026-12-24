// Reading the audit log: the screen's list and the export. Row-level security shows it to the organisation's
// administrator alone; the routes ask for the `audit` permission as well. audit.js writes it.
import { fail } from './check.js';
import { cell } from './usage-report.js';

export const MIN_DAYS = 90, MAX_DAYS = 3650;
const PAGE = 100, BATCH = 1000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const day = (v) => (/^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v) ? v : null);
const FILTERS = { // what may be asked for: how it is checked, and what it is in SQL
  person: [(v) => UUID.test(v) && v, (n) => `a.user_id = $${n}`],
  team: [(v) => UUID.test(v) && v, (n) => `a.team_id = $${n}`],
  action: [(v) => /^[a-z][a-z.-]{0,60}$/.test(v) && v, (n) => `a.action = $${n}`],
  result: [(v) => ['allowed', 'failed', 'refused'].includes(v) && v, (n) => `a.result = $${n}`],
  from: [day, (n) => `a.at >= $${n}::date::timestamp at time zone 'UTC'`], // whole days, UTC, both ends counted
  to: [day, (n) => `a.at < ($${n}::date + 1)::timestamp at time zone 'UTC'`],
};
// `whose` is filled in for a reading of somebody's chat
const ROWS = `select a.id, a.at, a.actor, a.user_id, coalesce(nullif(u.name, ''), u.email) as person, a.team_id, t.name as team,
    a.action, a.target, coalesce(nullif(w.name, ''), w.email) as whose, a.result, a.address, a.ref, a.session, a.request
  from audit a left join users u on u.id = a.user_id left join teams t on t.id = a.team_id
    left join users w on a.action = 'chat.read' and w.id = substring(a.target from 'whose=([0-9a-f-]{36})')::uuid`;
const COLUMNS = ['id', 'at', 'actor', 'user_id', 'person', 'team_id', 'team', 'action', 'target', 'whose', 'result', 'address', 'ref', 'session', 'request'];
const line = (cells) => `${cells.map(cell).join(',')}\r\n`;

// the filters asked for, checked; one that makes no sense is refused rather than left out
export function filtersOf(query) {
  const found = {};
  for (const [name, [check]] of Object.entries(FILTERS)) {
    const v = query.get(name);
    if (!v) continue;
    if (!check(v)) throw fail(400, `That ${name} filter makes no sense.`);
    found[name] = v;
  }
  return found;
}

export function createAuditLog(db) {
  // newest first, older than `before`
  async function rows(c, filters, before, limit) {
    const names = Object.keys(filters), values = names.map((n) => filters[n]);
    const where = names.map((n, i) => FILTERS[n][1](i + 1));
    if (before) { values.push(before); where.push(`a.id < $${values.length}`); }
    const found = (await c.query(`${ROWS} ${where.length ? `where ${where.join(' and ')}` : ''} order by a.id desc limit ${limit}`, values)).rows;
    return found.map((r) => ({ ...r, id: Number(r.id), at: r.at.toISOString() }));
  }
  return {
    list: (who, query) => db.as(who, async (c) => {
      const before = Number(query.get('before')) || 0;
      const found = await rows(c, filtersOf(query), before, PAGE);
      const out = { rows: found, next: found.length === PAGE ? found.at(-1).id : 0 };
      if (before) return out; // the choices came with the first page
      return { ...out,
        people: (await c.query("select id, coalesce(nullif(name, ''), email) as name from users order by 2")).rows,
        teams: (await c.query('select id, name from teams order by name')).rows,
        actions: (await c.query('select distinct action from audit order by 1')).rows.map((r) => r.action),
        days: (await c.query('select audit_days from orgs where id = $1', [who.org])).rows[0].audit_days, min: MIN_DAYS, max: MAX_DAYS };
    }),
    // handed to `write` piece by piece, so a long log is never held whole
    async export(who, filters, format, write) {
      if (format === 'csv') await write(line(COLUMNS));
      for (let before = 0; ;) {
        const found = await db.as(who, (c) => rows(c, filters, before, BATCH));
        if (found.length) await write(found.map((r) => (format === 'csv' ? line(COLUMNS.map((k) => r[k])) : `${JSON.stringify(r)}\n`)).join(''));
        if (found.length < BATCH) return;
        before = found.at(-1).id;
      }
    },
  };
}
