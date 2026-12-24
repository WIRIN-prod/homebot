-- Export, deletion and retention of data (data-delete.js, data-export.js).
-- A deletion waits until `due`, and can be cancelled until then. The row stays afterwards: ids only, no names.
create table deletions (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, kind text not null check (kind in ('person', 'team')),
  target uuid not null, requested_by uuid, requested timestamptz not null default now(), due timestamptz not null, done timestamptz,
  problem text not null default '');
create unique index deletions_pending on deletions (org_id, kind, target) where done is null;

-- an export is its asker's alone
create table exports (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, user_id uuid not null,
  kind text not null check (kind in ('person', 'team', 'org')), target uuid not null,
  state text not null default 'queued' check (state in ('queued', 'ready', 'failed')),
  size bigint, problem text not null default '', created timestamptz not null default now(), expires timestamptz);

-- days each kind of data is kept (null or absent: the default in data-delete.js); nothing is cleared until `retention_on`
alter table orgs add column retention jsonb not null default '{}', add column retention_on boolean not null default false;

-- a removed app's folder is moved aside, not erased: this says whose it was, so that deleting them finds it
create table app_trash (id text not null, org_id uuid not null references orgs, user_id uuid not null, team_id uuid, at timestamptz not null default now());
create function homebot_app_trashed() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into app_trash (id, org_id, user_id, team_id) values (old.id, old.org_id, old.user_id, old.team_id);
  return old;
end $$;
create trigger trashed after delete on apps for each row execute function homebot_app_trashed();

do $$ declare t text; begin
  foreach t in array array['deletions', 'exports', 'app_trash'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to homebot_app', t);
  end loop;
  -- the service exports and deletes across these for one organisation, which every one of its queries names
  foreach t in array array['orgs', 'users', 'memberships', 'teams', 'team_members', 'invitations', 'identities', 'auth_sessions', 'resets', 'two_step', 'recovery_codes', 'uploads', 'shared_defaults', 'deletions', 'exports', 'app_trash'] loop
    execute format('create policy service on %I using (homebot_service()) with check (homebot_service())', t);
  end loop;
end $$;
create policy admins on deletions using (org_id = homebot_org() and homebot_admin()) with check (org_id = homebot_org() and homebot_admin());
create policy own on exports using (org_id = homebot_org() and user_id = homebot_user()) with check (org_id = homebot_org() and user_id = homebot_user());
create policy service_reads on audit for select using (homebot_service()); -- into an export; the log stays as hard to change
