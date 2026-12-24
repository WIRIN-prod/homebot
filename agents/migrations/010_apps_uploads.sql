-- Apps and uploaded files get an owner. An app's code and data stay in its folder and an upload stays a file: these
-- rows say whose each is. An app's id is its address, so it is unique for the whole server.
create table apps (id text primary key, org_id uuid not null references orgs, user_id uuid not null, team_id uuid,
  shared boolean not null default false, created timestamptz not null default now()); -- shared: everyone in the organisation may open its page
create table uploads (id text primary key, org_id uuid not null references orgs, user_id uuid not null, team_id uuid,
  created timestamptz not null default now()); -- id: the file's name in the upload folder
select homebot_protect('apps'), homebot_protect('uploads');
create policy service on apps using (homebot_service()) with check (homebot_service());

-- the organisation a person is in, for what runs as them with no session of theirs (an agent's tools)
create function homebot_org_of(p_user uuid) returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select org_id from users where id = p_user and removed is null $$;

-- may the person signed in as this session open this app's page: theirs, their team's, shared with their
-- organisation, or they are its administrator
create function homebot_may_open(p_session uuid, p_app text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select homebot_session_alive(p_session) and exists (
    select 1 from auth_sessions s join memberships m on m.user_id = s.user_id join apps a on a.id = p_app and a.org_id = s.org_id
    where s.id = p_session and (a.shared or m.role = 'admin' or case when a.team_id is null then a.user_id = s.user_id
      else exists (select 1 from team_members tm where tm.team_id = a.team_id and tm.user_id = s.user_id) end)) $$;
