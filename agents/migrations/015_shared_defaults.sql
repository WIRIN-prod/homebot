-- Rules and MCP servers an organisation (team_id null) or a team gives the agents of its people, who see them and
-- cannot change them. Added by the service when an agent starts, so they are in no workspace's files.
create table shared_defaults (
  org_id uuid not null references orgs,
  team_id uuid,
  rules text not null default '',
  mcp jsonb not null default '{}',
  unique nulls not distinct (org_id, team_id),
  foreign key (org_id, team_id) references teams (org_id, id)
);
alter table shared_defaults enable row level security;
create policy see_own on shared_defaults for select using (org_id = homebot_org() and (team_id is null or homebot_admin() or team_id in (select h.team_id from homebot_teams() h)));
create policy leads_write on shared_defaults using (org_id = homebot_org() and (homebot_admin() or team_id in (select h.team_id from homebot_teams() h where h.role = 'admin')));
grant select, insert, update, delete on shared_defaults to homebot_app;
