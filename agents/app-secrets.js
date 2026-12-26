// Apps' secrets in the secret store (kind 'app'). The box (app-box.js) goes on reading and writing one file for each
// app; this moves what it writes into the store and keeps the file on memory-backed storage only.
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { ID_RE } from './apps.js';
import { decrypt, keyId } from './secrets.js';
import { diskFile, memoryDir, memoryFile, ownDir, secretsFileOf } from './secrets-file.js';

const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
// in place, so a container that has the file mounted sees it
const write = (file, values) => fs.writeFileSync(file, JSON.stringify(values, null, 2), { mode: 0o600 });
const inMemory = (dir, id, values) => {
  ownDir(memoryDir(dir));
  ownDir(path.dirname(memoryFile(dir, id)));
  write(memoryFile(dir, id), values);
};

// `orgOf(app)`: whose it is (nothing: not known yet, so it is left as it is). `store`: secrets.js `own`
export function createAppSecrets({ store, dir, orgOf }) {
  const owned = async (org, id) => Object.fromEntries(await Promise.all((await store.names(org, 'app', id)).map(async (name) => [name, await store.get(org, { kind: 'app', owner: id, name })])));

  // the file has just been written: the store takes what it holds, and only the copy in memory is left
  // Nothing is removed for being absent from the file, which may be gone or new: only `removed`, or, for an app just
  // made (`fresh`), what an earlier app of the same name left.
  async function persist(id, { removed, fresh } = {}) {
    const org = orgOf(id), values = org && read(secretsFileOf(dir, id));
    if (!values) return;
    const gone = fresh ? (await store.names(org, 'app', id)).filter((name) => !values[name]) : removed ? [removed] : [];
    for (const name of gone) await store.drop(org, { kind: 'app', owner: id, name });
    for (const [name, value] of Object.entries(values)) if (value) await store.put(org, { kind: 'app', owner: id, name }, String(value));
    // checked before the plain copy goes
    const kept = await owned(org, id);
    for (const [name, value] of Object.entries(values)) if (value && kept[name] !== String(value)) throw new Error(`${id}: the secret ${name} did not come back from the store as it was.`);
    inMemory(dir, id, values);
    fs.rmSync(diskFile(dir, id), { force: true });
  }

  // the store changed: the running app reads the file at its next use
  async function apply(id) {
    const org = orgOf(id);
    if (!org || !fs.existsSync(path.join(dir, id, 'app.json'))) return;
    inMemory(dir, id, await owned(org, id));
    fs.rmSync(diskFile(dir, id), { force: true });
  }

  return {
    persist,
    apply,
    // At start. True: the app's container was made with another file (moved just now, or memory was emptied by a
    // restart of the machine), so it has to be made again.
    async start(id) {
      if (!orgOf(id)) return false;
      const fresh = !fs.existsSync(memoryFile(dir, id));
      if (fs.existsSync(diskFile(dir, id))) await persist(id);
      else await apply(id);
      return fresh;
    },
  };
}

// The way back: every app's secrets in its own folder again, for a version that reads them there.
export async function appSecretsBack(url, dir, ring) {
  let ids = [];
  try { ids = fs.readdirSync(dir).filter((id) => ID_RE.test(id) && fs.existsSync(path.join(dir, id, 'app.json'))); } catch {}
  if (!ids.length) return 0;
  const client = new pg.Client({ connectionString: url }); // as the database's owner
  await client.connect();
  try {
    const { rows } = await client.query("select * from secrets where kind = 'app' and owner = any($1)", [ids]);
    const keys = rows.length ? ring() : [];
    let done = 0;
    for (const id of ids) {
      if (!fs.existsSync(diskFile(dir, id))) { // one already there is the newer
        const values = {};
        for (const row of rows.filter((r) => r.owner === id)) {
          const key = keys.find((k) => keyId(k) === row.master);
          if (!key) throw new Error('The master key the apps’ secrets were stored with is missing. Put it back and run this again.');
          values[row.name] = decrypt(key, row);
        }
        write(diskFile(dir, id), values);
        done += 1;
      }
      fs.rmSync(path.dirname(memoryFile(dir, id)), { recursive: true, force: true });
    }
    return done;
  } finally { await client.end(); }
}
