-- one export being made for each person at a time
update exports set state = 'failed', problem = 'Ask again.' where state = 'queued';
create unique index exports_queued on exports (org_id, user_id) where state = 'queued';

-- a deletion under way: it is not cancelled, and whose it is cannot be brought back until it is done
alter table deletions add column started timestamptz;
create function homebot_deleting() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from deletions where kind = tg_argv[0] and target = old.id and started is not null and done is null) then
    raise exception 'Its data is being deleted.' using errcode = 'HB001';
  end if;
  return new;
end $$;
create trigger deleting before update on users for each row when (old.removed is not null and new.removed is null) execute function homebot_deleting('person');
create trigger deleting before update on teams for each row when (old.archived is not null and new.archived is null) execute function homebot_deleting('team');

-- the host workspace can always be switched off; only the first start (and upgrade.js) switches it on
create or replace function homebot_keep_host_workspace(p_kept boolean) returns void language sql security definer set search_path = public, pg_temp as $$
  update orgs set host_workspace = p_kept where id = (select id from orgs order by created limit 1) and (host_workspace is null or not p_kept) $$;
