// Replaces the master key while Homebot runs:
//   node --env-file="$HOME/.config/homebot/agents.env" agents/rotate-key.js
// 1. The key file gets a new key in front of the old one; the service reads it at its next use, and both open.
// 2. Every secret is encrypted again (new data key, new master key), a few at a time.
// 3. With none left on the old key, the file keeps only the new one. A copy of the old one stays beside it.
// Stopped halfway, run it again: it goes on with the same new key.
import path from 'node:path';
import os from 'node:os';
import { ledgerKeys } from './backup.js';
import { resignLedger } from './data-delete.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { migrate } from './db.js';
import { decrypt, encrypt, keyFile, keyId, keyRing } from './secrets.js';

const BATCH = 100;

// over the file in one step, readable by this user only
function write(file, keys) {
  fs.writeFileSync(`${file}.tmp`, keys.map((k) => `${k.toString('base64')}\n`).join(''), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

// as the database's owner, whom row-level security does not hold back. `stopAfter`: for tests, batches before stopping
export async function rotateKey(url, file, { batch = BATCH, stopAfter = Infinity, ledger = [] } = {}) {
  await migrate(url);
  const ring = keyRing({ file });
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock(4846627)'); // one replacement at a time
    let keys = ring();
    if (!keys.length) throw new Error(`There is no master key to replace: ${file}`);
    const masters = (await client.query('select homebot_secret_masters() as id')).rows.map((r) => r.id);
    if (!masters.every((id) => keys.some((k) => keyId(k) === id))) throw new Error(`${file} does not hold the key the stored secrets were made with. Nothing was changed.`);
    if (keys.length === 1) {
      fs.copyFileSync(file, `${file}.${new Date().toISOString().replace(/:/g, '-')}.old`, fs.constants.COPYFILE_EXCL);
      keys = [crypto.randomBytes(32), keys[0]];
      write(file, keys);
    }
    const [fresh] = keys, id = keyId(fresh);
    let done = 0;
    const some = async (limit) => {
      const { rows } = await client.query('select * from secrets where master <> $1 order by id limit $2 for update', [id, limit]);
      for (const row of rows) {
        let value;
        try { value = decrypt(keys.find((k) => keyId(k) === row.master), row); } catch {
          throw new Error(`The secret ${row.name} (${row.kind} ${row.owner}) does not open: its row was changed. Remove or replace it, then run this again.`);
        }
        const sealed = encrypt(fresh, row, value);
        await client.query('update secrets set value = $2, data_key = $3, master = $4 where id = $1', [row.id, sealed.value, sealed.data_key, sealed.master]);
      }
      done += rows.length;
      return rows.length;
    };
    for (let n = 0; ; n += 1) {
      if (n >= stopAfter) throw new Error('stopped');
      await client.query('begin');
      const found = await some(batch);
      await client.query('commit');
      if (found < batch) break;
    }
    // no write can slip in between the last look and the old key going: secrets.js reads the key inside this lock
    await client.query('begin');
    await client.query('lock table secrets in share row exclusive mode');
    await some(null);
    await client.query("insert into audit (org_id, actor, action, target) select id, 'server', 'secret.rotate-key', $1 from orgs", [`secrets=${done}`]);
    await client.query('commit');
    write(file, [fresh]); // after the commit: every row is on it now, and writers only ever use the first key
    // the ledger of deletions is signed with it too, or deleting the old key later would leave the ledger unreadable
    resignLedger(ledger, ledgerKeys({ keyFile: file, master: '', state: path.dirname(file) }));
    return done;
  } finally { await client.end(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (process.env.HOMEBOT_MASTER_KEY) throw new Error('The master key is in HOMEBOT_MASTER_KEY. Put it in a key file (HOMEBOT_MASTER_KEY_FILE) to replace it without downtime.');
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set. Run it with --env-file="$HOME/.config/homebot/agents.env".');
    const file = keyFile();
    const state = path.dirname(process.env.AGENTS_STATE || path.join(os.homedir(), '.config/homebot/workspace.json'));
    const ledger = [...new Set([state, process.env.HOMEBOT_BACKUP_DIR || path.join(state, 'backups')])];
    console.log(`Encrypted ${await rotateKey(process.env.DATABASE_URL, file, { ledger })} secrets again. The new key is in ${file}; copy it somewhere safe.`);
    console.log('The old key is in a .old file beside it, for database backups made before now. Delete it once you no longer need those.');
  } catch (e) { console.error(e.message); process.exit(1); }
}
