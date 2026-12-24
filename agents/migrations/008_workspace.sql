-- Projects, open chats, scheduled messages, notices and the copy of the chats get an owner.
-- The service's own copying (which acts for nobody) says so for its transaction: db.js service().
create function homebot_service() returns boolean language sql stable as $$ select coalesce(current_setting('homebot.service', true), '') = 'on' $$;
create function homebot_default_org() returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(homebot_org(), (select id from orgs order by created limit 1)) $$;

-- a record is of its person's organisation, whoever writes it
create function homebot_filed() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.user_id is not null then new.org_id := coalesce((select org_id from users where id = new.user_id), new.org_id); end if;
  return new;
end $$;

-- a row of each is one record of the service's memory; `body` is json, not jsonb, which refuses a NUL or half an emoji
do $$ declare t text; begin
  foreach t in array array['projects', 'open_chats', 'schedules', 'notices', 'settings'] loop
    execute format('create table %I (id text not null, org_id uuid not null default homebot_default_org() references orgs,
      user_id uuid not null, team_id uuid, pos bigint not null default 0, body json not null, primary key (org_id, id))', t);
    perform homebot_protect(t::regclass);
    execute format('create policy service on %I using (homebot_service()) with check (homebot_service())', t);
    execute format('create trigger filed before insert on %I for each row execute function homebot_filed()', t);
  end loop;
end $$;

-- a chat with no person is one only the agents' own files know: it is the owner's (the administrator's, to the database)
alter table chats add column org_id uuid not null default homebot_default_org() references orgs, add column user_id uuid, add column team_id uuid;
select homebot_protect('chats');
create policy service on chats using (homebot_service()) with check (homebot_service());
create trigger filed before insert on chats for each row execute function homebot_filed();
alter table items enable row level security;
create policy of_chat on items using (exists (select 1 from chats c where c.key = items.chat));
