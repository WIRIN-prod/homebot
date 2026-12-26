// Every secret is in the store, and nowhere else: apps' secrets moved there and back, and marked values searched for.
// Needs TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppBox } from '../app-box.js';
import { createAppSecrets, appSecretsBack } from '../app-secrets.js';
import { createDefaults } from '../defaults.js';
import { envOf } from '../places.js';
import { createAccounts } from '../agent-accounts.js';
import { keyRing } from '../secrets.js';
import { diskFile, memoryFile, secretsFileOf } from '../secrets-file.js';
import { storedMail } from '../mail.js';
import { code, fromBase32 } from '../totp.js';
import { setup, url } from './two-orgs.js';

process.env.HOMEBOT_SECRETS_RUN = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-'));
const MARK = 'zq7MARK';
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// one app as it was kept before the store, and the real box with a stand-in docker that remembers what it was asked
function oneApp(dir) {
  const ran = [];
  const app = path.join(dir, 'todo');
  for (const folder of ['data', 'versions/1']) fs.mkdirSync(path.join(app, folder), { recursive: true });
  fs.writeFileSync(path.join(app, 'app.json'), JSON.stringify({ id: 'todo', version: 1, port: 18500 }));
  fs.writeFileSync(diskFile(dir, 'todo'), JSON.stringify({ 'api-key': `${MARK}-app` }), { mode: 0o600 });
  let changed = null;
  const box = createAppBox({ dir, prefix: 't', ask: '', askKey: '', exec: async (cmd, args) => { ran.push(args); return { code: 0, out: '' }; }, changed: (id, how) => changed?.(id, how) });
  return { box, ran, keep: (fn) => { changed = fn; } };
}

test('apps’ secrets move into the store, follow a replaced one, and move back', { skip: !url }, async (t) => {
  const s = await setup(t);
  const dir = s.folder('webapps'), { box, ran, keep } = oneApp(dir), org = s.admin.who.org;
  await s.sql("insert into apps (id, org_id, user_id) values ('todo', $1, $2)", [org, s.admin.id]);
  const keeping = createAppSecrets({ store: s.server.secrets.own, dir, orgOf: () => org });
  keep((id, how) => keeping.persist(id, how));
  s.server.secrets.onChange((_, secret) => secret.kind === 'app' && keeping.apply(secret.owner));

  assert.equal(await keeping.start('todo'), true, 'its container has to be made again');
  assert.ok(!fs.existsSync(diskFile(dir, 'todo')), 'the plain copy is gone');
  assert.deepEqual(read(memoryFile(dir, 'todo')), { 'api-key': `${MARK}-app` });
  assert.equal(fs.statSync(memoryFile(dir, 'todo')).mode & 0o777, 0o600);
  assert.deepEqual(box.secretNames('todo'), ['api-key']);
  await box.remount('todo');
  const run = ran.findLast((a) => a[0] === 'run');
  assert.ok(run.includes(`type=bind,source=${memoryFile(dir, 'todo')},destination=/homebot/secrets.json,readonly`), 'mounted from memory');
  assert.ok(!JSON.stringify(ran).includes(MARK), 'no value on a command line, so none in docker inspect');
  assert.equal(await keeping.start('todo'), false, 'nothing to do at the next start');

  // added on the app's screen, then replaced on the Secrets screen: the file the running app reads has it
  await box.setSecret('todo', 'other', `${MARK}-other`);
  assert.ok(!fs.existsSync(diskFile(dir, 'todo')));
  const inode = fs.statSync(memoryFile(dir, 'todo')).ino;
  assert.equal(await s.status(s.admin, '/api/secrets', { kind: 'app', owner: 'todo', name: 'api-key', value: `${MARK}-new` }), 200);
  assert.equal(read(secretsFileOf(dir, 'todo'))['api-key'], `${MARK}-new`);
  assert.equal(fs.statSync(memoryFile(dir, 'todo')).ino, inode, 'the same file, which the container has mounted');
  await box.setSecret('todo', 'other', '');
  assert.deepEqual(await s.server.secrets.own.names(org, 'app', 'todo'), ['api-key']);
  assert.equal(await s.status(s.admin, '/api/secrets', { kind: 'app', owner: 'todo', name: 'Not_For_Apps', value: 'x' }), 400);

  // the machine restarted: memory is empty, and the store fills it again
  fs.rmSync(path.dirname(memoryFile(dir, 'todo')), { recursive: true });
  assert.equal(await keeping.start('todo'), true);
  assert.equal(read(memoryFile(dir, 'todo'))['api-key'], `${MARK}-new`);

  const keyFile = path.join(s.dir, 'master.key');
  await assert.rejects(appSecretsBack(s.dbUrl, dir, keyRing({ file: path.join(s.dir, 'none') })), /master key/);
  assert.equal(await appSecretsBack(s.dbUrl, dir, keyRing({ file: keyFile })), 1);
  assert.deepEqual(read(diskFile(dir, 'todo')), { 'api-key': `${MARK}-new` });
  assert.equal(fs.statSync(diskFile(dir, 'todo')).mode & 0o777, 0o600);
  assert.ok(!fs.existsSync(memoryFile(dir, 'todo')));
});

