-- How much may be used in a day or a month (budgets.js). One row per thing and period. A person's budget with a team is
-- for what they use in that team; a project's carries its team, so that team's administrator may set it.
create table budgets (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs,
  scope text not null check (scope in ('org', 'team', 'person', 'project')),
  team_id uuid, user_id uuid, project text not null default '',
  period text not null check (period in ('day', 'month')),
  money numeric check (money > 0), tokens bigint check (tokens > 0),
  warn_at int not null default 80 check (warn_at between 1 and 100),
  stop_running boolean not null default false,
  unknown text not null default 'count' check (unknown in ('count', 'refuse')),
  warned timestamptz, -- the start of the period the warning was last sent for
  updated_by uuid,
  check (money is not null or tokens is not null),
  check (case scope when 'org' then team_id is null and user_id is null and project = ''
    when 'team' then team_id is not null and user_id is null and project = ''
    when 'person' then user_id is not null and project = ''
    else user_id is null and project <> '' end),
  foreign key (org_id, team_id) references teams (org_id, id));
create unique index budgets_one on budgets (org_id, scope, user_id, project, period, (case when scope = 'project' then null else team_id end)) nulls not distinct;

alter table budgets enable row level security;
-- the organisation's administrator all; a team's those of the team; anyone their own
create policy see on budgets for select using (org_id = homebot_org() and (homebot_admin() or user_id = homebot_user()
  or team_id in (select h.team_id from homebot_teams() h where h.role = 'admin')));
create policy write on budgets using (org_id = homebot_org() and (homebot_admin() or (scope in ('person', 'project')
  and team_id in (select h.team_id from homebot_teams() h where h.role = 'admin'))));
create policy service on budgets using (homebot_service()) with check (homebot_service());
grant select, insert, update, delete on budgets to homebot_app;

-- who is told that a budget is nearly used up: the organisation's administrators, and the team's
create function homebot_budget_watchers(p_org uuid, p_team uuid) returns table (user_id uuid) language sql stable security definer set search_path = public, pg_temp as $$
  select m.user_id from memberships m join users u on u.id = m.user_id where m.org_id = p_org and m.role = 'admin' and u.removed is null
  union
  select t.user_id from team_members t join users u on u.id = t.user_id where t.org_id = p_org and t.team_id = p_team and t.role = 'admin' and u.removed is null
$$;
