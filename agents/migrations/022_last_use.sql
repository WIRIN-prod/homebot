-- When each person last used Homebot, for the access list. Sessions are deleted at sign-out, so it is kept on the person.
alter table users add column seen timestamptz;
update users u set seen = (select max(s.seen) from auth_sessions s where s.user_id = u.id and not s.pending);

create function homebot_used() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin update users set seen = greatest(seen, new.seen) where id = new.user_id; return null; end $$;
create trigger used after insert or update of seen, pending on auth_sessions
  for each row when (not new.pending) execute function homebot_used();
