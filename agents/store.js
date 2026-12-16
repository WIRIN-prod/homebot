// A copy of each chat in Postgres, so opening one does not read its whole transcript again.
// The agents' own files stay the source of truth: `version` says which state of them a copy was made from.
import pg from 'pg';
import { unmarked } from './ui-tools.js';

const SCHEMA = `
  create table if not exists chats (key text primary key, provider text not null, cwd text not null, title text not null,
    created bigint not null, version text not null, gone boolean not null default false, copied timestamptz not null default now());
  create table if not exists items (chat text not null references chats on delete cascade, seq int not null,
    id text not null, parent text not null, body json not null, primary key (chat, seq));`;
const clean = (text) => String(text || '').replaceAll('\u0000', '');

export function createStore(url) {
  const pool = new pg.Pool({ connectionString: url, max: 4, connectionTimeoutMillis: 2000, query_timeout: 30_000 });
  pool.on('error', (e) => console.error(`database: ${e.message}`)); // an idle connection that drops is not fatal
  let made = null;
  const query = async (sql, values) => {
    made ||= pool.query(SCHEMA).catch((e) => { made = null; throw e; });
    await made;
    return (await pool.query(sql, values)).rows;
  };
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
      await query('select 1');
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query(`insert into chats (key, provider, cwd, title, created, version) values ($1, $2, $3, $4, $5, $6)
          on conflict (key) do update set cwd = $3, title = $4, version = $6, gone = false, copied = now()`,
        [key, provider, clean(cwd), clean(title), Math.round(created) || 0, version]);
        await client.query('delete from items where chat = $1', [key]);
        for (let at = 0; at < items.length; at += 500) {
          const part = items.slice(at, at + 500);
          await client.query('insert into items select $1, * from unnest($2::int[], $3::text[], $4::text[], $5::json[])',
            [key, part.map((_, n) => at + n), part.map((i) => clean(i.id)), part.map((i) => clean(i.parent)), part.map((i) => JSON.stringify(i))]);
        }
        await client.query('commit');
      } catch (e) {
        await client.query('rollback').catch(() => {});
        throw e;
      } finally { client.release(); }
    },
    async chat(key) { const [r] = await query('select * from chats where key = $1', [key]); return r ? meta(r) : null; },
    async kept() { return (await query('select key from chats where not gone')).map((r) => r.key); },
    async gone(key) { await query('update chats set gone = true where key = $1', [key]); },
    async archived() { return (await query('select * from chats where gone')).map((r) => ({ ...meta(r), key: r.key })); },
    // chats where you or the agent said this, newest chat first, one line from each
    async search(text) {
      const q = String(text).trim().slice(0, 100);
      if (q.length < 2) return [];
      const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      // the copy is plain text to Postgres here, so a NUL in a message cannot stop the search
      const rows = await query(`select i.chat, i.body::text as body, c.title, c.cwd, c.provider, c.created from items i join chats c on c.key = i.chat
        where i.body::text ilike $1 order by c.created desc, i.seq limit 600`, [like]);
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
    close: () => pool.end(),
  };
}
