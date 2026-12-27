// Who is asking. Accounts, sign-in methods and sessions live in Postgres (db.js); this is the one place that reads them.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { COOKIE_NAME, SESSION_SECONDS } from '../lib/auth.js';
import { fail } from './check.js';
import { base32, otpauth, stepOf } from './totp.js';
import { MAX_DAYS, MIN_DAYS } from './audit-log.js';

const scrypt = promisify(crypto.scrypt);
const COST = { N: 2 ** 17, r: 8, p: 1 };
const derive = (password, salt, { N, r, p }) => scrypt(password.normalize('NFKC'), salt, 32, { N, r, p, maxmem: 256 * N * r });
const sha = (value) => crypto.createHash('sha256').update(value).digest();
const same = (a, b) => { const x = sha(String(a)), y = sha(String(b)); return crypto.timingSafeEqual(x, y); };

export async function hashPassword(password, cost = COST) {
  const salt = crypto.randomBytes(16);
  return ['scrypt', cost.N, cost.r, cost.p, salt.toString('base64'), (await derive(password, salt, cost)).toString('base64')].join('$');
}
export async function checkPassword(password, stored) {
  const [kind, N, r, p, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !hash) return false;
  const wanted = Buffer.from(hash, 'base64');
  const got = await derive(String(password ?? ''), Buffer.from(salt, 'base64'), { N: Number(N), r: Number(r), p: Number(p) });
  return got.length === wanted.length && crypto.timingSafeEqual(got, wanted);
}

export const email = (value) => {
  const it = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (it.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(it)) throw fail(400, 'Write an email address.');
  return it;
};
export const newPassword = (value) => {
  if (typeof value !== 'string' || value.length < 12 || value.length > 1000) throw fail(400, 'Use a password of at least 12 characters.');
  return value;
};

// A way to sign in: who it says you are, and whether that is proven. Company sign-in joins here.
export const passwordMethod = {
  name: 'password',
  subject: (body) => email(body.email),
  verify: (body, secret) => checkPassword(typeof body.password === 'string' && body.password.length <= 1000 ? body.password : '', secret),
};

const LIMITS = { address: 5, account: 20 }; // failed tries in 15 minutes
const cookieOf = (headers) => (headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1) || '';

const ROLES = ['admin', 'member', 'viewer'];
const UUID = /^[0-9a-f-]{36}$/;
const CODE_SECONDS = 600; // to give the code after the password
// a recovery code as it is stored: however it was typed
const recovery = (given) => sha(String(given).toUpperCase().replace(/[^A-Z2-7]/g, ''));
const gone = () => fail(410, 'That link no longer works. Ask for a new one.');
// the token of a link, hashed as it is stored
const linked = (body) => { if (typeof body.token !== 'string' || !/^[\w-]{43}$/.test(body.token)) throw gone(); return sha(body.token); };
const newToken = () => crypto.randomBytes(32).toString('base64url');

