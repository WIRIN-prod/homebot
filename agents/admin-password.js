// For when everyone is locked out. On the server:
//   node --env-file="$HOME/.config/homebot/agents.env" agents/admin-password.js <email of an administrator>
// It prints a new password, lets the account back in, turns its two-step sign-in off and ends its sessions.
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { email, hashPassword } from './auth.js';
import { migrate } from './db.js';

// as the database's owner, whom row-level security does not hold back
export async function newAdminPassword(url, address, cost) {
  await migrate(url);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const admins = (await client.query("select u.id, u.org_id, u.email from users u join memberships m on m.user_id = u.id where m.role = 'admin' and (u.removed is null or u.suspended) order by u.created")).rows;
    const found = admins.find((u) => u.email.toLowerCase() === String(address || '').trim().toLowerCase());
    if (!found) throw new Error(admins.length ? `Name one of the administrators: ${admins.map((u) => u.email).join(', ')}` : 'There is no account yet. Open Homebot and make the first one.');
    const password = crypto.randomBytes(15).toString('base64url');
    const subject = email(found.email);
    await client.query('begin');
    await client.query('update users set removed = null, suspended = false where id = $1', [found.id]);
    await client.query(`insert into identities (org_id, user_id, provider, subject, secret) values ($1, $2, 'password', $3, $4)
      on conflict (provider, subject) do update set secret = $4`, [found.org_id, found.id, subject, await hashPassword(password, cost)]);
    await client.query('delete from auth_sessions where user_id = $1', [found.id]);
    await client.query('delete from resets where user_id = $1', [found.id]);
    for (const table of ['two_step', 'recovery_codes']) await client.query(`delete from ${table} where user_id = $1`, [found.id]); // the phone may be what is lost
    await client.query('delete from auth_attempts where key = $1 or key like $2', [`account:${subject}`, 'address:%']);
    await client.query("insert into audit (org_id, actor, user_id, action) values ($1, 'server', $2, 'password.server-reset')", [found.org_id, found.id]);
    await client.query('commit');
    return password;
  } finally { await client.end(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set. Run it with --env-file="$HOME/.config/homebot/agents.env".');
    console.log(`New password: ${await newAdminPassword(process.env.DATABASE_URL, process.argv[2])}`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
