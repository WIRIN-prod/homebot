-- Whether agents still run on the server itself (the host workspace), for the owner alone. Null: not said yet; the
-- service says it at its first start (host-workspace.js), and upgrade.js changes it.
alter table orgs add column host_workspace boolean;

-- asked and said before anybody is signed in: the first organisation's, and how many people the whole server has
create function homebot_host_workspace() returns table (kept boolean, people int, org_id uuid) language sql stable security definer set search_path = public, pg_temp as $$
  select o.host_workspace, (select count(*)::int from users where removed is null or suspended), o.id from orgs o order by o.created limit 1 $$;
create function homebot_keep_host_workspace(p_kept boolean) returns void language sql security definer set search_path = public, pg_temp as $$
  update orgs set host_workspace = p_kept where id = (select id from orgs order by created limit 1) and host_workspace is null $$;
