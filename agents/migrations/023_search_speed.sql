-- Searching what was said, at 200 people and a million messages (test/bench.sh). The same rows are allowed as before.
-- which chats are yours is worked out once for a query, not again for every message
alter policy of_chat on items using (chat in (select c.key from chats c));
-- they only read who the transaction is for, so a search may be shared between processors
alter function homebot_org() parallel safe;
alter function homebot_user() parallel safe;
alter function homebot_service() parallel safe;
alter function homebot_admin() parallel safe;
alter function homebot_teams() parallel safe;
