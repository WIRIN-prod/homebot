// The way back to a version without owners: writes workspace.json and the board's files from the database and lets that version read the
// copied chats again. Stop the agent service first. On the server:
//   node --env-file="$HOME/.config/homebot/agents.env" agents/move-back.js
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { appSecretsBack } from './app-secrets.js';
import { createDb } from './db.js';
import { moveBack } from './mover.js';
import { keyFile, keyRing } from './secrets.js';

export async function goBack(url, dir, { env = process.env, webapps = env.HOMEBOT_WEBAPPS || path.join(dir, 'webapps') } = {}) {
  // the version before has no owners: with more than one person, each reads the others' chats in it
  const owner = new pg.Client({ connectionString: url });
  await owner.connect();
  try {
    const { rows: [{ t }] } = await owner.query("select to_regclass('users') as t");
    if (t && (await owner.query('select count(*)::int as n from users where removed is null or suspended')).rows[0].n > 1) console.warn('Warning: more than one person has an account. The version before has no owners: each would see the others’ chats in it.');
  } finally { await owner.end(); }
  // first: if the master key is missing, nothing else is turned back either
  const apps = await appSecretsBack(url, webapps, keyRing({ env: env.HOMEBOT_MASTER_KEY || '', file: keyFile(env) }));
  if (apps) console.log(`The secrets of ${apps} apps are in their folders again. Restart those apps once the older version runs.`);
  const db = createDb(url);
  try { if (!await moveBack(db, dir)) return false; } finally { await db.close(); }
  const client = new pg.Client({ connectionString: url }); // as the database's owner
  await client.connect();
  try {
    await client.query('alter table chats disable row level security; alter table items disable row level security');
  } finally { await client.end(); }
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set. Run it with --env-file="$HOME/.config/homebot/agents.env".');
    const dir = path.dirname(process.env.AGENTS_STATE || path.join(os.homedir(), '.config/homebot/workspace.json'));
    console.log(await goBack(process.env.DATABASE_URL, dir) ? `Written to ${dir}.` : 'There is no account yet, so the files are still the ones in use.');
  } catch (e) { console.error(e.message); process.exit(1); }
}
