-- Two-step sign-in. A session counts as signed in only once every step it owes is done, and that is decided here, so
-- everything that asks about a session refuses a half-finished one.
alter table orgs add column two_step_required boolean not null default false;
-- pending: the password was right, the code has not been given
alter table auth_sessions add column pending boolean not null default false;

-- secret: base32, needed as it is to check a code; #124 moves it into the secret store. confirmed: null until a first
-- code proves the app has it. used_step: the newest time step taken, so that a code works once.
create table two_step (org_id uuid not null, user_id uuid primary key, secret text not null, confirmed timestamptz,
  used_step bigint not null default 0, created timestamptz not null default now(),
  foreign key (org_id, user_id) references users (org_id, id) on delete cascade);
create table recovery_codes (org_id uuid not null, user_id uuid not null, code_hash bytea not null,
  primary key (user_id, code_hash), foreign key (org_id, user_id) references users (org_id, id) on delete cascade);

do $$ declare t text; begin
  foreach t in array array['two_step', 'recovery_codes'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to homebot_app', t);
    execute format('create policy own on %I using (org_id = homebot_org() and (user_id = homebot_user() or homebot_admin()))', t);
  end loop;
end $$;
-- everybody may read their organisation's rule; only an administrator changes it
drop policy own on orgs;
create policy own on orgs for select using (id = homebot_org());
create policy change on orgs for update using (id = homebot_org() and homebot_admin());

-- a live session, finished or not, and what it still owes: 'code', 'setup' or nothing
create function homebot_session_state(p_hash bytea, p_id uuid) returns table (id uuid, org_id uuid, user_id uuid, expires bigint, done boolean, step text)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.id, s.org_id, s.user_id, extract(epoch from s.expires)::bigint,
    not s.pending and (t.user_id is not null or not o.two_step_required),
    case when s.pending and t.user_id is not null then 'code' when t.user_id is null and o.two_step_required then 'setup' end
  from auth_sessions s join users u on u.id = s.user_id join orgs o on o.id = s.org_id
    left join two_step t on t.user_id = s.user_id and t.confirmed is not null
  where (s.token_hash = p_hash or s.id = p_id) and s.expires > now() and s.seen > now() - interval '7 days' and u.removed is null $$;

create or replace function homebot_session(p_hash bytea) returns table (id uuid, org_id uuid, user_id uuid, expires bigint)
language sql volatile security definer set search_path = public, pg_temp as $$
  update auth_sessions set seen = now() where token_hash = p_hash and expires > now()
    and seen > now() - interval '7 days' and seen < now() - interval '1 minute';
  select s.id, s.org_id, s.user_id, s.expires from homebot_session_state(p_hash, null) s where s.done $$;

create or replace function homebot_session_alive(p_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from homebot_session_state(null, p_id) s where s.done) $$;
