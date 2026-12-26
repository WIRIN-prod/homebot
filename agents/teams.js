// Teams and who is in them. The organisation's administrator makes, renames and archives them; they and a team's own
// administrator add and remove its members. The database holds the same rules (migration 007).
// permissions.js says which roles may ask at all; #114 records these in the audit log.
import { fail } from './check.js';

const ROLES = ['admin', 'member', 'viewer'];
const UUID = /^[0-9a-f-]{36}$/;
const noTeam = () => fail(404, 'No such team.');
const noPerson = () => fail(404, 'No such person.');
const id = (value, none) => { if (typeof value !== 'string' || !UUID.test(value)) throw none(); return value; };
const teamName = (value) => {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 100) throw fail(400, 'Give the team a name, up to 100 characters.');
  return name;
};
const isAdmin = async (c) => (await c.query('select homebot_admin() as ok')).rows[0].ok;

export function createTeams(db) {
  const asAdmin = (who, work) => db.as(who, async (c) => {
    if (!await isAdmin(c)) throw fail(403, 'Only an administrator can do that.');
    return work(c);
  }).catch((e) => { if (e.code === '23505') throw fail(409, 'A team already has that name.'); throw e; });
  const changed = (result) => { if (!result.rowCount) throw noTeam(); };

  // work on a team's members: a team that is not yours is not found, one you do not lead is refused
  const asLead = (who, team, work) => db.as(who, async (c) => {
    const { rows: [it] } = await c.query('select archived from teams where id = $1', [id(team, noTeam)]);
    if (!it) throw noTeam();
    const admin = await isAdmin(c);
    if (!admin && !(await c.query("select 1 from homebot_teams() where team_id = $1 and role = 'admin'", [team])).rows.length) throw fail(403, 'Only a team administrator can do that.');
    return work(c, it);
  });

  return {
    // your teams (an administrator: all of them), and for who may add members, the people to pick from
    async list(who) {
      return db.as(who, async (c) => {
        const admin = await isAdmin(c);
        const roles = new Map((await c.query('select team_id, role from homebot_teams()')).rows.map((r) => [r.team_id, r.role]));
        const teams = (await c.query('select id, name, archived is not null as archived from teams order by archived is not null, name')).rows;
        const members = (await c.query('select m.team_id, u.id, u.email, u.name, m.role from team_members m join users u on u.id = m.user_id where u.removed is null order by u.email')).rows;
        const leads = admin || [...roles.values()].includes('admin');
        return {
          admin,
          teams: teams.map((team) => ({ ...team, manage: admin || roles.get(team.id) === 'admin', members: members.filter((m) => m.team_id === team.id).map(({ team_id: _, ...m }) => m) })),
          people: leads ? (await c.query('select id, email, name from users where removed is null order by email')).rows : [],
        };
      });
    },
    async create(who, body) {
      const name = teamName(body.name);
      return asAdmin(who, async (c) => (await c.query('insert into teams (org_id, name) values ($1, $2) returning id, name', [who.org, name])).rows[0]);
    },
    async rename(who, body) {
      const name = teamName(body.name);
      await asAdmin(who, async (c) => changed(await c.query('update teams set name = $2 where id = $1', [id(body.id, noTeam), name])));
    },
    // archived: false brings it back
    async archive(who, body) {
      await asAdmin(who, async (c) => changed(await c.query('update teams set archived = case when $2 then now() end where id = $1', [id(body.id, noTeam), body.archived !== false])
        .catch((e) => { throw e.code === 'HB001' ? fail(409, e.message) : e; })));
    },
    // adds, or changes the role of someone already in it
    async setMember(who, body) {
      if (!ROLES.includes(body.role)) throw fail(400, 'Choose a role.');
      const person = id(body.person, noPerson);
      await asLead(who, body.team, async (c, team) => {
        if (team.archived) throw fail(409, 'Restore the team first.');
        if (!(await c.query('select 1 from users where id = $1 and removed is null', [person])).rows.length) throw noPerson();
        await c.query('insert into team_members (org_id, team_id, user_id, role) values ($1, $2, $3, $4) on conflict (team_id, user_id) do update set role = $4', [who.org, body.team, person, body.role]);
      });
    },
    async removeMember(who, body) {
      const person = id(body.person, noPerson);
      await asLead(who, body.team, async (c) => {
        if (!(await c.query('delete from team_members where team_id = $1 and user_id = $2', [body.team, person])).rowCount) throw noPerson();
      });
    },
  };
}
