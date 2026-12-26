// Limits and network rules of workspaces, for the organisation and for each team. A team's limits go over the
// organisation's; `only` holds a team's project workspaces to a list; `allow` (home-network addresses) is the organisation's.
import { fail } from './check.js';
import { checkChoice } from './workspaces.js';

const UUID = /^[0-9a-f-]{36}$/;

export function createSpaceRules(db) {
  const rows = (who) => db.as(who, async (c) => new Map((await c.query('select team_id, rules from space_rules where org_id = $1', [who.org])).rows.map((r) => [r.team_id || '', r.rules])));
  return {
    // { '': the organisation's, <team id>: that team's }, only what you may see
    all: async (who) => Object.fromEntries(await rows(who)),
    // what a workspace is made with: `team` as places.js has it, { project, team }
    async choiceFor(who, team) {
      const found = await rows(who), org = found.get('') || {}, mine = (team && found.get(team.team)) || {};
      return { limits: { ...org.limits, ...mine.limits }, only: mine.only ?? null, allow: org.allow || [] };
    },
    // `admin`: the organisation's administrator; a team's own administrator changes `only` and nothing else
    async save(who, { team = '', limits = {}, only = null, allow = [] }, admin) {
      if (team && !UUID.test(team)) throw fail(404, 'No such team.');
      const choice = checkChoice({ limits, only, allow });
      if (!team && choice.only) throw fail(400, 'The list of addresses is a team’s.');
      if (team && choice.allow.length) throw fail(400, 'Home-network addresses are allowed for the organisation.');
      await db.as(who, async (c) => {
        const at = [who.org, team || null];
        if (team && !(await c.query('select 1 from teams where org_id = $1 and id = $2', at)).rowCount) throw fail(404, 'No such team.');
        const old = (await c.query('select rules from space_rules where org_id = $1 and team_id is not distinct from $2', at)).rows[0]?.rules || {};
        const rules = { limits: admin ? limits : old.limits, only: choice.only, allow: choice.allow };
        await c.query('insert into space_rules (org_id, team_id, rules) values ($1, $2, $3) on conflict (org_id, team_id) do update set rules = $3', [...at, JSON.stringify(rules)]);
      });
    },
  };
}
