-- The audit log. homebot_app adds and reads rows and can do nothing else to them; each row carries a hash of the one
-- before it in its organisation (audit-check.js looks for breaks). Only homebot_audit_purge() removes rows.
alter table orgs add column audit_days int not null default 365 check (audit_days >= 90);

create sequence audit_ids;
create table audit (
  id bigint primary key, org_id uuid not null references orgs, at timestamptz not null,
  actor text not null default 'person' check (actor in ('person', 'agent', 'run', 'server')),
  user_id uuid, ref text not null default '', team_id uuid, action text not null, target text not null default '',
  result text not null default 'allowed' check (result in ('allowed', 'failed', 'refused')),
  address text not null default '', session uuid, request uuid, prev bytea not null, hash bytea not null);
create index audit_of on audit (org_id, id);
-- where each organisation's chain begins (moved on by the purge) and ends
create table audit_chain (org_id uuid primary key references orgs, start bytea not null default '', last bytea not null default '');
alter table audit_chain enable row level security;

create function homebot_audit_hash(a audit) returns bytea language sql stable as $$
  select sha256(a.prev || convert_to(jsonb_build_array(a.id, a.org_id, extract(epoch from a.at), a.actor, a.user_id, a.ref,
    a.team_id, a.action, a.target, a.result, a.address, a.session, a.request)::text, 'UTF8')) $$;

-- the id, the time and the hashes are never the writer's to choose
create function homebot_audit_link() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.org_id := coalesce(new.org_id, homebot_org(), (select org_id from users where id = new.user_id), (select id from orgs order by created limit 1));
  insert into audit_chain (org_id) values (new.org_id) on conflict do nothing;
  -- held until the transaction ends, so two rows never follow the same one
  select last into new.prev from audit_chain where org_id = new.org_id for update;
  new.id := nextval('audit_ids');
  new.at := clock_timestamp();
  new.hash := homebot_audit_hash(new);
  update audit_chain set last = new.hash where org_id = new.org_id;
  return new;
end $$;
create trigger link before insert on audit for each row execute function homebot_audit_link();

-- removes only what is older than the organisation keeps, oldest first, so what is left still checks
create function homebot_audit_purge() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare o record; upto bigint; h bytea; n int; gone int := 0;
begin
  for o in select c.org_id, g.audit_days from audit_chain c join orgs g on g.id = c.org_id for update of c loop
    select id, hash into upto, h from audit where org_id = o.org_id and at < now() - make_interval(days => o.audit_days) order by id desc limit 1;
    continue when not found;
    delete from audit where org_id = o.org_id and id <= upto;
    get diagnostics n = row_count;
    gone := gone + n;
    update audit_chain set start = h where org_id = o.org_id;
  end loop;
  return gone;
end $$;

alter table audit enable row level security;
create policy add on audit for insert with check (true); -- a failed sign-in is nobody's yet
create policy admins_read on audit for select using (org_id = homebot_org() and homebot_admin());
grant select, insert on audit to homebot_app;
