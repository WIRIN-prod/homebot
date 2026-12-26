-- A project's budget goes where its project goes: it takes the new team, and ends with the project.
create function homebot_project_budgets() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    delete from budgets where org_id = old.org_id and scope = 'project' and project = old.id;
    return old;
  end if;
  update budgets set team_id = new.team_id where org_id = new.org_id and scope = 'project' and project = new.id;
  return new;
end $$;
create trigger budgets_move after update of team_id on projects for each row when (old.team_id is distinct from new.team_id) execute function homebot_project_budgets();
create trigger budgets_gone after delete on projects for each row execute function homebot_project_budgets();
-- those already left behind
delete from budgets b where b.scope = 'project' and not exists (select 1 from projects p where p.org_id = b.org_id and p.id = b.project);
update budgets b set team_id = p.team_id from projects p where b.scope = 'project' and p.org_id = b.org_id and p.id = b.project and b.team_id is distinct from p.team_id;
