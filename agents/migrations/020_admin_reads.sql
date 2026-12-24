-- Administrators read members' chats (the owner's decision), and the audit log is shown, exported and cleared.
-- A chat keeps the project it is in and whose team's that was then; both must still hold for the team's lead to read it.
alter table chats add column project text, add column project_team uuid;
create policy leads_read on chats for select using (org_id = (select homebot_org()) and exists (
  select 1 from projects p join homebot_teams() h on h.team_id = p.team_id and h.role = 'admin'
  where p.org_id = chats.org_id and p.id = chats.project and p.team_id = chats.project_team));

-- when this person was told that administrators can read their chats
alter table users add column told_reads timestamptz;

-- clearing leaves a record of itself in each log it cleared
create or replace function homebot_audit_purge() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare o record; upto bigint; h bytea; n int; gone int := 0;
begin
  for o in select c.org_id, g.audit_days from audit_chain c join orgs g on g.id = c.org_id for update of c loop
    select id, hash into upto, h from audit where org_id = o.org_id and at < now() - make_interval(days => o.audit_days) order by id desc limit 1;
    continue when not found;
    delete from audit where org_id = o.org_id and id <= upto;
    get diagnostics n = row_count;
    gone := gone + n;
    update audit_chain set start = h where org_id = o.org_id;
    insert into audit (org_id, actor, action, target) values (o.org_id, 'server', 'audit.purge', format('rows=%s days=%s', n, o.audit_days));
  end loop;
  return gone;
end $$;
