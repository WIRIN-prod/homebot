// The database: home of identity, and of the copy of the chats. DATABASE_URL names its owner, who only runs the
// migrations; everything else connects as homebot_app, which owns nothing and so cannot switch row-level security off.
import crypto from 'node:crypto';
import fs from 'node:fs';
import pg from 'pg';
import { current, span } from '../lib/trace.js';
import { fail } from './check.js';

const MIGRATIONS = new URL('./migrations/', import.meta.url);
// shortcut: one role for the whole Postgres server; two Homebots on one server need the same owner password
const APP = 'homebot_app';
const LOCK = 4_846_626; // any number, the same in every Homebot process

// made from the owner's, so there is nothing more to set up and two processes agree on it
const appPassword = (ownerPassword) => crypto.createHmac('sha256', ownerPassword).update(APP).digest('hex');

export async function migrate(url, dir = MIGRATIONS) {
  const password = decodeURIComponent(new URL(url).password);
  if (!password) throw new Error('DATABASE_URL needs a password');
  // as long as the pool below waits: a busy server can take over 2 s to take a connection
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  client.on('error', () => {}); // the query under way reports it
  await client.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK]); // held until this connection ends
    await client.query(`do $$ begin create role ${APP} login; exception when duplicate_object or unique_violation then null; end $$`);
    const { rows: [role] } = await client.query(`select rolsuper or rolbypassrls or rolname = current_user as strong from pg_roles where rolname = '${APP}'`);
    if (role.strong) throw new Error(`the database user ${APP} must be an ordinary one, and not the one in DATABASE_URL`);
    // the lock above is per database and the role is the server's: another database's service may be writing it now
    for (let tries = 1; ; tries += 1) {
      try { await client.query(`alter role ${APP} login password '${appPassword(password)}'`); break; } catch (e) {
        if (tries === 10 || e.message !== 'tuple concurrently updated') throw e;
        await new Promise((ok) => setTimeout(ok, 50 * tries));
      }
    }
    await client.query('create table if not exists schema_migrations (id int primary key, applied timestamptz not null default now())');
    const done = new Set((await client.query('select id from schema_migrations')).rows.map((r) => r.id));
    for (const name of fs.readdirSync(dir).filter((f) => /^\d+_.*\.sql$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b))) {
      if (done.has(parseInt(name))) continue;
      try {
        await client.query('begin');
        await client.query(fs.readFileSync(new URL(name, dir), 'utf8'));
        await client.query('insert into schema_migrations (id) values ($1)', [parseInt(name)]);
        await client.query('commit');
      } catch (e) {
        await client.query('rollback').catch(() => {});
        throw new Error(`migration ${name} failed: ${e.message}`);
      }
    }
    // move-back.js switches these off for the version before, and a migration that already ran does not switch them on
    const { rows: off } = await client.query(`select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname in ('chats', 'items')
      and not c.relrowsecurity and exists (select 1 from schema_migrations where id = 8)`);
    for (const { relname } of off) await client.query(`alter table ${relname} enable row level security`);
  } finally { await client.end(); }
}

// only what belongs to a request or a turn: a span for each piece of the service's own housekeeping would bury those.
// The first word of the statement, never the statement: it may hold a value.
const measured = (operation, work) => (current() ? span(`db ${operation}`, { 'db.system.name': 'postgresql', 'db.operation.name': operation }, work, { kind: 'client' }) : work());

export function createDb(url) {
  let pool = null, writes = null, made = null;
  // migrates on first use, and again on the next one if that failed
  const ready = () => made ||= (async () => {
    await migrate(url);
    const own = new URL(url);
    own.username = APP;
    own.password = appPassword(decodeURIComponent(own.password));
    // every request asks who is asking: 4 connections held 200 people up (test/bench.sh). The wait is also for a free one
    // jit off: compiling a short query took longer than running it (half a second a search)
    const open = (max) => {
      const it = new pg.Pool({ connectionString: own.href, max, connectionTimeoutMillis: 10_000, query_timeout: 30_000, options: '-c jit=off' });
      it.on('error', (e) => console.error(`database: ${e.message}`)); // an idle connection that drops is not fatal
      return it;
    };
    pool = open(16);
    // whose things are, as the service writes it: every permission check waits for this, so it must not wait behind them
    writes = open(4); // one for each of the queues that write (tables.js, workspace.js)
  })().catch((e) => { made = null; throw e; });
  const connect = async () => { await ready(); return pool.connect(); };
  const asService = async (from, work) => {
    await ready();
    const client = await from().connect();
    let broken;
    try {
      await client.query("begin; select set_config('homebot.service', 'on', true)"); // one round trip
      const result = await work(client);
      await client.query('commit');
      return result;
    } catch (e) {
      await client.query('rollback').catch((lost) => { broken = lost; });
      throw e;
    } finally { client.release(broken); }
  };
  return {
    ready,
    connect,
    stats: () => pool && { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
    async query(sql, values) { await ready(); return measured(/^\s*([a-z]+)/i.exec(sql)?.[1].toUpperCase() || 'QUERY', async () => (await pool.query(sql, values)).rows); },
    // One transaction for one person: row-level security shows it only what they may see.
    // With no database it refuses, so nothing that asks who someone is can let them in.
    async as(who, work) { return measured('TRANSACTION', () => this.asNow(who, work)); },
    async asNow({ org, user = '' }, work) {
      if (!url) throw fail(503, 'Nobody can sign in: accounts need the database. Set DATABASE_URL for the agent service.');
      let client;
      try {
        client = await connect();
        await client.query('begin');
        await client.query("select set_config('homebot.org', $1, true), set_config('homebot.user', $2, true)", [org, user]);
      } catch (e) {
        client?.release(e);
        console.error(`database: ${e.message}`);
        throw fail(503, 'Nobody can sign in: the database cannot be reached. Check that it is running, then try again.');
      }
      let broken; // a connection that may still be in this person's transaction is thrown away, not used again
      try {
        const result = await work(client);
        await client.query('commit');
        return result;
      } catch (e) {
        await client.query('rollback').catch((lost) => { broken = lost; });
        throw e;
      } finally { client.release(broken); }
    },
    // for what the service does for nobody in particular (the copy of the chats, saving its memory): every owned row
    async service(work) { return measured('TRANSACTION', () => asService(() => pool, work)); },
    // the same, on the connections kept for it
    async serviceKept(work) { return measured('TRANSACTION', () => asService(() => writes, work)); },
    close: async () => { await Promise.all([pool?.end(), writes?.end()]); },
  };
}
