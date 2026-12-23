// Who is asking. Accounts, sign-in methods and sessions live in Postgres (db.js); this is the one place that reads them.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { COOKIE_NAME, SESSION_SECONDS } from '../lib/auth.js';
import { fail } from './check.js';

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
    return () => query('delete from auth_attempts where key = any($1)', [keys.map(([k]) => k)]);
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

  // work as a signed-in organisation administrator; the database checks the same again
  const asAdmin = (session, work) => db.as(session, async (c) => {
    if (!(await c.query('select homebot_admin() as ok')).rows[0].ok) throw fail(403, 'Only an administrator can do that.');
    return work(c);
  });

  const addReset = (owner, token) => db.as(owner, async (c) => {
    await c.query('delete from resets where user_id = $1 and expires < now()', [owner.user]);
    await c.query("insert into resets (token_hash, org_id, user_id, expires) values ($1, $2, $3, now() + interval '1 hour')", [sha(token), owner.org, owner.user]);
  });
  const resetMail = (address, token) => [address, 'Set a new Homebot password', 'Open this link to set a new password. It works once, for an hour. If you did not ask for it, ignore this mail.', linkTo('reset', token)];

  async function start({ org_id: org, user_id: user }, { address, agent }) {
    const token = newToken();
    await db.as({ org, user }, async (c) => {
      await c.query('delete from auth_sessions where user_id = $1 and expires < now()', [user]);
      await c.query('insert into auth_sessions (token_hash, org_id, user_id, expires, address, agent) values ($1, $2, $3, now() + make_interval(secs => $4), $5, $6)',
        [sha(token), org, user, SESSION_SECONDS, String(address).slice(0, 100), String(agent).slice(0, 300)]);
    });
    return { token, maxAge: SESSION_SECONDS };
  }

  // the session of a request's cookie, or null
  async function who(headers) {
    const token = cookieOf(headers);
    if (!/^[\w-]{43}$/.test(token)) return null;
    const [found] = await query('select * from homebot_session($1)', [sha(token)]);
    return found ? { id: found.id, org: found.org_id, user: found.user_id, expires: Number(found.expires) } : null;
  }

  return {
    who,
    async alive(id) {
      return /^[0-9a-f-]{36}$/.test(id) && (await query('select homebot_session_alive($1) as ok', [id]))[0].ok;
    },
    async setUp() { return (await query('select homebot_set_up() as ok'))[0].ok; },
    async signIn(body, from, method = passwordMethod) {
      const subject = method.subject(body);
      const clear = await attempt([[`address:${from.address}`, LIMITS.address], [`account:${subject}`, LIMITS.account]]);
      const [found] = await query('select * from homebot_identity($1, $2)', [method.name, subject]);
      const proven = await method.verify(body, found?.secret ?? await dummy());
      if (!found || !proven) throw fail(401, 'That email and password did not match.');
      await clear();
      return start(found, from);
    },
    // the first account: whoever knows the passphrase Homebot had before accounts makes it, once
    async firstAdmin(body, from) {
      if (await this.setUp()) throw fail(409, 'Homebot already has an account. Sign in with it.');
      if (!passphrase) throw fail(403, 'Set DOCS_PASSWORD in .env, then restart the agent service.');
      const clear = await attempt([[`address:${from.address}`, LIMITS.address]]);
      if (!same(body.passphrase, passphrase)) throw fail(401, 'That passphrase did not match.');
      await clear();
      const address = email(body.email);
      const secret = await hashPassword(newPassword(body.password), cost);
      const [made] = await query('select * from homebot_first_admin($1, $2, $3)', [address, String(body.name || '').trim().slice(0, 100), secret]);
      if (!made) throw fail(409, 'Homebot already has an account. Sign in with it.');
      return start(made, from);
    },
    mails: !!mail,

    // what an administrator does; `session` is what who() returned
    async people(session) {
      return asAdmin(session, async (c) => ({
        mail: !!mail,
        people: (await c.query('select u.id, u.email, u.name, m.role from users u join memberships m on m.user_id = u.id where u.removed is null order by u.created')).rows,
        invitations: (await c.query('select id, email, role, expires from invitations where used is null and expires > now() order by created')).rows,
      }));
    },
    async invite(session, body) {
      const address = email(body.email);
      if (!ROLES.includes(body.role)) throw fail(400, 'Choose a role.');
      const token = newToken();
      await asAdmin(session, async (c) => {
        if ((await c.query('select 1 from users where lower(email) = $1', [address])).rows.length) throw fail(409, 'That address already has an account.');
        await c.query('delete from invitations where lower(email) = $1 and used is null', [address]); // the newest link is the one that works
        await c.query("insert into invitations (token_hash, org_id, email, role, invited_by, expires) values ($1, $2, $3, $4, $5, now() + interval '7 days')",
          [sha(token), session.org, address, body.role, session.user]);
      });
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
      const found = await asAdmin(session, async (c) => (await c.query("select i.subject from identities i join users u on u.id = i.user_id where u.id = $1 and u.removed is null and i.provider = 'password'", [id])).rows[0]);
      if (!found) throw none;
      const token = newToken();
      await addReset({ org: session.org, user: id }, token);
      return deliver(...resetMail(found.subject, token));
    },

    // what a link does, for whoever holds it
    async invitation(body) {
      const [found] = await query('select * from homebot_invitation($1)', [linked(body)]);
      if (!found) throw gone();
      return { email: found.email };
    },
    async join(body, from) {
      const hash = linked(body);
      await this.invitation(body); // before the costly hash
      const secret = await hashPassword(newPassword(body.password), cost);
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
    async reset(body) {
      const hash = linked(body);
      if (!(await query('select homebot_reset_alive($1) as ok', [hash]))[0].ok) throw gone();
      const secret = await hashPassword(newPassword(body.password), cost);
      const [{ address }] = await query('select homebot_reset($1, $2) as address', [hash, secret]);
      if (!address) throw gone();
      await query('delete from auth_attempts where key = $1', [`account:${address}`]);
    },
    async signOut(headers) {
      const session = await who(headers);
      if (session) await db.as({ org: session.org, user: session.user }, (c) => c.query('delete from auth_sessions where id = $1', [session.id]));
      return session;
    },
  };
}
