// What the cost screens read: usage as the person may see it (spend.js), with names for its ids, as figures or CSV.
import { fail } from './check.js';

const DAY = 86_400_000;
const SPLITS = ['person', 'team', 'project', 'ticket', 'agent', 'model'];
const SUMS = ['rows', 'input', 'output', 'cacheRead', 'cacheWrite', 'unsplit', 'unknown'];

// tokens as budgets count them; money of one kind of sureness is never added to the other's
const figures = (rows) => rows.reduce((a, r) => {
  a.tokens += r.input + r.output + r.cacheRead + r.cacheWrite + r.unsplit;
  a.unknown += r.unknown;
  for (const k of ['exact', 'estimate']) if (r[k] !== null) a[k] = (a[k] || 0) + r[k];
  return a;
}, { tokens: 0, exact: null, estimate: null, unknown: 0 });

// quoted, and nothing a spreadsheet would run as a formula
export const cell = (v) => `"${String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""')}"`;

export function createUsageReport({ db, spend, workspace, tasks = null, now = Date.now }) {
  const projectName = (id) => workspace.view().projects.find((p) => p.id === id)?.label || id;

  // read as the person asking, so the database says whose names they may have
  const named = async (who, table, sql, ids) => new Map(ids.some(Boolean)
    ? (await db.as(who, (c) => c.query(`select id, ${sql} as name from ${table} where id = any($1::uuid[])`, [ids.filter(Boolean)]))).rows.map((r) => [r.id, r.name]) : []);
  const people = (who, ids) => named(who, 'users', "coalesce(nullif(name, ''), email)", ids);
  const teams = (who, ids) => named(who, 'teams', 'name', ids);

  async function labels(who, by, keys) {
    if (by === 'person') { const m = await people(who, keys); return (k) => m.get(k) || (k ? 'A removed person' : 'Others in your teams'); }
    if (by === 'team') { const m = await teams(who, keys); return (k) => m.get(k) || (k ? 'A removed team' : 'No team'); }
    if (by === 'project') return (k) => (k ? projectName(k) : 'No project');
    if (by === 'ticket') {
      const m = new Map((tasks?.view().tasks || []).map((t) => [t.id, `#${t.n} ${t.title}`]));
      return (k) => m.get(k) || (k ? 'A ticket no longer on the board' : 'No ticket');
    }
    return (k) => k || 'Not recorded';
  }

  // `query`: by, days (0: all there is), ticket (repeated), chat
  async function report(who, query) {
    const by = query.get('by') || 'agent';
    if (!SPLITS.includes(by)) throw fail(400, 'Unknown way of splitting usage.');
    const days = Math.min(730, Math.max(0, Math.floor(Number(query.get('days') ?? 30)) || 0));
    const since = days ? Math.floor(now() / DAY - days + 1) * DAY : 0; // whole days, UTC
    const tickets = query.getAll('ticket').slice(0, 500);
    const rows = await spend.totals(who, { by: ['day', by], since, tickets: tickets.length ? tickets : null, chat: (query.get('chat') || '').slice(0, 200) });
    const group = (of) => Map.groupBy(rows, of);
    const label = await labels(who, by, [...new Set(rows.map((r) => r.key2))]);
    return {
      by, days, since,
      total: figures(rows),
      overTime: [...group((r) => r.key)].map(([day, list]) => ({ day, ...figures(list) })),
      groups: [...group((r) => r.key2)].map(([key, list]) => ({ key, label: label(key), ...figures(list) })).sort((a, b) => b.tokens - a.tokens),
      rows: rows.map((r) => ({ day: r.key, key: r.key2, label: label(r.key2), ...Object.fromEntries(SUMS.map((k) => [k, r[k]])), exact: r.exact, estimate: r.estimate })),
    };
  }

  const csv = ({ by, rows }) => [['day', by, 'id', 'records', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'unsplit_tokens', 'exact_usd', 'estimated_usd', 'records_with_unknown_cost'],
    ...rows.map((r) => [r.day, r.label, r.key, r.rows, r.input, r.output, r.cacheRead, r.cacheWrite, r.unsplit, r.exact, r.estimate, r.unknown])]
    .map((line) => line.map(cell).join(',')).join('\r\n') + '\r\n';

  // what each budget is for, in words
  async function labelled(who, budgets) {
    const [p, t] = [await people(who, budgets.map((b) => b.person)), await teams(who, budgets.map((b) => b.team))];
    return budgets.map((b) => {
      const team = t.get(b.team), person = p.get(b.person) || 'A removed person';
      return { ...b, label: b.scope === 'org' ? 'The organisation' : b.scope === 'team' ? `Team ${team}` : b.scope === 'project' ? `Project ${projectName(b.project)}` : team ? `${person} in ${team}` : person };
    });
  }

  // what `who` may set a budget for: all of the organisation's for its administrator, the led teams' for a team's
  const places = (who) => db.as(who, async (c) => {
    const { rows: [{ admin }] } = await c.query('select homebot_admin() as admin');
    const led = (await c.query("select t.id, t.name from teams t join homebot_teams() h on h.team_id = t.id where h.role = 'admin'")).rows;
    const out = [];
    const person = (u, team) => out.push({ scope: 'person', person: u.id, team: team?.id || '', label: team ? `${u.name} in ${team.name}` : u.name });
    const members = async (team) => (await c.query("select u.id, coalesce(nullif(u.name, ''), u.email) as name from team_members m join users u on u.id = m.user_id where m.team_id = $1 and u.removed is null order by 2", [team.id])).rows;
    if (admin) {
      out.push({ scope: 'org', label: 'The organisation' });
      for (const t of (await c.query('select id, name from teams where archived is null order by name')).rows) out.push({ scope: 'team', team: t.id, label: `Team ${t.name}` });
      for (const u of (await c.query("select u.id, coalesce(nullif(u.name, ''), u.email) as name from memberships m join users u on u.id = m.user_id where u.removed is null order by 2")).rows) person(u);
    }
    for (const team of led) for (const u of await members(team)) person(u, team);
    const mine = new Set(led.map((t) => t.id));
    for (const { id, team_id } of (await c.query('select id, team_id from projects order by id')).rows) {
      if (admin || mine.has(team_id)) out.push({ scope: 'project', project: id, label: `Project ${projectName(id)}` });
    }
    return out;
  });

  return { report, csv, labelled, places };
}
