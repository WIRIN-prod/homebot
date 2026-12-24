-- Stored secrets (secrets.js). `value` is encrypted with the row's own data key, `data_key` is that key wrapped by
-- the master key, which is never in the database. `master` says which master key, so it can be replaced.
create table secrets (
  id uuid primary key, org_id uuid not null references orgs,
  kind text not null check (kind in ('person', 'team', 'project', 'app', 'org')), owner text not null, name text not null,
  value bytea not null, data_key bytea not null, master text not null,
  created timestamptz not null default now(), updated timestamptz not null default now(), updated_by uuid, used timestamptz,
  unique (org_id, kind, owner, name));

-- may the person this transaction is for use this owner's secrets; `manage`: set, replace and remove them
create function homebot_secret(p_kind text, p_owner text, manage boolean) returns boolean language sql stable as $$
  select exists (select 1 from memberships m join users u on u.id = m.user_id where m.user_id = homebot_user() and u.removed is null and m.role <> 'viewer')
    and case p_kind
      when 'person' then p_owner = homebot_user()::text
      when 'org' then p_owner = homebot_org()::text and (homebot_admin() or not manage)
      when 'team' then exists (select 1 from teams t where t.id::text = p_owner) and (homebot_admin()
        or exists (select 1 from homebot_teams() h where h.team_id::text = p_owner and (h.role = 'admin' or (not manage and h.role <> 'viewer'))))
      when 'project' then exists (select 1 from projects p where p.id = p_owner and (homebot_admin() or case when p.team_id is null then p.user_id = homebot_user()
        else exists (select 1 from homebot_teams() h where h.team_id = p.team_id and (h.role = 'admin' or (not manage and h.role <> 'viewer'))) end))
      when 'app' then exists (select 1 from apps a where a.id = p_owner and (homebot_admin() or case when a.team_id is null then a.user_id = homebot_user()
        else exists (select 1 from homebot_teams() h where h.team_id = a.team_id and h.role <> 'viewer') end))
    end $$;

alter table secrets enable row level security;
create policy see on secrets for select using (org_id = homebot_org() and homebot_secret(kind, owner, false));
create policy add on secrets for insert with check (org_id = homebot_org() and homebot_secret(kind, owner, true));
create policy change on secrets for update using (org_id = homebot_org() and homebot_secret(kind, owner, true))
  with check (org_id = homebot_org() and homebot_secret(kind, owner, true));
create policy remove on secrets for delete using (org_id = homebot_org() and homebot_secret(kind, owner, true));
create policy service on secrets using (homebot_service()) with check (homebot_service());
grant select, insert, update, delete on secrets to homebot_app;

-- which master keys the stored secrets need, so that a missing or wrong one is noticed before anything is written
create function homebot_secret_masters() returns setof text language sql stable security definer set search_path = public, pg_temp as $$
  select distinct master from secrets $$;

-- a project's or app's secrets go with it, so that a new one of the same name does not inherit them.
-- Not on the way back to files (mover.js), which empties the tables but removes nothing.
create function homebot_secrets_gone() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(current_setting('homebot.moving', true), '') <> 'on' then
    delete from secrets where org_id = old.org_id and kind = tg_argv[0] and owner = old.id;
  end if;
  return old;
end $$;
create trigger secrets_gone after delete on projects for each row execute function homebot_secrets_gone('project');
create trigger secrets_gone after delete on apps for each row execute function homebot_secrets_gone('app');
