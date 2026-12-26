// What an organisation or a team shares with its people's agents: rules and MCP servers (table shared_defaults).
// Whoever it applies to sees it, only who administers that organisation or team changes it.
import { fail } from './check.js';
import { shownCommand, shownUrl } from './config.js';

const NAME = /^[A-Za-z0-9][\w-]{0,63}$/, KEY = /^[A-Za-z0-9_-]{1,100}$/, UUID = /^[0-9a-f-]{36}$/;
const text = (v, max) => typeof v === 'string' && v.length <= max && !v.includes('\0');
const map = (o) => o === undefined || (o && typeof o === 'object' && !Array.isArray(o) && Object.entries(o).length <= 30 && Object.entries(o).every(([k, v]) => KEY.test(k) && text(v, 4000) && !v.includes('\n')));

// { name: { command, args, env } | { url, headers } }, and nothing else
function servers(mcp = {}) {
  if (!mcp || typeof mcp !== 'object' || Array.isArray(mcp) || Object.keys(mcp).length > 20) throw fail(400, 'Give up to 20 MCP servers, each under its name.');
  return Object.fromEntries(Object.entries(mcp).map(([name, s]) => {
    if (!NAME.test(name) || name === 'homebot') throw fail(400, `A server’s name has letters, digits, dashes and underscores: ${name.slice(0, 70)}`);
    if (s?.url !== undefined) {
      if (!text(s.url, 2000) || !/^https?:\/\/\S+$/i.test(s.url) || !map(s.headers)) throw fail(400, `${name}: give an http or https address, and headers of one line each.`);
      return [name, { url: s.url, headers: s.headers || {} }];
    }
    if (!text(s?.command, 2000) || !s.command.trim() || s.command.startsWith('-') || !(s.args === undefined || (Array.isArray(s.args) && s.args.length <= 50 && s.args.every((a) => text(a, 4000)))) || !map(s.env)) {
      throw fail(400, `${name}: give the command that starts it, or its address.`);
    }
    return [name, { command: s.command, args: s.args || [], env: s.env || {} }];
  }));
}

// The values of the servers' variables and headers are secrets (secrets.js): the table keeps their names, with nothing in them
const HELD = 'mcp-defaults';
const heldAt = (team) => (team ? { kind: 'team', owner: team, name: HELD } : { kind: 'org', name: HELD });
const blank = (o) => Object.fromEntries(Object.keys(o).map((k) => [k, '']));
const each = (mcp, fn) => Object.fromEntries(Object.entries(mcp).map(([name, s]) => [name, { ...s, ...(s.env && { env: fn(name, 'env', s.env) }), ...(s.headers && { headers: fn(name, 'headers', s.headers) }) }]));
const parsed = (text) => { try { return JSON.parse(text) || {}; } catch { return {}; } };
const filled = (mcp, held) => each(mcp, (name, part, o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v || held[name]?.[part]?.[k] || ''])));

export function createDefaults(db, secrets = null) {
  // nothing held, or not for them to use
  const held = async (who, team) => (secrets && await secrets.has(who, heldAt(team)) ? parsed(await secrets.read(who, heldAt(team), { actor: 'run' })) : {});
  const all = (who) => db.as(who, async (c) => {
    const { rows } = await c.query('select team_id, rules, mcp from shared_defaults');
    const admin = (await c.query('select homebot_admin() as is')).rows[0].is;
    const mine = (await c.query(admin ? 'select id, name, $1::boolean as leads from teams where archived is null order by name'
      : "select t.id, t.name, h.role = 'admin' as leads from homebot_teams() h join teams t on t.id = h.team_id where $1::boolean is not null and t.archived is null order by t.name", [admin])).rows;
    return { rows, admin, mine };
  });

  return {
    // the organisation's and your teams'. Where you may not change one, a server shows only what it runs, no values.
    async list(who) {
      const { rows, admin, mine } = await all(who);
      return [{ id: null, name: 'Everyone', leads: admin }, ...mine].map((t) => {
        const found = rows.find((r) => r.team_id === t.id);
        const mcp = found?.mcp || {};
        return { team: t.id || '', name: t.name, write: t.leads, rules: found?.rules || '',
          ...(t.leads ? { mcp } : {}),
          servers: Object.entries(mcp).map(([name, s]) => ({ name, target: s.url ? shownUrl(s.url) : shownCommand(s.command, s.args) })) };
      });
    },
    async save(who, { team = '', rules = '', mcp } = {}) {
      if (typeof team !== 'string' || (team && !UUID.test(team))) throw fail(404, 'No such team.');
      if (!text(rules, 32_000)) throw fail(400, 'Rules can be up to 32,000 characters.');
      const set = servers(mcp);
      const { admin, mine } = await all(who);
      if (team ? !mine.some((t) => t.id === team && t.leads) : !admin) throw fail(403, team ? 'Only a team administrator can do that.' : 'Only an administrator can do that.');
      // a command is started in each member's own workspace, so only an administrator sets one for a team
      if (team && !admin) {
        const was = (await db.as(who, (c) => c.query('select mcp from shared_defaults where team_id = $1', [team]))).rows[0]?.mcp || {};
        const values = await held(who, team);
        const runs = (s) => JSON.stringify([s.command, s.args, Object.entries(s.env || {}).sort()]);
        const same = (name, s) => Object.hasOwn(was, name) && was[name].command !== undefined
          && runs(filled({ [name]: s }, values)[name]) === runs(filled({ [name]: was[name] }, values)[name]);
        const added = Object.entries(set).find(([name, s]) => s.command !== undefined && !same(name, s));
        if (added) throw fail(403, `${added[0]}: only an administrator can set a command for a team’s servers. A server with an address can be added.`);
      }
      let kept = set;
      if (secrets) {
        // a value left empty stays as it was
        const all = filled(set, await held(who, team));
        const values = Object.fromEntries(Object.entries(all).map(([name, { env, headers }]) => [name, { env, headers }]).filter(([, v]) => Object.values(v.env || v.headers || {}).some(Boolean)));
        if (Object.keys(values).length) await secrets.set(who, { ...heldAt(team), value: JSON.stringify(values) });
        else await secrets.remove(who, heldAt(team)).catch((e) => { if (e.status !== 404) throw e; });
        kept = each(set, (name, part, o) => blank(o));
      }
      await db.as(who, (c) => c.query(`insert into shared_defaults (org_id, team_id, rules, mcp) values ($1, $2, $3, $4)
        on conflict (org_id, team_id) do update set rules = excluded.rules, mcp = excluded.mcp`, [who.org, team || null, rules, JSON.stringify(kept)]));
    },
    // what an agent started for `who` in `team`'s work is given: the organisation's, then the team's on top
    async of(who, team = '') {
      const rows = await db.as(who, async (c) => (await c.query('select team_id, rules, mcp from shared_defaults where team_id is null or team_id = $1 order by team_id nulls first', [UUID.test(team) ? team : null])).rows);
      const mcp = [];
      for (const r of rows) mcp.push(filled(r.mcp, await held(who, r.team_id)));
      return { rules: rows.map((r) => r.rules.trim()).filter(Boolean).join('\n\n'), mcp: Object.assign({}, ...mcp) };
    },
  };
}
