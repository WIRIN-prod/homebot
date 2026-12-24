-- A member sees the totals of the team projects they work in (spend.js). The rows come without who made them, and
-- without the chat unless it is a ticket's, which is its team's anyway. The policy on `usage` is unchanged.
create function homebot_team_usage(p_since timestamptz) returns setof usage language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r usage;
begin
  for r in select u.* from usage u where u.org_id = homebot_org() and u.at >= p_since and not homebot_admin() and u.project <> ''
      and u.user_id is distinct from homebot_user()
      and u.team_id in (select h.team_id from homebot_teams() h where h.role = 'member') loop
    r.user_id := null;
    if r.ticket = '' then r.chat := ''; end if;
    r.source := '';
    return next r;
  end loop;
end $$;
