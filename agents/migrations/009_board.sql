-- Tickets, boards, workflows, drafts and pipelines get an owner, kept as the other records of the service's memory are.
do $$ declare t text; begin
  foreach t in array array['tickets', 'boards', 'workflows', 'workflow_drafts', 'ticket_drafts', 'pipelines', 'pipeline_runs'] loop
    execute format('create table %I (id text not null, org_id uuid not null default homebot_default_org() references orgs,
      user_id uuid not null, team_id uuid, pos bigint not null default 0, body json not null, primary key (org_id, id))', t);
    perform homebot_protect(t::regclass);
    execute format('create policy service on %I using (homebot_service()) with check (homebot_service())', t);
    execute format('create trigger filed before insert on %I for each row execute function homebot_filed()', t);
  end loop;
end $$;

-- may this person work in this project now: what a run asks before it goes on as whoever started it
create function homebot_may_work(p_user uuid, p_project text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from users u join memberships m on m.user_id = u.id join projects p on p.org_id = u.org_id and p.id = p_project
    where u.id = p_user and u.removed is null and (m.role = 'admin' or case when p.team_id is null then p.user_id = u.id
      else exists (select 1 from team_members tm join teams t on t.id = tm.team_id
        where tm.team_id = p.team_id and tm.user_id = u.id and tm.role <> 'viewer' and t.archived is null) end)) $$;
