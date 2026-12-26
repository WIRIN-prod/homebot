-- The functions asked on nearly every request, in plpgsql: it keeps their plans, where a SQL function that runs as its
-- owner is planned again at every call (test/bench.sh). Each does what it did.
create or replace function homebot_teams() returns table (team_id uuid, role text)
language plpgsql stable security definer parallel safe set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query select m.team_id, case when t.archived is null and o.role <> 'viewer' then m.role else 'viewer' end
    from team_members m join teams t on t.id = m.team_id join users u on u.id = m.user_id
      join memberships o on o.org_id = m.org_id and o.user_id = m.user_id
    where m.org_id = homebot_org() and m.user_id = homebot_user() and u.removed is null;
end $$;

create or replace function homebot_first_owner() returns table (org_id uuid, user_id uuid)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query select m.org_id, m.user_id from memberships m join users u on u.id = m.user_id
    where m.role = 'admin' and u.removed is null order by m.created, u.created limit 1;
end $$;

create or replace function homebot_session_state(p_hash bytea, p_id uuid) returns table (id uuid, org_id uuid, user_id uuid, expires bigint, done boolean, step text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query select s.id, s.org_id, s.user_id, extract(epoch from s.expires)::bigint,
      not s.pending and (t.user_id is not null or not o.two_step_required),
      case when s.pending and t.user_id is not null then 'code' when t.user_id is null and o.two_step_required then 'setup' end
    from auth_sessions s join users u on u.id = s.user_id join orgs o on o.id = s.org_id
      left join two_step t on t.user_id = s.user_id and t.confirmed is not null
    where (s.token_hash = p_hash or s.id = p_id) and s.expires > now() and s.seen > now() - interval '7 days' and u.removed is null;
end $$;