export function createAuth(db, { passphrase = '', cost = COST, mail = null, site = '' } = {}) {
  // checked for an account that does not exist, so that it answers no faster than one that does
  let nobody;
  const dummy = () => nobody ||= hashPassword(crypto.randomBytes(16).toString('hex'), cost);
  // with no database nobody can be told apart from anybody, so everything is refused
  const query = async (sql, values) => {
    try { return await db.query(sql, values); } catch (e) {
      console.error(`database: ${e.message}`);
      throw fail(503, 'Nobody can sign in: the database cannot be reached. Check DATABASE_URL and that it is running.');
    }
  };

  // shortcut: a queue per person in this process; a database lock if the service is ever run twice
  const waiting = new Map();
  const oneAtATime = (who, work) => {
    const run = (waiting.get(who) || Promise.resolve()).then(work);
    const done = run.catch(() => {}).then(() => { if (waiting.get(who) === done) waiting.delete(who); });
    waiting.set(who, done);
    return run;
  };

  // counted before the answer is checked, so tries made at once cannot get past the limit
  async function attempt(keys) {
    await query("delete from auth_attempts where at < now() - interval '15 minutes'");
    const taken = [];
    for (const [key, limit] of keys) {
      const [{ at }] = await query('insert into auth_attempts (key) values ($1) returning at::text as at', [key]);
      taken.push([key, at]);
      const [{ n }] = await query('select count(*)::int as n from auth_attempts where key = $1', [key]);
      if (n > limit) {
        for (const [k, when] of taken) await query('delete from auth_attempts where key = $1 and at = $2::timestamptz', [k, when]); // a refused try does not lengthen the wait
        throw fail(429, 'Too many attempts. Wait 15 minutes and try again.');
      }
    }
    // an address's count holds tries at other accounts too, so only this one is taken back from it
    return async () => {
      for (const [key, at] of taken) {
        if (/^(address|[a-z]+-from):/.test(key)) await query('delete from auth_attempts where key = $1 and at = $2::timestamptz', [key, at]);
        else await query('delete from auth_attempts where key = $1', [key]);
      }
    };
  }

  // the fragment keeps the token out of server logs and Referer headers
  const linkTo = (kind, token) => `${site}/join#${kind}=${token}`;
  // mailed when there is a mailer; otherwise, or when that fails, the administrator gets the link to pass on
  async function deliver(to, subject, text, link) {
    if (!mail) return { mailed: false, link };
    try { await mail({ to, subject, text: `${text}\n\n${link}\n` }); return { mailed: true }; } catch (e) {
      console.error(`mail: ${e.message}`);
      return { mailed: false, link, problem: 'The mail could not be sent. Check SMTP_URL.' };
    }
  }

  // for the steps that change who can do what: a sign-in made just now, not one left open for days
  const fresh = async (c, session) => {
    if (!(await c.query("select 1 from auth_sessions where id = $1 and created > now() - interval '15 minutes'", [session.id])).rows.length) throw fail(403, 'Sign out and sign in again, then do this within 15 minutes.');
  };
  // work as a signed-in organisation administrator; the database checks the same again
  const asAdmin = (session, work, recent = false) => db.as(session, async (c) => {
    if (!(await c.query('select homebot_admin() as ok')).rows[0].ok) throw fail(403, 'Only an administrator can do that.');
    if (recent) await fresh(c, session);
    return work(c);
  });

  // one at a time with removal and demotion, which delete an administrator's links: none is made just after
  const stillAdmin = async (c) => {
    await c.query('lock table memberships in share row exclusive mode');
    if (!(await c.query('select homebot_admin() as ok')).rows[0].ok) throw fail(403, 'Only an administrator can do that.');
  };
  const insertReset = async (c, owner, token) => {
    await c.query('delete from resets where user_id = $1 and expires < now()', [owner.user]);
    await c.query("insert into resets (token_hash, org_id, user_id, expires) values ($1, $2, $3, now() + interval '1 hour')", [sha(token), owner.org, owner.user]);
  };
  const addReset = (owner, token) => db.as(owner, (c) => insertReset(c, owner, token));
  const resetMail = (address, token) => [address, 'Set a new Homebot password', 'Open this link to set a new password. It works once, for an hour. If you did not ask for it, ignore this mail.', linkTo('reset', token)];

  // any live session of the cookie, finished or not: { id, org, user, done, step }
  async function state(headers) {
    const token = cookieOf(headers);
    if (!/^[\w-]{43}$/.test(token)) return null;
    const [found] = await query('select * from homebot_session_state($1, null)', [sha(token)]);
    return found ? { id: found.id, org: found.org_id, user: found.user_id, done: found.done, step: found.step, token } : null;
  }

  const wrongPassword = () => fail(401, 'That email and password did not match.');
  const hasTwoStep = async (c, user) => !!(await c.query('select 1 from two_step where user_id = $1 and confirmed is not null', [user])).rows.length;

  async function start({ org_id: org, user_id: user }, { address, agent }, checked) {
    const token = newToken();
    const owes = await db.as({ org, user }, async (c) => {
      // the lock holds off a change or reset until the session is in, so that it ends it; one already made finds no row
      if (checked !== undefined && !(await c.query("select 1 from identities where user_id = $1 and provider = $2 and secret = $3 for share", [user, checked.provider, checked.secret])).rowCount) throw wrongPassword();
      const code = await hasTwoStep(c, user);
      await c.query('delete from auth_sessions where user_id = $1 and expires < now()', [user]);
      await c.query('insert into auth_sessions (token_hash, org_id, user_id, expires, address, agent, pending) values ($1, $2, $3, now() + make_interval(secs => $4), $5, $6, $7)',
        [sha(token), org, user, code ? CODE_SECONDS : SESSION_SECONDS, String(address).slice(0, 100), String(agent).slice(0, 300), code]);
      return code;
    });
    const [{ step }] = await query('select step from homebot_session_state($1, null)', [sha(token)]);
    return { token, maxAge: owes ? CODE_SECONDS : SESSION_SECONDS, step };
  }

  // the session of a request's cookie, signed in all the way, or null
  async function who(headers) {
    const token = cookieOf(headers);
    if (!/^[\w-]{43}$/.test(token)) return null;
    const [found] = await query('select * from homebot_session($1)', [sha(token)]);
    return found ? { id: found.id, org: found.org_id, user: found.user_id, expires: Number(found.expires) } : null;
  }

  // The app's key (TOTP) is in the secret store once the service has one (keepIn); the column is then empty.
  // Read and written outside any transaction of ours: the store takes a connection of its own, from a small pool.
  let vault = null;
  const keyAt = (session) => ({ kind: 'org', owner: session.org, name: `two-step.${session.user}` });
  const heldKey = async (session) => vault?.get(session.org, keyAt(session));

  // one code from the app, or one recovery code; each works once
  async function useCode(c, user, given, held) {
    const text = String(given ?? '').replace(/\s/g, '').slice(0, 40);
    const { rows: [mine] } = await c.query('select secret from two_step where user_id = $1 and confirmed is not null', [user]);
    if (!mine) return false;
    if (!/^\d{6}$/.test(text)) return !!(await c.query('delete from recovery_codes where user_id = $1 and code_hash = $2', [user, recovery(text)])).rowCount;
    const step = stepOf(mine.secret || held || '', text);
    return step !== null && !!(await c.query('update two_step set used_step = $2 where user_id = $1 and used_step < $2', [user, step])).rowCount;
  }
  // wrong codes are limited like wrong passwords
  const codeLimit = (user, address) => attempt([[`code-from:${address}`, LIMITS.address], [`code:${user}`, LIMITS.address]]);
  const wrongCode = () => fail(401, 'That code did not match, or was used before.');

  async function newCodes(c, session) {
    const codes = Array.from({ length: 10 }, () => base32(crypto.randomBytes(10)).match(/.{4}/g).join('-'));
    await c.query('delete from recovery_codes where user_id = $1', [session.user]);
    for (const it of codes) await c.query('insert into recovery_codes (org_id, user_id, code_hash) values ($1, $2, $3)', [session.org, session.user, recovery(it)]);
    return codes;
  }
  const endOthers = (c, session) => c.query('delete from auth_sessions where user_id = $1 and id <> $2', [session.user, session.id]);

  // the person setting two-step up: signed in, or held at setup because the organisation requires it
  async function settingUp(headers) {
    const session = await state(headers);
    if (!session || !(session.done || session.step === 'setup')) throw fail(401, 'Sign in again.');
    return session;
  }
  // turning it off or making new codes takes the password as well as a code
  async function confirmed(session, body, from) {
    const clear = await codeLimit(session.user, from.address);
    const secret = await db.as(session, async (c) => (await c.query("select secret from identities where user_id = $1 and provider = 'password'", [session.user])).rows[0]?.secret);
    // 403, not 401: these are asked by someone signed in, and the page takes a 401 for signed out
    if (!await passwordMethod.verify(body, secret)) throw fail(403, 'That password did not match.');
    const held = await heldKey(session);
    await db.as(session, async (c) => { if (!await useCode(c, session.user, body.code, held)) throw fail(403, wrongCode().message); });
    await clear();
  }

  return {
    who,
    keepIn: (store) => { vault = store; },
    async alive(id) {
      return /^[0-9a-f-]{36}$/.test(id) && (await query('select homebot_session_alive($1) as ok', [id]))[0].ok;
    },
    async setUp() { return (await query('select homebot_set_up() as ok'))[0].ok; },
    async signIn(body, from, method = passwordMethod, before) {
      const subject = method.subject(body);
      const clear = await attempt([[`address:${from.address}`, LIMITS.address], [`account:${subject}`, LIMITS.account]]);
      const [found] = await query('select * from homebot_identity($1, $2)', [method.name, subject]);
      const proven = await method.verify(body, found?.secret ?? await dummy());
      if (!found || !proven) throw wrongPassword();
      await clear();
      await before?.({ org: found.org_id, user: found.user_id });
      return start(found, from, { provider: method.name, secret: found.secret });
    },
    // the first account: whoever knows the passphrase Homebot had before accounts makes it, once
    async firstAdmin(body, from, before) {
      if (await this.setUp()) throw fail(409, 'Homebot already has an account. Sign in with it.');
      if (!passphrase) throw fail(403, 'Set DOCS_PASSWORD in .env, then restart the agent service.');
      const clear = await attempt([[`address:${from.address}`, LIMITS.address]]);
      if (!same(body.passphrase, passphrase)) throw fail(401, 'That passphrase did not match.');
      await clear();
      const address = email(body.email);
      const secret = await hashPassword(newPassword(body.password), cost);
      await before?.();
      const [made] = await query('select * from homebot_first_admin($1, $2, $3)', [address, String(body.name || '').trim().slice(0, 100), secret]);
      if (!made) throw fail(409, 'Homebot already has an account. Sign in with it.');
      return start(made, from);
    },
    mails: !!mail,

    // what a session that is not signed in all the way still has to do: 'code', 'setup' or null
    async owes(headers) { return (await state(headers))?.step ?? null; },
    async verifyCode(body, headers, from, before) {
      const session = await state(headers);
      if (session?.step !== 'code') throw fail(401, 'Sign in again.');
      const clear = await codeLimit(session.user, from.address);
      const held = await heldKey(session);
      await db.as(session, async (c) => {
        if (!await useCode(c, session.user, body.code, held)) throw wrongCode();
        await before?.(session, c);
        await c.query('update auth_sessions set pending = false, created = now(), expires = now() + make_interval(secs => $2) where id = $1', [session.id, SESSION_SECONDS]);
      });
      await clear();
      return { token: session.token, maxAge: SESSION_SECONDS };
    },
    async startTwoStep(headers) {
      const session = await settingUp(headers);
      return oneAtATime(session.user, async () => {
      const secret = base32(crypto.randomBytes(20));
      // before the row: a key that is in neither place could never be confirmed
      const free = await db.as(session, async (c) => { await fresh(c, session); return !await hasTwoStep(c, session.user); });
      if (!free) throw fail(409, 'Two-step sign-in is already on.');
      await vault?.put(session.org, keyAt(session), secret);
      return db.as(session, async (c) => {
        if (await hasTwoStep(c, session.user)) throw fail(409, 'Two-step sign-in is already on.');
        await c.query('insert into two_step (org_id, user_id, secret) values ($1, $2, $3) on conflict (user_id) do update set secret = $3, used_step = 0', [session.org, session.user, vault ? '' : secret]);
        const { rows: [user] } = await c.query('select email from users where id = $1', [session.user]);
        return { secret, uri: otpauth(secret, user.email) };
      });
      });
    },
    // the first code proves the app has the secret; only then is two-step on
    async confirmTwoStep(body, headers, from, before) {
      const session = await settingUp(headers);
      const clear = await codeLimit(session.user, from.address);
      // the key checked is the one confirmed: no new one is put meanwhile
      const codes = await oneAtATime(session.user, async () => { const held = await heldKey(session); return db.as(session, async (c) => {
        const { rows: [mine] } = await c.query('select secret from two_step where user_id = $1 and confirmed is null', [session.user]);
        if (!mine) throw fail(409, 'Start setting it up again.');
        const step = stepOf(mine.secret || held || '', String(body.code ?? '').replace(/\s/g, ''));
        if (step === null) throw wrongCode();
        await before?.(session, c);
        await c.query('update two_step set confirmed = now(), used_step = $2 where user_id = $1', [session.user, step]);
        await endOthers(c, session);
        return newCodes(c, session);
      }); });
      await clear();
      return { codes };
    },
    async twoStep(session) {
      return db.as(session, async (c) => ({
        on: await hasTwoStep(c, session.user),
        left: (await c.query('select count(*)::int as n from recovery_codes where user_id = $1', [session.user])).rows[0].n,
        required: (await c.query('select two_step_required as on from orgs')).rows[0].on,
        admin: (await c.query('select homebot_admin() as ok')).rows[0].ok,
      }));
    },
    async twoStepOff(session, body, from) {
      await confirmed(session, body, from);
      await db.as(session, async (c) => {
        await c.query('delete from two_step where user_id = $1', [session.user]);
        await c.query('delete from recovery_codes where user_id = $1', [session.user]);
        await endOthers(c, session);
      });
    },
    async recoveryCodes(session, body, from) {
      await confirmed(session, body, from);
      return { codes: await db.as(session, (c) => newCodes(c, session)) };
    },
    async requireTwoStep(session, on) {
      await asAdmin(session, async (c) => {
        // or the administrator would be locked into setup by their own switch
        if (on && !await hasTwoStep(c, session.user)) throw fail(409, 'Turn on your own two-step sign-in first.');
        await c.query('update orgs set two_step_required = $1 where id = $2', [on === true, session.org]);
      }, true);
    },
    // whether people's own subscription sign-ins may drive Homebot's chats (part 6)
    async allowPersonalSignin(session, on) {
      await asAdmin(session, async (c) => { await c.query('update orgs set personal_signin = $1 where id = $2', [on === true, session.org]); }, true);
    },
    // for someone who lost their phone
    async resetTwoStep(session, id) {
      const none = fail(404, 'No such person.');
      if (!UUID.test(id)) throw none;
      if (id === session.user) throw fail(409, 'Turn your own off with your password and a code.');
      await asAdmin(session, async (c) => {
        if (!(await c.query('select 1 from users where id = $1', [id])).rows.length) throw none;
        for (const table of ['two_step', 'recovery_codes', 'auth_sessions']) await c.query(`delete from ${table} where user_id = $1`, [id]);
      }, true);
    },

    // where someone else is signed in, and ending one of those sessions or all of them
    async personSessions(session, id) {
      const none = fail(404, 'No such person.');
      if (!UUID.test(id)) throw none;
      return asAdmin(session, async (c) => {
        if (!(await c.query('select 1 from users where id = $1', [id])).rows.length) throw none;
        return (await c.query("select id, address, agent, created, seen, id = $2 as current from auth_sessions where user_id = $1 and not pending and expires > now() and seen > now() - interval '7 days' order by seen desc", [id, session.id])).rows;
      });
    },
    async endSessions(session, id, one = '') {
      const none = fail(404, 'That session has already ended.');
      if (!UUID.test(id) || (one && !UUID.test(one))) throw none;
      if (id === session.user) throw fail(409, 'End your own under Account.');
      await asAdmin(session, async (c) => {
        // the server cuts their open connections next, so someone else's organisation must stop here
        if (!(await c.query('select 1 from users where id = $1', [id])).rows.length) throw fail(404, 'No such person.');
        const { rowCount } = await c.query("delete from auth_sessions where user_id = $1 and ($2 = '' or id::text = $2)", [id, one]);
        if (one && !rowCount) throw none;
      });
    },

    // what an administrator does; `session` is what who() returned
    async people(session) {
      return asAdmin(session, async (c) => ({
        mail: !!mail,
        me: session.user,
        people: (await c.query('select u.id, u.email, u.name, m.role, u.suspended, t.user_id is not null as "twoStep" from users u join memberships m on m.user_id = u.id left join two_step t on t.user_id = u.id and t.confirmed is not null where u.removed is null or u.suspended order by u.created')).rows,
        removed: (await c.query('select id, email, name from users where removed is not null and not suspended order by removed')).rows,
        invitations: (await c.query('select id, email, role, expires from invitations where used is null and expires > now() order by created')).rows,
      }));
    },
    // everyone who can sign in, or could again, for an access review
    async accessList(session) {
      return asAdmin(session, async (c) => (await c.query(`select u.email, u.name, m.role,
          (select string_agg(t.name || ' (' || tm.role || ')' || case when t.archived is null then '' else ' [archived]' end, '; ' order by t.name)
            from team_members tm join teams t on t.id = tm.team_id where tm.user_id = u.id) as teams,
          case when u.suspended then 'suspended' else 'active' end as status,
          case when s.user_id is null then 'off' else 'on' end as two_step, u.seen as last_use, u.created
        from users u join memberships m on m.user_id = u.id left join two_step s on s.user_id = u.id and s.confirmed is not null
        where u.removed is null or u.suspended order by lower(u.email)`)).rows);
    },
    async invite(session, body) {
      const address = email(body.email);
      if (!ROLES.includes(body.role)) throw fail(400, 'Choose a role.');
      const token = newToken();
      await asAdmin(session, async (c) => {
        await stillAdmin(c);
        if ((await c.query('select 1 from users where lower(email) = $1 and (removed is null or suspended)', [address])).rows.length) throw fail(409, 'That address already has an account.');
        await c.query('delete from invitations where lower(email) = $1 and used is null', [address]); // the newest link is the one that works
        await c.query("insert into invitations (token_hash, org_id, email, role, invited_by, expires) values ($1, $2, $3, $4, $5, now() + interval '7 days')",
          [sha(token), session.org, address, body.role, session.user]);
      }, body.role === 'admin');
      return deliver(address, 'You are invited to Homebot', 'Open this link to make your account. It works once, for 7 days.', linkTo('invite', token));
    },
    async cancelInvitation(session, id) {
      const none = fail(404, 'That invitation is no longer waiting.');
      if (!UUID.test(id)) throw none;
      await asAdmin(session, async (c) => {
        if (!(await c.query('delete from invitations where id = $1 and used is null', [id])).rowCount) throw none;
      });
    },
    async resetLink(session, id) {
      const none = fail(404, 'No such person.');
      if (!UUID.test(id)) throw none;
      const token = newToken();
      const found = await asAdmin(session, async (c) => {
        await stillAdmin(c);
        const { rows: [it] } = await c.query("select i.subject from identities i join users u on u.id = i.user_id where u.id = $1 and u.removed is null and i.provider = 'password'", [id]);
        // in this transaction, which holds the lock: as the person it is for, whose reset it is
        if (it) { await c.query("select set_config('homebot.user', $1, true)", [id]); await insertReset(c, { org: session.org, user: id }, token); }
        return it;
      }, true);
      if (!found) throw none;
      return deliver(...resetMail(found.subject, token));
    },

    // shortening it loses records, so it takes a fresh sign-in
    async setAuditDays(session, days) {
      if (!Number.isInteger(days) || days < MIN_DAYS || days > MAX_DAYS) throw fail(400, `Keep the audit log between ${MIN_DAYS} and ${MAX_DAYS} days.`);
      await asAdmin(session, (c) => c.query('update orgs set audit_days = $2 where id = $1', [session.org, days]), true);
    },

    // how long each kind of data is kept, and whether anything is cleared by age at all
    async setRetention(session, { on, days }) {
      await asAdmin(session, (c) => c.query('update orgs set retention = retention || $2::jsonb, retention_on = $3 where id = $1', [session.org, JSON.stringify(days), on]), true);
    },

    async toldReads(session) {
      await db.as(session, (c) => c.query('update users set told_reads = coalesce(told_reads, now()) where id = $1', [session.user]));
    },

    // your own account: who you are here, and where you are signed in
    async account(session) {
      return db.as(session, async (c) => ({
        // a person alone has nobody to read their chats; anyone else is told once
        ...(await c.query('select email, name, told_reads is null and exists (select 1 from users o where o.id <> users.id and o.removed is null) as "tellReads" from users where id = $1', [session.user])).rows[0],
        sessions: (await c.query("select id, address, agent, created, seen, id = $2 as current from auth_sessions where user_id = $1 and not pending and expires > now() and seen > now() - interval '7 days' order by seen desc", [session.user, session.id])).rows,
      }));
    },
    async setName(session, body) {
      const name = String(body.name || '').trim().slice(0, 100);
      await db.as(session, (c) => c.query('update users set name = $2 where id = $1', [session.user, name]));
    },
    async changePassword(session, body, from) {
      const next = newPassword(body.next);
      const clear = await attempt([[`password-from:${from.address}`, LIMITS.address], [`password:${session.user}`, LIMITS.address]]);
      const secret = await db.as(session, async (c) => (await c.query("select secret from identities where user_id = $1 and provider = 'password'", [session.user])).rows[0]?.secret);
      if (!await passwordMethod.verify(body, secret)) throw fail(403, 'That password did not match.');
      await clear();
      const hashed = await hashPassword(next, cost);
      await db.as(session, async (c) => {
        // only over the password that was checked: a reset made meanwhile stays
        if (!(await c.query("update identities set secret = $2 where user_id = $1 and provider = 'password' and secret = $3", [session.user, hashed, secret])).rowCount) throw fail(403, 'That password did not match.');
        await c.query('delete from resets where user_id = $1', [session.user]);
        await endOthers(c, session);
      });
    },
    async endSession(session, id) {
      const none = fail(404, 'That session has already ended.');
      if (!UUID.test(id) || id === session.id) throw none;
      await db.as(session, async (c) => { if (!(await c.query('delete from auth_sessions where id = $1 and user_id = $2', [id, session.user])).rowCount) throw none; });
    },
    async endOtherSessions(session) { await db.as(session, (c) => endOthers(c, session)); },

    // the organisation role of someone else; returns the one they had. Nobody changes their own, so an administrator stays.
    async setRole(session, id, role) {
      const none = fail(404, 'No such person.');
      if (!ROLES.includes(role)) throw fail(400, 'Choose a role.');
      if (!UUID.test(id)) throw none;
      return asAdmin(session, async (c) => {
        await c.query('lock table memberships in share row exclusive mode'); // as remove() does
        if (!(await c.query('select homebot_admin() as ok')).rows[0].ok) throw fail(403, 'Only an administrator can do that.');
        const { rows: [it] } = await c.query('select m.role from users u join memberships m on m.user_id = u.id where u.id = $1 and u.removed is null', [id]);
        if (!it) throw none;
        if (id === session.user) throw fail(409, 'Another administrator has to do that.');
        await c.query('update memberships set role = $2 where user_id = $1', [id, role]);
        // links an administrator made or was handed must not outlive the role
        if (it.role === 'admin' && role !== 'admin') {
          await c.query('delete from invitations where invited_by = $1 and used is null', [id]);
          await c.query('delete from resets where used is null');
        }
        return it.role;
      }, true);
    },

    // ends a person's access, for good or (suspend) until restored. What they started is stopped by removal.js.
    async remove(session, id, { suspend = false } = {}) {
      const none = fail(404, 'No such person.');
      if (!UUID.test(id)) throw none;
      await asAdmin(session, async (c) => {
        // one at a time, or two administrators could remove each other and leave none
        await c.query('lock table memberships in share row exclusive mode');
        if (!(await c.query('select homebot_admin() as ok')).rows[0].ok) throw fail(403, 'Only an administrator can do that.');
        const { rows: [it] } = await c.query('select m.role, u.removed, u.suspended from users u join memberships m on m.user_id = u.id where u.id = $1', [id]);
        if (!it || (it.removed && !it.suspended)) throw none;
        const { rows: [{ others }] } = await c.query("select count(*)::int as others from memberships m join users u on u.id = m.user_id where m.role = 'admin' and u.removed is null and u.id <> $1", [id]);
        if (it.role === 'admin' && !others) throw fail(409, 'The last administrator cannot be removed or suspended.');
        if (id === session.user) throw fail(409, 'Another administrator has to do that.');
        await c.query('update users set removed = now(), suspended = $2 where id = $1', [id, suspend]);
        for (const table of ['auth_sessions', 'resets', ...(suspend ? [] : ['identities', 'two_step', 'recovery_codes', 'team_members'])]) await c.query(`delete from ${table} where user_id = $1`, [id]);
        // links they made or were handed must not be a way back in
        await c.query('delete from invitations where invited_by = $1 and used is null', [id]);
        if (it.role === 'admin') await c.query('delete from resets where used is null');
      }, true);
    },
    async restore(session, id) {
      const none = fail(404, 'No such person.');
      if (!UUID.test(id)) throw none;
      await asAdmin(session, async (c) => {
        const done = await c.query('update users set removed = null, suspended = false where id = $1 and suspended', [id])
          .catch((e) => { throw e.code === 'HB001' ? fail(409, e.message) : e; });
        if (!done.rowCount) throw none;
      }, true);
    },
    // throws unless this is someone in your organisation who is there, or (removed) who has been removed
    async person(session, id, { removed = false } = {}) {
      const none = fail(404, 'No such person.');
      if (!UUID.test(id)) throw none;
      await asAdmin(session, async (c) => {
        const { rows: [it] } = await c.query('select removed, suspended from users where id = $1', [id]);
        if (!it || (removed ? !it.removed || it.suspended : it.removed)) throw none;
      });
    },

    // what a link does, for whoever holds it
    async invitation(body) {
      const [found] = await query('select * from homebot_invitation($1)', [linked(body)]);
      if (!found) throw gone();
      return { email: found.email };
    },
    async join(body, from, before) {
      const hash = linked(body);
      await this.invitation(body); // before the costly hash
      const secret = await hashPassword(newPassword(body.password), cost);
      await before?.();
      const [made] = await query('select * from homebot_join($1, $2, $3)', [hash, String(body.name || '').trim().slice(0, 100), secret]);
      if (!made) throw gone();
      return start(made, from);
    },
    // answers alike, and as fast, whether or not the address has an account: the rest happens after the answer
    async forgot(body, from) {
      const address = email(body.email);
      if (!mail) return { mail: false };
      await attempt([[`reset-from:${from.address}`, LIMITS.address], [`reset:${address}`, 3]]);
      (async () => {
        const [found] = await query('select * from homebot_identity($1, $2)', ['password', address]);
        if (!found) return;
        const token = newToken();
        await addReset({ org: found.org_id, user: found.user_id }, token);
        await deliver(...resetMail(address, token));
      })().catch((e) => console.error(`password reset: ${e.message}`));
      return { mail: true };
    },
    async reset(body, before) {
      const hash = linked(body);
      if (!(await query('select homebot_reset_alive($1) as ok', [hash]))[0].ok) throw gone();
      const secret = await hashPassword(newPassword(body.password), cost);
      await before?.();
      const [{ address }] = await query('select homebot_reset($1, $2) as address', [hash, secret]);
      if (!address) throw gone();
      await query('delete from auth_attempts where key = $1', [`account:${address}`]);
    },
    async signOut(headers) {
      const session = await state(headers);
      if (session) await db.as({ org: session.org, user: session.user }, (c) => c.query('delete from auth_sessions where id = $1', [session.id]));
      return session;
    },
  };
}
