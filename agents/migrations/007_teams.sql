-- Teams, and the rules every owned record lives by.
alter table teams add column archived timestamptz;

-- the teams of the person a transaction is for, and their role in each; in an archived team everyone only reads.
-- Runs as the tables' owner, so the policies that ask it do not ask themselves.
create function homebot_teams() returns table (team_id uuid, role text) language sql stable security definer set search_path = public, pg_temp as $$
  select m.team_id, case when t.archived is null then m.role else 'viewer' end
  from team_members m join teams t on t.id = m.team_id join users u on u.id = m.user_id
  where m.org_id = homebot_org() and m.user_id = homebot_user() and u.removed is null $$;

-- what decides who sees a team cannot be written by whoever asks, even where the code forgets to check
drop policy own on memberships;
create policy see_own on memberships for select using (org_id = homebot_org());
create policy admin_writes on memberships using (org_id = homebot_org() and homebot_admin());

drop policy own on teams;
create policy see_own on teams for select using (org_id = homebot_org() and id in (select h.team_id from homebot_teams() h));
create policy admin_writes on teams using (org_id = homebot_org() and homebot_admin());

drop policy own on team_members;
create policy see_own on team_members for select using (org_id = homebot_org() and team_id in (select h.team_id from homebot_teams() h));
create policy leads_write on team_members using (org_id = homebot_org() and (homebot_admin() or team_id in (select h.team_id from homebot_teams() h where h.role = 'admin')));

-- For a table of owned records, with org_id, user_id (the person) and team_id (null: private to the person).
-- Every such table is given to this in the migration that makes it. The organisation's administrator sees all of it.
create function homebot_protect(t regclass) returns void language plpgsql as $$
declare
  mine text := 'org_id = (select homebot_org()) and ((select homebot_admin()) or case when team_id is null then user_id = (select homebot_user()) else team_id in (select h.team_id from homebot_teams() h%s) end)';
  may_see text := format(mine, '');
  may_write text := format(mine, ' where h.role <> ''viewer''');
begin
  -- and the person and team of a record are always of its own organisation
  execute format('alter table %s add foreign key (org_id, user_id) references users (org_id, id), add foreign key (org_id, team_id) references teams (org_id, id)', t);
  execute format('alter table %s enable row level security', t);
  execute format('create policy see_own on %s for select using (%s)', t, may_see);
  execute format('create policy add_own on %s for insert with check (%s)', t, may_write);
  execute format('create policy change_own on %s for update using (%s) with check (%s)', t, may_write, may_write);
  execute format('create policy delete_own on %s for delete using (%s)', t, may_write);
  execute format('grant select, insert, update, delete on %s to homebot_app', t);
end $$;

-- who gets what existed before there were owners (mover.js)
create function homebot_first_owner() returns table (org_id uuid, user_id uuid) language sql stable security definer set search_path = public, pg_temp as $$
  select m.org_id, m.user_id from memberships m join users u on u.id = m.user_id
  where m.role = 'admin' and u.removed is null order by m.created, u.created limit 1 $$;

-- the files already taken into tables, so that a second run does not bring back what was deleted since
create table moved_files (org_id uuid not null references orgs, name text not null, moved timestamptz not null default now(), primary key (org_id, name));
alter table moved_files enable row level security;
create policy admin_only on moved_files using (org_id = homebot_org() and homebot_admin());
grant select, insert, delete on moved_files to homebot_app;
