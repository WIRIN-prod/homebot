// A copy of each chat in Postgres, so opening one does not read its whole transcript again.
// The agents' own files stay the source of truth: `version` says which state of them a copy was made from.
import { unmarked } from './ui-tools.js';

const clean = (text) => String(text || '').replaceAll('\u0000', '');

export function createStore(db) { // db.js
  const query = (sql, values) => db.service(async (c) => (await c.query(sql, values)).rows);
  const meta = (r) => ({ id: r.key.slice(r.key.indexOf(':') + 1), provider: r.provider, cwd: r.cwd, title: r.title, created: Number(r.created), version: r.version, gone: r.gone });
  return {
    // the copy's items; with a version, only if it was made from that one
    async load(key, version) {
      const [chat] = await query('select version from chats where key = $1', [key]);
      if (!chat || (version !== undefined && chat.version !== version)) return null;
      // `body` is json, not jsonb, which would refuse the NUL a command's output can hold
      return (await query('select body from items where chat = $1 order by seq', [key])).map((r) => r.body);
    },
    async save(key, { provider, cwd, title, created }, version, items) {
      await db.service(async (client) => {
        await client.query(`insert into chats (key, provider, cwd, title, created, version) values ($1, $2, $3, $4, $5, $6)
          on conflict (key) do update set cwd = $3, title = $4, version = $6, gone = false, copied = now()`,
        [key, provider, clean(cwd), clean(title), Math.round(created) || 0, version]);
        await client.query('delete from items where chat = $1', [key]);
        for (let at = 0; at < items.length; at += 500) {
          const part = items.slice(at, at + 500);
          await client.query('insert into items select $1, * from unnest($2::int[], $3::text[], $4::text[], $5::json[])',
            [key, part.map((_, n) => at + n), part.map((i) => clean(i.id)), part.map((i) => clean(i.parent)), part.map((i) => JSON.stringify(i))]);
        }
      });
    },
    // whose a chat is, said when it starts: copying it later keeps this
    // `from`: handing over, who it was. Otherwise a chat that is somebody's stays theirs
    async own(key, { by, team, work, project, lead }, { provider, cwd, title, created }, from = null) {
      const rows = await db.serviceKept(async (c) => (await c.query(`insert into chats (key, provider, cwd, title, created, version, user_id, team_id, work, project, project_team) values ($1, $2, $3, $4, $5, '', $6, $7, $8, $9, $10)
        on conflict (key) do update set user_id = $6, team_id = $7, work = coalesce($8, chats.work), project = $9, project_team = $10
        where chats.user_id is null or chats.user_id = $6 or chats.user_id = $11 returning key`, [key, provider, clean(cwd), clean(title), Math.round(created) || 0, by || null, team || null, work || null, project || null, lead || null, from])).rows);
      if (!rows.length) throw new Error(`${key} is somebody else’s chat: its owner was not changed.`);
    },
    async owners() { return (await query('select key, user_id, team_id, work, project, project_team from chats where user_id is not null')).map((r) => [r.key, { by: r.user_id, ...(r.team_id ? { team: r.team_id } : {}), ...(r.work ? { work: r.work } : {}), ...(r.project ? { project: r.project, lead: r.project_team } : {}) }]); },
    // an agent's chats as they are kept, for agents whose files are not read for the list (workspaces)
    async listed(provider) { return (await query('select * from chats where not gone and provider = $1 order by created desc limit 500', [provider])).map((r) => ({ ...meta(r), updated: Number(r.created) })); },
    async chat(key) { const [r] = await query('select * from chats where key = $1', [key]); return r ? meta(r) : null; },
    async keys() { return (await query('select key from chats')).map((r) => r.key); },
    async kept() { return (await query('select key from chats where not gone')).map((r) => r.key); },
    async gone(key) { await query('update chats set gone = true where key = $1', [key]); },
    async archived() { return (await query('select * from chats where gone')).map((r) => ({ ...meta(r), key: r.key })); },
    // chats where you or the agent said this, newest chat first, one line from each.
    // `who`: the person asking, so that the database leaves out what is not theirs. `others`: leave out their own.
    async search(text, who = null, others = false) {
      const q = String(text).trim().slice(0, 100);
      if (q.length < 2) return [];
      const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      // the copy is plain text to Postgres here, so a NUL in a message cannot stop the search
      const ask = who ? (sql, values) => db.as(who, async (c) => (await c.query(sql, values)).rows) : query;
      // for words in ASCII, "C" folds the same letters and reads a million messages three times as fast (test/bench.sh)
      const fold = /^[\x20-\x7e]*$/.test(q) ? 'collate "C"' : '';
      const rows = await ask(`select i.chat, i.body::text as body, c.title, c.cwd, c.provider, c.created from items i join chats c on c.key = i.chat
        where i.body::text ${fold} ilike $1 ${others ? 'and c.user_id is distinct from $2' : ''} order by c.created desc, i.seq limit 600`, others ? [like, who.user] : [like]);
      const seen = new Map();
      for (const r of rows) {
        if (seen.has(r.chat)) continue;
        let item;
        try { item = JSON.parse(r.body); } catch { continue; }
        if (typeof item.text === 'string') item.text = unmarked(item.text); // an act element's answer is searched and shown without its mark
        const at = typeof item.text === 'string' && ['user', 'assistant'].includes(item.kind) ? item.text.toLowerCase().indexOf(q.toLowerCase()) : -1;
        if (at < 0) continue;
        const flat = (s) => s.replace(/\s+/g, ' ');
        seen.set(r.chat, { key: r.chat, provider: r.provider, cwd: r.cwd, title: r.title, created: Number(r.created),
          snippet: `${at > 60 ? '…' : ''}${flat(item.text.slice(Math.max(0, at - 60), at + q.length + 100))}` });
      }
      return [...seen.values()].slice(0, 30);
    },
    // other people's chats as the database shows them to `who`: which and whose, never what was said
    async others(who) {
      return db.as(who, async (c) => (await c.query(`select c.key, c.provider, c.created, c.project, c.user_id, coalesce(nullif(u.name, ''), u.email) as person
        from chats c left join users u on u.id = c.user_id where c.user_id is distinct from $1 order by c.created desc limit 500`, [who.user])).rows
        .map((r) => ({ key: r.key, provider: r.provider, created: Number(r.created), project: r.project, by: r.user_id, person: r.person })));
    },
    close: () => db.close(),
  };
}
