// Budgets: per day or month (UTC) for the organisation, a team, a person or a project, in money or tokens. Every one
// that applies must have room, so the strictest counts. A turn that is let through holds an estimate until what it
// used is recorded, so turns started together cannot all take the last of a budget.
// A budget can still be passed by what the running turns use above their estimates. Requests with a shared key are
// refused above 110% (100% where running work is to stop); a subscription or own key has no such stop.
// Design: docs/superpowers/specs/2026-12-23-enterprise-design.md ("Accounts, audit, cost, tracing, reliability")
import { count } from './metrics.js';
import { fail } from './check.js';

// what a turn is taken to use when nothing says more: at least this
const FLOOR = { money: 0.25, tokens: 50_000 };
const PROXY_ROOM = 1.1;
const USED = 'input + output + cache_read + cache_write + unsplit';

export const since = (period, at) => { const d = new Date(at); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), period === 'day' ? d.getUTCDate() : 1)); };

// whether what `w` ({ org, by, team, project }) does counts against budget `b`
const applies = (b, w) => b.org_id === w.org && (b.scope === 'org' || (b.scope === 'team' ? b.team_id === w.team
  : b.scope === 'project' ? b.project === w.project : b.user_id === w.by && (!b.team_id || b.team_id === w.team)));

// A workspace's own figures for a model with no listed price cannot be checked: they count against that person's own
// budgets, and not against what others share. Without workspaces (`server`) there is nobody else to guard against.
const CHECKED = "(price is not null or imported or account = 'server')";
const usedBy = async (c, b, at) => (await c.query(`select coalesce(sum(cost) filter (where $6 or ${CHECKED}), 0)::float as money,
    coalesce(sum(${USED}) filter (where $6 or ${CHECKED}), 0)::float as tokens,
    count(*) filter (where sure = 'unknown' and not imported)::int as unknown
  from usage where org_id = $1 and at >= $2 and ($3::uuid is null or team_id = $3) and ($4::uuid is null or user_id = $4) and ($5 = '' or project = $5)`,
[b.org_id, since(b.period, at), b.scope === 'project' ? null : b.team_id, b.user_id, b.project, b.scope === 'person'])).rows[0];

const amount = (kind, v) => (kind === 'money' ? `$${Number(v).toFixed(2)}` : `${Number(v).toLocaleString('en-GB')} tokens`);
const whose = (b) => ({ org: 'the organisation’s', team: 'the team’s', project: `the project ${b.project}’s`, person: 'your' })[b.scope];
const daily = (b) => (b.period === 'day' ? 'daily' : 'monthly');
const share = (b, used) => Math.max(b.money ? used.money / Number(b.money) : 0, b.tokens ? used.tokens / Number(b.tokens) : 0);
const refused = (message) => { count('homebot_budget_stops_total'); return Object.assign(fail(402, message), { budget: true }); };

// why `b` has no room for more, or ''. `held`: what running turns hold; `room`: how far past the limit is still let by
function full(b, used, held = { money: 0, tokens: 0 }, room = 1) {
  for (const kind of ['money', 'tokens']) {
    if (b[kind] === null || used[kind] + held[kind] < Number(b[kind]) * room) continue;
    const running = used[kind] < Number(b[kind]) ? ', counting what is running now' : '';
    const next = b.period === 'day' ? 'tomorrow' : 'next month';
    return `${whose(b)} ${daily(b)} budget of ${amount(kind, b[kind])} is used up${running}. It starts again ${next} (UTC), or an administrator can raise it.`.replace(/^./, (c) => c.toUpperCase());
  }
  if (b.money !== null && b.unknown === 'refuse' && used.unknown) return `${whose(b)} ${daily(b)} budget holds work whose cost is not known, and it is set to refuse then. An administrator can change that.`.replace(/^./, (c) => c.toUpperCase());
  return '';
}

