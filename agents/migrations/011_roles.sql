-- An organisation's viewer only looks, in every team: the database's second check says the same as permissions.js.
create or replace function homebot_teams() returns table (team_id uuid, role text) language sql stable security definer set search_path = public, pg_temp as $$
  select m.team_id, case when t.archived is null and o.role <> 'viewer' then m.role else 'viewer' end
  from team_members m join teams t on t.id = m.team_id join users u on u.id = m.user_id join memberships o on o.org_id = m.org_id and o.user_id = m.user_id
  where m.org_id = homebot_org() and m.user_id = homebot_user() and u.removed is null $$;

create or replace function homebot_may_work(p_user uuid, p_project text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from users u join memberships m on m.user_id = u.id join projects p on p.org_id = u.org_id and p.id = p_project
    where u.id = p_user and u.removed is null and m.role <> 'viewer' and (m.role = 'admin' or case when p.team_id is null then p.user_id = u.id
      else exists (select 1 from team_members tm join teams t on t.id = tm.team_id
        where tm.team_id = p.team_id and tm.user_id = u.id and tm.role <> 'viewer' and t.archived is null) end)) $$;