test('a marked value in each kind of secret is nowhere but where it is used', { skip: !url }, async (t) => {
  const said = [];
  for (const what of ['log', 'error', 'warn']) t.mock.method(console, what, (...a) => said.push(a.join(' ')));
  const s = await setup(t);
  const { admin, ann } = s, org = admin.who.org, store = s.server.secrets;
  const cwd = s.folder('mine');
  assert.equal(await s.status(ann, '/api/projects', { projects: [{ id: 'mine', label: 'Mine', cwd }] }), 200);
  const set = async (who, body) => assert.equal(await s.status(who, '/api/secrets', body), 200, body.name);
  await set(ann, { kind: 'project', owner: 'mine', name: 'DEPLOY_TOKEN', value: `${MARK}-pipeline` });
  await set(ann, { kind: 'person', name: 'GH_TOKEN', value: `${MARK}-github` });
  await set(admin, { kind: 'org', name: 'ANTHROPIC_API_KEY', value: `${MARK}-model` });
  await set(admin, { kind: 'org', name: 'SMTP_URL', value: `smtps://u:${MARK}-mail@mail.example.test` });
  const defaults = createDefaults(s.db, store);
  await defaults.save(admin.who, { mcp: { wiki: { url: 'https://wiki.example.test', headers: { Authorization: `${MARK}-mcp` } } } });

  // each is used
  assert.equal(await store.read(ann.who, { kind: 'project', owner: 'mine', name: 'DEPLOY_TOKEN' }, { actor: 'run' }), `${MARK}-pipeline`);
  assert.equal((await envOf({ secrets: store, db: s.db })(ann.who, null)).GH_TOKEN, `${MARK}-github`);
  const account = await createAccounts({ db: s.db, secrets: store }).pick({ who: ann.who, agent: 'claude' });
  assert.equal(account.proxy.anthropic, `${MARK}-model`);
  assert.deepEqual(account.keys, {}, 'a shared key stays in the service');
  assert.ok(await storedMail(s.db, store.own, 'Homebot <h@example.test>'));
  assert.equal((await defaults.of(ann.who)).mcp.wiki.headers.Authorization, `${MARK}-mcp`);

  // two-step sign-in: the app's key is in the store, and signing in with its codes works
  const started = await (await s.ask(ann, '/api/auth/two-step/start', {})).json();
  const step = Math.floor(Date.now() / 30_000);
  assert.equal(await s.status(ann, '/api/auth/two-step/confirm', { code: code(fromBase32(started.secret), step) }), 200);
  assert.deepEqual((await s.sql('select secret from two_step')).map((r) => r.secret), ['']);
  assert.equal(await s.status(ann, '/api/two-step/off', { password: 'a long enough password', code: code(fromBase32(started.secret), step + 1) }), 200);

  // the screen: whose, who can use it and when it was last used; never a value, nor Homebot's own
  const screen = await (await s.ask(admin, '/api/secrets')).text();
  const { secrets, places } = JSON.parse(screen);
  assert.ok(secrets.every((x) => x.label && x.who && x.used), screen);
  assert.ok(!secrets.some((x) => x.name.startsWith('two-step.')));
  assert.ok(places.some((p) => p.kind === 'org'));
  assert.equal(await s.status(admin, '/api/secrets/remove', { kind: 'org', name: `two-step.${ann.id}` }), 400);

  const tables = (await s.sql("select tablename from pg_tables where schemaname = 'public'")).map((r) => r.tablename);
  const rows = [];
  for (const table of tables) rows.push(...await s.sql(`select t::text as row from "${table}" t`)); // bytes show as hex
  const everything = JSON.stringify([rows, said, screen, s.notices.list(), process.argv, process.env]);
  for (const form of [MARK, Buffer.from(MARK).toString('hex'), Buffer.from(MARK).toString('base64').slice(0, 8), started.secret]) assert.ok(!everything.includes(form), form);
});
