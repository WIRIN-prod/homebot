-- Sign-in. The lookups made before anyone is known run as the tables' owner, and each answers for one token or name.
create table auth_attempts (key text not null, at timestamptz not null default now());
create index auth_attempts_key on auth_attempts (key, at);
grant select, insert, delete on auth_attempts to homebot_app;

create function homebot_identity(p_provider text, p_subject text) returns table (org_id uuid, user_id uuid, secret text)
language sql stable security definer set search_path = public, pg_temp as $$
  select i.org_id, i.user_id, i.secret from identities i join users u on u.id = i.user_id
  where i.provider = p_provider and i.subject = p_subject and u.removed is null $$;

-- the live session of a token: unended, under 7 days unused and 14 days old, and its person still there. Asking counts as use.
create function homebot_session(p_hash bytea) returns table (id uuid, org_id uuid, user_id uuid, expires bigint)
language sql volatile security definer set search_path = public, pg_temp as $$
  update auth_sessions set seen = now() where token_hash = p_hash and expires > now()
    and seen > now() - interval '7 days' and seen < now() - interval '1 minute';
  select s.id, s.org_id, s.user_id, extract(epoch from s.expires)::bigint from auth_sessions s
    join users u on u.id = s.user_id
  where s.token_hash = p_hash and s.expires > now() and s.seen > now() - interval '7 days' and u.removed is null $$;

-- for what names a session without holding its token: an app's cookie, an open stream
create function homebot_session_alive(p_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from auth_sessions s join users u on u.id = s.user_id
    where s.id = p_id and s.expires > now() and s.seen > now() - interval '7 days' and u.removed is null) $$;

create function homebot_set_up() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$ select exists (select 1 from users) $$;

-- the first account, an organisation admin: only while there is nobody at all
create function homebot_first_admin(p_email text, p_name text, p_secret text) returns table (org_id uuid, user_id uuid)
language plpgsql security definer set search_path = public, pg_temp as $$
declare o uuid; u uuid;
begin
  lock table users in exclusive mode; -- two setups at once: the second sees the first's account
  if exists (select 1 from users) then return; end if;
  select id into o from orgs order by created limit 1;
  insert into users (org_id, email, name) values (o, p_email, p_name) returning id into u;
  insert into memberships (org_id, user_id, role) values (o, u, 'admin');
  insert into identities (org_id, user_id, provider, subject, secret) values (o, u, 'password', p_email, p_secret);
  return query select o, u;
end $$;
