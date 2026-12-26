// Stored secrets. Each value is encrypted (AES-256-GCM) with its own data key, and that key with the master key, which
// is kept in a file or the environment. Organisation, owner, name and row id are bound into both, so a row copied or
// moved to another owner does not open. A value can be replaced or removed, never shown; `read` is the only way to one.
// Replace the master key with:  node --env-file="$HOME/.config/homebot/agents.env" agents/rotate-key.js
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fail } from './check.js';
import { remember } from './hide.js';

export const KINDS = ['person', 'team', 'project', 'app', 'org'];
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/;
const VALUE_MAX = 64_000;
const APP_NAME = /^[a-z0-9-]{1,60}$/; // what an app's code can ask for (apps.js)
const OWN = 'two-step.'; // names Homebot keeps for itself: not listed, and nobody sets or removes them

// ---- encryption ----

function seal(key, bound, plain) {
  const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(bound);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
function open(key, bound, sealed) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12), { authTagLength: 16 });
  decipher.setAAD(bound);
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
}
const boundTo = (row) => Buffer.from(JSON.stringify([row.org_id, row.kind, row.owner, row.name, row.id]));

export function encrypt(master, row, value) {
  const key = crypto.randomBytes(32), bound = boundTo(row);
  return { value: seal(key, bound, Buffer.from(value)), data_key: seal(master, bound, key), master: keyId(master) };
}
export function decrypt(master, row) {
  const bound = boundTo(row);
  return open(open(master, bound, row.data_key), bound, row.value).toString('utf8');
}

// ---- the master key ----

export const keyId = (key) => crypto.createHash('sha256').update('homebot master key').update(key).digest('hex').slice(0, 16);
function parseKey(text) {
  const key = Buffer.from(text.trim(), 'base64');
  if (key.length !== 32) throw fail(503, 'The master key is not valid: it is 32 random bytes in base64.');
  return key;
}
// master.key lives beside the service's other state, unless said otherwise
export const keyFile = (env = process.env) => env.HOMEBOT_MASTER_KEY_FILE
  || path.join(path.dirname(env.AGENTS_STATE || path.join(os.homedir(), '.config/homebot/workspace.json')), 'master.key');

