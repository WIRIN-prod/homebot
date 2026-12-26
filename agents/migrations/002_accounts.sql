-- Organisations, people, teams and their sign-ins. Tokens are kept as hashes only.
create table orgs (id uuid primary key default gen_random_uuid(), name text not null, created timestamptz not null default now());
insert into orgs (name) values ('Homebot');

create table users (id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, email text not null,
  name text not null default '', created timestamptz not null default now(), removed timestamptz, unique (org_id, id));
create unique index users_email on users (lower(email)); -- an address is one person in the whole install

create table memberships (org_id uuid not null, user_id uuid not null, role text not null check (role in ('admin', 'member', 'viewer')),
  created timestamptz not null default now(), primary key (org_id, user_id),
  foreign key (org_id, user_id) references users (org_id, id) on delete cascade);

-- a way to sign in: 'password' now (secret is its hash), company sign-in later
create table identities (org_id uuid not null, user_id uuid not null, provider text not null, subject text not null, secret text,
  created timestamptz not null default now(), primary key (provider, subject),
  foreign key (org_id, user_id) references users (org_id, id) on delete cascade);

create table teams (id uuid primary key default gen_random_uuid(), org_id uuid not null references orgs, name text not null,
  created timestamptz not null default now(), unique (org_id, id), unique (org_id, name));

create table team_members (org_id uuid not null, team_id uuid not null, user_id uuid not null,
  role text not null check (role in ('admin', 'member', 'viewer')), created timestamptz not null default now(), primary key (team_id, user_id),
  foreign key (org_id, team_id) references teams (org_id, id) on delete cascade,
  foreign key (org_id, user_id) references users (org_id, id) on delete cascade);

create table auth_sessions (id uuid primary key default gen_random_uuid(), token_hash bytea not null unique, org_id uuid not null,
  user_id uuid not null, created timestamptz not null default now(), seen timestamptz not null default now(), expires timestamptz not null,
  address text not null default '', agent text not null default '',
  foreign key (org_id, user_id) references users (org_id, id) on delete cascade);

create table invitations (id uuid primary key default gen_random_uuid(), token_hash bytea not null unique, org_id uuid not null references orgs,
  email text not null, role text not null check (role in ('admin', 'member', 'viewer')),
  team_id uuid, team_role text check (team_role in ('admin', 'member', 'viewer')), invited_by uuid,
  created timestamptz not null default now(), expires timestamptz not null, used timestamptz,
  foreign key (org_id, team_id) references teams (org_id, id) on delete cascade,
  foreign key (org_id, invited_by) references users (org_id, id));

create table resets (token_hash bytea primary key, org_id uuid not null, user_id uuid not null,
  created timestamptz not null default now(), expires timestamptz not null, used timestamptz,
  foreign key (org_id, user_id) references users (org_id, id) on delete cascade);

-- Who a transaction is for, set by the service (db.js). Unset means nobody, and nobody sees nothing.
create function homebot_org() returns uuid language sql stable as $$ select nullif(current_setting('homebot.org', true), '')::uuid $$;
create function homebot_user() returns uuid language sql stable as $$ select nullif(current_setting('homebot.user', true), '')::uuid $$;
-- runs as the tables' owner, so the policies that ask it do not ask themselves
create function homebot_admin() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from memberships m join users u on u.id = m.user_id
    where m.org_id = homebot_org() and m.user_id = homebot_user() and m.role = 'admin' and u.removed is null) $$;

alter table orgs enable row level security;
create policy own on orgs using (id = homebot_org());
grant select, update on orgs to homebot_app;

do $$ declare t text; begin
  foreach t in array array['users', 'memberships', 'teams', 'team_members', 'invitations', 'identities', 'auth_sessions', 'resets'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to homebot_app', t);
  end loop;
  foreach t in array array['users', 'memberships', 'teams', 'team_members', 'invitations'] loop
    execute format('create policy own on %I using (org_id = homebot_org())', t);
  end loop;
  foreach t in array array['identities', 'auth_sessions', 'resets'] loop
    execute format('create policy own on %I using (org_id = homebot_org() and (user_id = homebot_user() or homebot_admin()))', t);
  end loop;
end $$;
