-- Removing and suspending a person. `removed` means no access since then, which every sign-in lookup already refuses;
-- a suspended person is one of those who may be let back in.
alter table users add column suspended boolean not null default false;

-- a removed person's address is free to be invited again; a suspended one's is still theirs
drop index users_email;
create unique index users_email on users (lower(email)) where removed is null or suspended;

create or replace function homebot_join(p_hash bytea, p_name text, p_secret text) returns table (org_id uuid, user_id uuid)
language plpgsql security definer set search_path = public, pg_temp as $$
declare i invitations; u uuid;
begin
  update invitations v set used = now() where v.token_hash = p_hash and v.used is null and v.expires > now() returning v.* into i;
  if not found or exists (select 1 from users x where lower(x.email) = i.email and (x.removed is null or x.suspended)) then return; end if;
  insert into users (org_id, email, name) values (i.org_id, i.email, p_name) returning id into u;
  insert into memberships (org_id, user_id, role) values (i.org_id, u, i.role);
  insert into identities (org_id, user_id, provider, subject, secret) values (i.org_id, u, 'password', i.email, p_secret);
  if i.team_id is not null then
    insert into team_members (org_id, team_id, user_id, role) values (i.org_id, i.team_id, u, coalesce(i.team_role, 'member'));
  end if;
  return query select i.org_id, u;
end $$;