// The keys there are, the one to write with first (a second one only while the key is being replaced). Read each time,
// so a replaced key counts without a restart. A key service would go here.
export function keyRing({ env = '', file = '' }) {
  return () => {
    if (env) return [parseKey(env)];
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw fail(503, `The master key cannot be read (${file}): ${e.code}`);
    }
    const keys = text.split('\n').filter((line) => line.trim()).map(parseKey);
    if (!keys.length) throw fail(503, `The master key file is empty: ${file}`);
    return keys;
  };
}
// only ever makes a file that is not there
function makeKey(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try { fs.writeFileSync(file, `${crypto.randomBytes(32).toString('base64')}\n`, { mode: 0o600, flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}

const NO_KEY = 'Secrets are stored but the master key is missing. Put master.key back (or set HOMEBOT_MASTER_KEY); nothing is written until then.';
const WRONG_KEY = 'This master key is not the one the stored secrets were made with. Put the right one back; nothing is written until then.';

// ---- the store ----

// `access`: access.js, who may do what on which records. `record`: audit.js. `env`/`file`: where the master key is.
export function createSecrets({ db, access, record = async () => {}, env = '', file = '' }) {
  const ring = keyRing({ env, file });
  const stored = async (c) => (await c.query('select homebot_secret_masters() as id')).rows.map((r) => r.id);
  function keysFor(masters) {
    const keys = ring();
    if (masters.length && !keys.length) throw fail(503, NO_KEY);
    if (!masters.every((id) => keys.some((k) => keyId(k) === id))) throw fail(503, WRONG_KEY);
    return keys;
  }

  // whose it is, checked, with the owner filled in where it goes without saying
  function which(who, { kind, owner, name }) {
    if (!KINDS.includes(kind)) throw fail(400, 'Say whose secret it is.');
    if (kind === 'person') owner ||= who.user;
    if (kind === 'org') owner ||= who.org;
    if (typeof owner !== 'string' || !owner || owner.length > 200) throw fail(400, 'Say whose secret it is.');
    if (typeof name !== 'string' || !NAME.test(name) || name.startsWith(OWN)) throw fail(400, 'A name starts with a letter and has letters, numbers, dots, dashes and underscores.');
    if (kind === 'app' && name !== 'x' && !APP_NAME.test(name)) throw fail(400, 'An app’s secret has lowercase letters, digits and dashes.');
    return { kind, owner, name };
  }
  // the first check; row-level security (homebot_secret) is the second
  function allowed(me, who, { kind, owner }, manage) {
    if (!me.can('secrets')) return false;
    if (kind === 'person') return owner === who.user;
    if (kind === 'org') return owner === who.org && (!manage || me.can('providers'));
    if (kind === 'team') return manage ? me.can('secrets.team') && me.leads(owner) : me.canJoin(owner);
    if (kind === 'app') return me.useApp(owner);
    return manage ? me.runsWork(owner) : me.useWork(owner);
  }
  const AT = 'org_id = $1 and kind = $2 and owner = $3 and name = $4';
  const at = (who, s) => [who.org, s.kind, s.owner, s.name];

  // the write itself, once it has been decided that it may happen
  async function save(c, org, s, value, by) {
    await c.query('lock table secrets in row exclusive mode'); // the key is read after this, so never one being retired
    let keys = keysFor(await stored(c));
    if (!keys.length) {
      if (!file) throw fail(503, 'There is no master key.');
      makeKey(file);
      keys = ring();
    }
    const old = (await c.query(`select id from secrets where ${AT}`, [org, s.kind, s.owner, s.name])).rows[0];
    const row = { id: old?.id || crypto.randomUUID(), org_id: org, ...s };
    const sealed = encrypt(keys[0], row, value);
    await c.query(`insert into secrets (id, org_id, kind, owner, name, value, data_key, master, updated_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      on conflict (org_id, kind, owner, name) do update set value = $6, data_key = $7, master = $8, updated_by = $9, updated = now()`,
    [row.id, org, s.kind, s.owner, s.name, sealed.value, sealed.data_key, sealed.master, by]);
  }
  function opened(row) {
    const keys = ring(), key = keys.find((k) => keyId(k) === row.master);
    if (!key) throw fail(503, keys.length ? WRONG_KEY : NO_KEY);
    try { return decrypt(key, row); } catch { throw fail(500, `The secret ${row.name} does not open: its stored row was changed.`); }
  }
  const entryFor = (org, s, more) => ({ action: 'secret.use', org, target: `kind=${s.kind} owner=${s.owner} name=${s.name}`, ...more });
  const listeners = [];
  const changed = async (org, s) => { for (const fn of listeners) await fn(org, s); };

  // For the service's own work, where no person asks (apps, mail, sign-in codes): whoever calls has decided it may
  // happen. `org` is whose. Each value handed out is in the audit log, like `read`.
  const own = {
    async get(org, s) {
      const [row] = await db.service(async (c) => (await c.query(`select * from secrets where ${AT}`, [org, s.kind, s.owner, s.name])).rows);
      if (!row) return undefined;
      const value = opened(row);
      await record(entryFor(org, s, { actor: 'server' }));
      await db.service((c) => c.query('update secrets set used = now() where id = $1', [row.id]));
      remember(value);
      return value;
    },
    async put(org, s, value) {
      if (!value || value.length > VALUE_MAX) throw fail(400, `Give a value, up to ${VALUE_MAX / 1000},000 characters.`);
      await db.service((c) => save(c, org, s, value, null));
      remember(value);
    },
    drop: (org, s) => db.service((c) => c.query(`delete from secrets where ${AT}`, [org, s.kind, s.owner, s.name])),
    names: async (org, kind, owner) => (await db.service((c) => c.query('select name from secrets where org_id = $1 and kind = $2 and owner = $3', [org, kind, owner]))).rows.map((r) => r.name),
  };

  return {
    own,
    // told after someone set or removed one: (org, { kind, owner, name })
    onChange: (fn) => { listeners.push(fn); },
    // what is wrong with the master key, or null
    async check() {
      try { keysFor(await db.service(stored)); return null; } catch (e) { return e.message; }
    },
    // what they may set, replace and remove: names and dates, never a value
    async list(who) {
      const me = await access(who);
      const rows = (await db.as(who, (c) => c.query(`select s.kind, s.owner, s.name, s.updated, s.used, u.email as by
        from secrets s left join users u on u.id = s.updated_by order by s.kind, s.owner, s.name`))).rows;
      return rows.filter((s) => !s.name.startsWith(OWN) && allowed(me, who, s, true));
    },
    // makes or replaces
    async set(who, body) {
      const s = which(who, body), { value } = body;
      if (typeof value !== 'string' || !value || value.length > VALUE_MAX) throw fail(400, `Give a value, up to ${VALUE_MAX / 1000},000 characters.`);
      if (!allowed(await access(who), who, s, true)) throw fail(403, 'You may not set secrets there.');
      try {
        await db.as(who, (c) => save(c, who.org, s, value, who.user));
      } catch (e) {
        if (e.code === '42501') throw fail(403, 'You may not set secrets there.');
        if (e.code === '23505') throw fail(409, 'Someone else just saved it. Try again.');
        throw e;
      }
      await changed(who.org, s);
    },
    async remove(who, body) {
      const s = which(who, body);
      if (!allowed(await access(who), who, s, true)) throw fail(403, 'You may not remove secrets there.');
      const { rowCount } = await db.as(who, (c) => c.query(`delete from secrets where ${AT}`, at(who, s)));
      if (!rowCount) throw fail(404, 'No such secret.');
      await changed(who.org, s);
    },
    // whether there is one they may use, without using it
    async has(who, body) {
      const s = which(who, body);
      return allowed(await access(who), who, s, false) && !!(await db.as(who, (c) => c.query(`select 1 from secrets where ${AT}`, at(who, s)))).rows.length;
    },
    // when the one they may use was last set, or '' where there is none for them now
    async stamp(who, body) {
      const s = which(who, body);
      if (!allowed(await access(who), who, s, false)) return '';
      return (await db.as(who, (c) => c.query(`select updated::text as at from secrets where ${AT}`, at(who, s)))).rows[0]?.at || '';
    },
    // the names of one owner's that may be used, for work that is given them all
    async usable(who, { kind, owner }) {
      const s = which(who, { kind, owner, name: 'x' });
      if (!allowed(await access(who), who, s, false)) return [];
      return (await db.as(who, (c) => c.query('select name from secrets where org_id = $1 and kind = $2 and owner = $3', [who.org, s.kind, s.owner]))).rows.map((r) => r.name);
    },
    // The one way to a value: for work done for `who`, who must be allowed to use it. Each try is in the audit log,
    // and a value that cannot be recorded is not handed out.
    async read(who, body, { actor = 'person' } = {}) {
      const s = which(who, body);
      const entry = { action: 'secret.use', actor, user: who.user, org: who.org, team: s.kind === 'team' ? s.owner : undefined, target: `kind=${s.kind} owner=${s.owner} name=${s.name}` };
      const find = async () => (await db.as(who, (c) => c.query(`select * from secrets where ${AT}`, at(who, s)))).rows[0];
      let row = allowed(await access(who), who, s, false) ? await find() : null;
      if (!row) {
        await record({ ...entry, result: 'refused' });
        throw fail(404, 'No such secret.');
      }
      const keyOf = () => ring().find((k) => keyId(k) === row.master);
      let value;
      try {
        let key = keyOf();
        if (!key) { row = await find() || row; key = keyOf(); } // the master key was being replaced just then
        if (!key) throw fail(503, ring().length ? WRONG_KEY : NO_KEY);
        value = decrypt(key, row);
      } catch (e) {
        await record({ ...entry, result: 'failed' });
        throw e.status ? e : fail(500, `The secret ${s.name} does not open: its stored row was changed.`);
      }
      await record(entry);
      await db.service((c) => c.query('update secrets set used = now() where id = $1', [row.id]));
      remember(value);
      return value;
    },
    // a removed person's own, when what they owned is deleted
    forget: (user) => db.service((c) => c.query("delete from secrets where (kind = 'person' and owner = $1) or name = $2", [user, OWN + user])),
  };
}
