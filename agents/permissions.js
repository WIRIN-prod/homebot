// Roles and what each may do: the table of the design note. Everything not listed is refused. This says whether a
// role may do a kind of thing at all; access.js and the handlers say on whose records.
export const ROLES = ['admin', 'teamAdmin', 'member', 'viewer']; // the organisation's, a team's (in that team), member, viewer

//                        admin team member viewer
const TABLE = {
  account:            [1, 1, 1, 1], // your own name, password, sessions and two-step sign-in; export your own data
  see:                [1, 1, 1, 1], // projects, tickets, pipelines, apps and their pages, shared and board chats
  chat:               [1, 1, 1, 0], // chat with agents: and so git commit, push and pull request
  files:              [1, 1, 1, 0], // the file library, a project's files and its git details
  work:               [1, 1, 1, 0], // tickets and workflows; start and stop runs
  apps:               [1, 1, 1, 0], // make and change apps and their switches
  'apps.network':     [1, 1, 1, 0], // open an app to the network or home devices
  terminal:           [1, 1, 1, 0], // terminals and ! commands
  auto:               [1, 1, 1, 0], // Auto mode: no approvals
  deploy:             [1, 1, 1, 0], // merge a pull request, edit a pipeline, approve a deploy
  secrets:            [1, 1, 1, 0], // your own secrets and sign-ins, and your apps'
  'secrets.team':     [1, 1, 0, 0],
  tools:              [1, 1, 1, 0], // MCP servers, plugins, skills, settings and memory of your own or a project's
  providers:          [1, 0, 0, 0], // provider settings and keys, and MCP servers and plugins for everyone
  people:             [1, 0, 0, 0], // invite and remove people, set organisation roles, make teams
  'team.members':     [1, 1, 0, 0],
  'chats.others':     [1, 1, 0, 0], // read members' chats (#128)
  budgets:            [1, 1, 0, 0],
  cost:               [1, 1, 1, 1],
  'cost.all':         [1, 0, 0, 0], // figures for the whole server
  audit:              [1, 0, 0, 0], // the audit log (#114)
  prices:             [1, 0, 0, 0], // correct what a model's tokens are priced at
  data:               [1, 0, 0, 0], // backups, export or delete a person's data
  server:             [1, 0, 0, 0], // Prefect's screens and the apps still on it
};
export const PERMISSIONS = Object.keys(TABLE);
// routes that are no person's: they check for themselves (public), or take an agent's tool call, believed by the chat's own key
export const OPEN = ['public', 'tool'];

// What these open is this server's own, shared by everyone on it: its shell, its files, the agents' one set of settings
// and sign-ins. Until workspaces (part 6) divide it, it is the first organisation's and no other's.
export const SERVER_WIDE = ['terminal', 'files', 'tools', 'providers', 'cost.all', 'server'];

export const may = (role, permission) => !!TABLE[permission]?.[ROLES.indexOf(role)];
export const allowed = (role) => PERMISSIONS.filter((p) => may(role, p));

// the column a person is in. An organisation's viewer only looks, whatever a team makes them.
export const roleOf = ({ org, teams }) => (org === 'admin' || org === 'viewer' ? org : org === 'member' ? ([...teams].includes('admin') ? 'teamAdmin' : 'member') : null);

// asked at every request, so a changed role counts from the next one
export const roleFor = (db, who) => db.as(who, async (c) => {
  const { rows: [mine] } = await c.query('select role from memberships where user_id = $1', [who.user]);
  const teams = (await c.query('select role from homebot_teams()')).rows.map((r) => r.role);
  return roleOf({ org: mine?.role, teams });
});

export const reason = (permission) => (may('viewer', permission) || may('member', permission) ? 'Your role may look, not change this. Ask an administrator.'
  : may('teamAdmin', permission) ? 'Only a team administrator can do that.'
  : 'Only an administrator can do that.');