// `projects()`: the workspace's; `running()`: the chats replying now, as [{ key, who }]; `halt(key, why)` stops one
export function createBudgets({ db, spend, projects = () => [], notices = null, running = () => [], halt = () => {}, now = Date.now }) {
  const held = new Set();
  let chain = Promise.resolve();
  const inTurn = (work) => { const done = chain.then(work); chain = done.catch(() => {}); return done; }; // one start at a time
  const teamOf = (id) => projects().find((p) => p.id === id)?.team || '';

  // nobody named is the first owner, as for usage (spend.js)
  async function resolve(c, { by, team, project } = {}) {
    const user = by || (await c.query('select user_id from homebot_first_owner()')).rows[0]?.user_id;
    if (!user) return null; // no accounts yet: there is nobody to have a budget
    const { rows: [{ org }] } = await c.query('select coalesce(homebot_org_of($1), homebot_default_org()) as org', [user]);
    return { org, by: user, project: project || '', team: teamOf(project) || team || '' };
  }
  const budgetsFor = async (c, w) => (await c.query('select * from budgets where org_id = $1', [w.org])).rows.filter((b) => applies(b, w));
  const holding = (b) => [...held].filter((r) => applies(b, r.w)).reduce((a, r) => ({ money: a.money + r.money, tokens: a.tokens + r.tokens }), { money: 0, tokens: 0 });

  const admit = (who, reserve) => inTurn(() => db.service(async (c) => {
    const w = await resolve(c, who);
    if (!w) return () => {};
    const mine = await budgetsFor(c, w);
    for (const b of mine) {
      const why = full(b, await usedBy(c, b, now()), holding(b));
      if (why) throw refused(why);
    }
    if (!reserve) return () => {};
    let estimate = { money: 0, tokens: 0 };
    if (mine.length) {
      const { rows: [seen] } = await c.query(`select coalesce(avg(cost), 0)::float as money, coalesce(avg(${USED}), 0)::float as tokens
        from (select * from usage where org_id = $1 and not imported and ${CHECKED} order by at desc limit 100) u`, [w.org]);
      estimate = { money: Math.max(seen.money, FLOOR.money), tokens: Math.max(seen.tokens, FLOOR.tokens) };
    }
    const hold = { w, ...estimate };
    held.add(hold);
    // kept until what the turn used is written, so it is never counted nowhere
    return () => Promise.resolve(spend?.saved()).finally(() => held.delete(hold));
  }));

  async function warn(c, b, w, used) {
    const from = since(b.period, now());
    if (!(await c.query('update budgets set warned = $2 where id = $1 and warned is distinct from $2 returning id', [b.id, from])).rows.length) return;
    const told = new Set((await c.query('select user_id from homebot_budget_watchers($1, $2)', [b.org_id, b.team_id])).rows.map((r) => r.user_id));
    told.add(b.user_id || w.by);
    const percent = Math.floor(share(b, used) * 100);
    for (const to of told) {
      const name = b.scope === 'person' ? (to === b.user_id ? 'Your' : 'A person’s') : whose(b).replace(/^your/, 'Your').replace(/^./, (x) => x.toUpperCase());
      notices?.add({ kind: 'blocked', title: `Budget at ${percent}%`, text: `${name} ${daily(b)} budget is ${percent}% used.`, url: '/', to });
    }
  }

  return {
    // lets a turn start, holding an estimate; returns what gives it back. Throws where a budget has no room.
    start: (who) => admit(who, true),
    check: async (who) => { await admit(who, false); },
    // why a request with a shared key is not passed on, or ''
    over: (who) => db.service(async (c) => {
      const w = await resolve(c, who);
      for (const b of w ? await budgetsFor(c, w) : []) {
        const why = full(b, await usedBy(c, b, now()), undefined, b.stop_running ? 1 : PROXY_ROOM);
        if (why) return why;
      }
      return '';
    }),
    // after use is written (spend.js): the warnings, and stopping what runs where that is set
    async recorded(who) {
      const stops = await db.service(async (c) => {
        const w = await resolve(c, who), stop = [];
        for (const b of w ? await budgetsFor(c, w) : []) {
          const used = await usedBy(c, b, now());
          if (share(b, used) * 100 >= b.warn_at) await warn(c, b, w, used);
          if (b.stop_running && full(b, used)) stop.push([b, full(b, used)]);
        }
        const all = [];
        if (stop.length) for (const chat of running()) { const at = await resolve(c, chat.who), hit = at && stop.find(([b]) => applies(b, at)); if (hit) all.push([chat.key, hit[1]]); }
        return all;
      });
      for (const [key, why] of stops) { count('homebot_budget_stops_total'); halt(key, why); }
    },

    // the budgets `who` may see, with what is used of each in its current period
    async list(who) {
      const seen = await db.as(who, async (c) => (await c.query('select * from budgets where org_id = $1 order by scope, period, project', [who.org])).rows);
      return db.service(async (c) => {
        const list = [];
        for (const b of seen) {
          list.push({ id: b.id, scope: b.scope, team: b.team_id || '', person: b.user_id || '', project: b.project, period: b.period,
            money: b.money === null ? null : Number(b.money), tokens: b.tokens === null ? null : Number(b.tokens), warnAt: b.warn_at, stopRunning: b.stop_running, unknown: b.unknown,
            used: await usedBy(c, b, now()), since: since(b.period, now()).getTime() });
        }
        return list;
      });
    },

    // makes, changes (the same thing and period) or removes one
    set: (who, body) => db.as(who, async (c) => {
      if (body.remove) {
        if (!(await c.query('delete from budgets where id::text = $1 returning id', [String(body.remove)])).rows.length) throw fail(404, 'No such budget.');
        return;
      }
      const { scope, period, money = null, tokens = null, warnAt = 80, stopRunning = false, unknown = 'count' } = body;
      if (!['org', 'team', 'person', 'project'].includes(scope) || !['day', 'month'].includes(period)) throw fail(400, 'A budget is for the organisation, a team, a person or a project, by the day or the month.');
      if (money === null && tokens === null) throw fail(400, 'Give a limit in money, tokens or both.');
      if (money !== null && !(Number.isFinite(money) && money > 0 && money <= 1e9)) throw fail(400, 'Money is a number of dollars above 0.');
      if (tokens !== null && !(Number.isSafeInteger(tokens) && tokens > 0)) throw fail(400, 'Tokens are a whole number above 0.');
      if (!(Number.isInteger(warnAt) && warnAt >= 1 && warnAt <= 100) || typeof stopRunning !== 'boolean' || !['count', 'refuse'].includes(unknown)) throw fail(400, 'Unknown setting.');
      const { rows: [{ admin }] } = await c.query('select homebot_admin() as admin');
      const leads = new Set((await c.query("select team_id from homebot_teams() where role = 'admin'")).rows.map((r) => r.team_id));
      let team = null, user = null, project = '';
      const knownTeam = async (id) => (await c.query('select id from teams where id::text = $1', [String(id)])).rows[0]?.id;
      if (scope === 'team' || (scope === 'person' && body.team)) {
        team = await knownTeam(body.team);
        if (!team) throw fail(400, 'No such team.');
      }
      if (scope === 'person') {
        const among = team ? ['select user_id from team_members where team_id = $2 and user_id::text = $1', [String(body.person), team]]
          : ['select user_id from memberships where user_id::text = $1', [String(body.person)]];
        user = (await c.query(...among)).rows[0]?.user_id;
        if (!user) throw fail(400, 'No such person.');
      }
      if (scope === 'project') {
        const found = (await c.query('select id from projects where id = $1', [String(body.project)])).rows[0];
        if (!found) throw fail(400, 'No such project.');
        project = found.id;
        team = teamOf(project) || null;
      }
      if (!admin && !(['person', 'project'].includes(scope) && team && leads.has(team))) throw fail(403, 'A team administrator sets budgets for people and projects in that team; the rest is for an administrator.');
      const same = 'org_id = $1 and scope = $2 and user_id is not distinct from $3 and project = $4 and period = $5 and ($2 = \'project\' or team_id is not distinct from $6)';
      const key = [who.org, scope, user, project, period, team];
      const values = [money, tokens, warnAt, stopRunning, unknown, who.user];
      const changed = await c.query(`update budgets set money = $7, tokens = $8, warn_at = $9, stop_running = $10, unknown = $11, updated_by = $12, team_id = $6, warned = null where ${same} returning id`, [...key, ...values]);
      if (!changed.rows.length) {
        await c.query('insert into budgets (org_id, scope, user_id, project, period, team_id, money, tokens, warn_at, stop_running, unknown, updated_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)', [...key, ...values]).catch((e) => { throw e.code === '23505' ? fail(409, 'An administrator already set a budget for this.') : e; });
      }
    }),
  };
}
