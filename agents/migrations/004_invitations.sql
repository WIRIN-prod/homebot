-- Invitations and password resets. As at sign-in, whoever follows a link is not known yet, so these run as the tables'
-- owner and each answers for one token. A token works once: the update that marks it used is what takes it.

-- only an organisation admin sees or changes invitations
drop policy own on invitations;
create policy own on invitations using (org_id = homebot_org() and homebot_admin());

create function homebot_invitation(p_hash bytea) returns table (email text, role text)
language sql stable security definer set search_path = public, pg_temp as $$
  select i.email, i.role from invitations i where i.token_hash = p_hash and i.used is null and i.expires > now() $$;

-- the account is made for the invited address, never one the visitor names
create function homebot_join(p_hash bytea, p_name text, p_secret text) returns table (org_id uuid, user_id uuid)
language plpgsql security definer set search_path = public, pg_temp as $$
declare i invitations; u uuid;
begin
  update invitations v set used = now() where v.token_hash = p_hash and v.used is null and v.expires > now() returning v.* into i;
  if not found or exists (select 1 from users x where lower(x.email) = i.email) then return; end if;
  insert into users (org_id, email, name) values (i.org_id, i.email, p_name) returning id into u;
  insert into memberships (org_id, user_id, role) values (i.org_id, u, i.role);
  insert into identities (org_id, user_id, provider, subject, secret) values (i.org_id, u, 'password', i.email, p_secret);
  if i.team_id is not null then
    insert into team_members (org_id, team_id, user_id, role) values (i.org_id, i.team_id, u, coalesce(i.team_role, 'member'));
  end if;
  return query select i.org_id, u;
end $$;

create function homebot_reset_alive(p_hash bytea) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from resets r join users u on u.id = r.user_id
    where r.token_hash = p_hash and r.used is null and r.expires > now() and u.removed is null) $$;

-- sets the password, ends every session and every other link of that person, and says which address it was
create function homebot_reset(p_hash bytea, p_secret text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare who uuid; address text;
begin
  update resets r set used = now() where r.token_hash = p_hash and r.used is null and r.expires > now()
    and exists (select 1 from users u where u.id = r.user_id and u.removed is null) returning r.user_id into who;
  if not found then return null; end if;
  update identities set secret = p_secret where user_id = who and provider = 'password' returning subject into address;
  delete from auth_sessions where user_id = who;
  delete from resets where user_id = who and token_hash <> p_hash;
  return address;
end $$;
