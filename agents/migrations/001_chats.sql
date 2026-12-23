-- The copy of the chats, as it was made before there were migrations: "if not exists" adopts such a database as it is.
create table if not exists chats (key text primary key, provider text not null, cwd text not null, title text not null,
  created bigint not null, version text not null, gone boolean not null default false, copied timestamptz not null default now());
create table if not exists items (chat text not null references chats on delete cascade, seq int not null,
  id text not null, parent text not null, body json not null, primary key (chat, seq));
grant select, insert, update, delete on chats, items to homebot_app;
