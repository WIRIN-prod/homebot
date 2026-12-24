-- A chat that runs in a team project's workspace says which project's (empty: its person's own workspace).
-- Whether people's own subscription sign-ins may drive Homebot's chats; not said yet: only in a one-person install.
alter table chats add column work text;
alter table orgs add column personal_signin boolean;
