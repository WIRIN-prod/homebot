-- Limits and network rules for workspaces (space-rules.js): one row for the organisation (team_id null), one for a team.
-- The organisation's administrator writes both; a team's own, only the list its workspaces may reach (the service holds
-- them to that). Whoever a workspace is made for reads them.
create table space_rules (
  org_id uuid not null references orgs,
  team_id uuid,
  rules jsonb not null default '{}',
  unique nulls not distinct (org_id, team_id),
  foreign key (org_id, team_id) references teams (org_id, id)
);
alter table space_rules enable row level security;
create policy see_own on space_rules for select using (org_id = homebot_org() and (team_id is null or homebot_admin() or team_id in (select h.team_id from homebot_teams() h)));
create policy leads_write on space_rules using (org_id = homebot_org() and (homebot_admin() or team_id in (select h.team_id from homebot_teams() h where h.role = 'admin')));
create policy service on space_rules using (homebot_service()) with check (homebot_service());
grant select, insert, update, delete on space_rules to homebot_app;
