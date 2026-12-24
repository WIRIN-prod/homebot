-- What agent turns used and cost (spend.js). `source` is what a row was made from, so nothing is counted twice.
-- `unsplit`: tokens of the days brought in from history files, which did not say of which kind. A null cost is unknown.
create table usage (
  id bigint generated always as identity primary key, org_id uuid not null default homebot_default_org() references orgs, at timestamptz not null default now(),
  user_id uuid, team_id uuid, project text not null default '', ticket text not null default '', chat text not null default '',
  agent text not null, model text not null default '', account text not null default '',
  input bigint not null default 0, output bigint not null default 0, cache_read bigint not null default 0,
  cache_write bigint not null default 0, reasoning bigint not null default 0, unsplit bigint not null default 0,
  cost numeric, sure text not null check (sure in ('exact', 'estimate', 'unknown')), price jsonb,
  source text not null, imported boolean not null default false,
  unique (org_id, source));
create index usage_of on usage (org_id, at);
-- its person's organisation, also one since removed
create trigger filed before insert on usage for each row execute function homebot_filed();

alter table usage enable row level security;
-- the whole organisation for its administrator, a team for its administrators, else your own
create policy see on usage for select using (org_id = homebot_org() and (homebot_admin() or user_id = homebot_user()
  or team_id in (select h.team_id from homebot_teams() h where h.role = 'admin')));
create policy service on usage using (homebot_service()) with check (homebot_service());
grant select, insert, update, delete on usage to homebot_app;

-- what of an agent's running totals is already in `usage`
create table usage_marks (key text primary key, counts jsonb not null);
alter table usage_marks enable row level security;
create policy service on usage_marks using (homebot_service()) with check (homebot_service());
grant select, insert, update, delete on usage_marks to homebot_app;

-- prices an administrator corrected; the rest are the shipped list (prices.js)
create table prices (
  org_id uuid not null references orgs, model text not null, price jsonb not null, updated_by uuid,
  primary key (org_id, model));
alter table prices enable row level security;
create policy see on prices for select using (org_id = homebot_org());
create policy admin_writes on prices using (org_id = homebot_org() and homebot_admin()) with check (org_id = homebot_org() and homebot_admin());
create policy service on prices for select using (homebot_service());
grant select, insert, update, delete on prices to homebot_app;
