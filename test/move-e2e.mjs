// `agents/upgrade.js move` rehearsed for real: the agent service as a systemd unit of its own, the move as its own
// systemd job, real workspaces, a stand-in model and Prefect. It moves a one-person Homebot, fails on purpose twice,
// is killed once, moves, works (chat, terminal, file, ticket, pipeline), and goes back.
// Run it with: test/stage.sh up && test/stage.sh upgrade-move
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { request } from 'playwright-core';
import { bash, model, plan, prefect } from './stand-ins.mjs';

const env = process.env;
assert.match(env.HOMEBOT_WORKSPACE_PREFIX || '', /stage/, 'run me with test/stage.sh upgrade-move, never against a live Homebot');
const UNIT = 'homebot-stage-agents', JOB = 'homebot-stage-move';
const HOME = 'https://localhost:18444', PASSWORD = env.DOCS_PASSWORD, SHOP = 'homebot';
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-move-'));
const ME = `${DIR}/home`, INSTALL = `${ME}/install`, STATE = `${ME}/.config/homebot`, ENV = `${STATE}/agents.env`;
const UNITS = `${env.XDG_RUNTIME_DIR}/systemd/user`;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (test, what, seconds = 180) => {
  for (const end = Date.now() + seconds * 1000; ; await sleep(500)) {
    const value = await test().catch((e) => { if (e.stop) throw e; return false; });
    if (value) return value;
    assert.ok(Date.now() < end, `timed out: ${what}`);
  }
};
const sh = (cmd, args, options = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
const systemctl = (...args) => sh('systemctl', ['--user', ...args]);

// ---- an install of its own: a clone of this commit, with its own main to deploy from ----

fs.mkdirSync(STATE, { recursive: true });
sh('git', ['clone', '-q', '--bare', '--no-hardlinks', '.', `${DIR}/origin.git`]);
sh('git', ['-C', `${DIR}/origin.git`, 'update-ref', 'refs/heads/main', sh('git', ['rev-parse', 'HEAD']).trim()]);
sh('git', ['-C', `${DIR}/origin.git`, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
sh('git', ['clone', '-q', '-b', 'main', `${DIR}/origin.git`, INSTALL]);
sh('cp', ['-a', 'agents/node_modules', `${INSTALL}/agents/node_modules`]);
fs.writeFileSync(`${ME}/.gitconfig`, '[user]\n\tname = Owner\n\temail = owner@example.test\n');

const kept = Object.fromEntries(Object.entries(env).filter(([k]) => /^(HOMEBOT_|DOCS_DIR|AGENTS_(KEY|PORT)|AUTH_SECRET|DOCS_PASSWORD|TMUXLAB_KEY|DB_NAME|READER_PORT)/.test(k) && k !== 'HOMEBOT_SERVER_PIPELINE'));
const settings = {
  ...kept, HOME: ME, AGENTS_STATE: `${STATE}/workspace.json`, AGENTS_SEED: '/nonexistent', AGENTS_UPLOADS: `${ME}/homebot-uploads`,
  DATABASE_URL: `postgres://homebot:${env.DB_PASSWORD}@127.0.0.1:${env.DB_PORT}/homebot`, HOMEBOT_MASTER_KEY_FILE: `${STATE}/master.key`,
  TMUXLAB_UPSTREAM: '127.0.0.1:7682', TMUXLAB_HOME: `${DIR}/tmuxlab`, HOMEBOT_ANTHROPIC_URL: model.url, ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: 'sk-standin-on-the-server',
  PREFECT_API: `${prefect.url}/api`, PREFECT_WORKER: `${env.HOMEBOT_APP_PREFIX}-no-worker`, HOMEBOT_APPS: `${DIR}/old-apps`, ASK_BIND: '127.0.0.1', ASK_PORT: '7693', ASK_KEY: 'stage-ask-key-0123456789',
};
fs.mkdirSync(`${DIR}/old-apps/homebot-task`, { recursive: true });
fs.copyFileSync('agents/task-flow.py', `${DIR}/old-apps/homebot-task/main.py`);
fs.writeFileSync(ENV, Object.entries(settings).map(([k, v]) => `${k}="${v}"`).join('\n') + '\n', { mode: 0o600 });
const envWas = fs.readFileSync(ENV, 'utf8');
fs.mkdirSync(UNITS, { recursive: true });
// `sick` makes the service refuse to start once the move's setting is there: a failure after the switch
fs.writeFileSync(`${UNITS}/${UNIT}.service`, `[Service]
WorkingDirectory=${INSTALL}/agents
EnvironmentFile=${ENV}
Environment=PATH=${env.PATH}
ExecStartPre=/bin/sh -c '! { [ -e ${DIR}/sick ] && [ -n "$HOMEBOT_SERVER_PIPELINE" ]; }'
ExecStart=${process.execPath} server.js
StandardOutput=append:${DIR}/service.log
StandardError=append:${DIR}/service.log
`);
systemctl('daemon-reload');

// as the owner does it over SSH, with nothing of this shell's but what a login has
const shellEnv = { PATH: env.PATH, HOME: ME, XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR, HOMEBOT_AGENTS_UNIT: UNIT, HOMEBOT_MOVE_UNIT: JOB };
// not execFileSync: the stand-ins live in this process, and have to go on answering
const upgrade = (command) => promisify(execFile)(process.execPath, [`--env-file=${ENV}`, 'agents/upgrade.js', command], { cwd: INSTALL, env: shellEnv });
const logs = () => fs.readdirSync(STATE).filter((f) => /^move-.*\.log$/.test(f)).sort();
const lastLog = () => fs.readFileSync(`${STATE}/${logs().at(-1)}`, 'utf8');
const jobOver = () => until(async () => sh('systemctl', ['--user', 'list-units', '--no-legend', `${JOB}.service`]).trim() === '', 'the move job to end', 900);
async function move() {
  await upgrade('move');
  await jobOver();
  const results = lastLog().split('\n').filter((l) => l.startsWith('RESULT:'));
  assert.equal(results.length, 1, lastLog());
  return results[0];
}
const sql = (q) => sh('docker', ['exec', env.DB_NAME, 'psql', '-tAU', 'homebot', '-d', 'homebot', '-c', q]).trim();

// ---- the owner, through Caddy ----

let owner;
const call = async (at, body, method = body === undefined ? 'GET' : 'POST') => {
  const r = await owner.fetch(`${HOME}${at}`, { method, data: body, timeout: 180_000 });
  const text = await r.text();
  assert.ok(r.ok(), `${at}: ${r.status()} ${text.slice(0, 300)}`);
  try { return JSON.parse(text); } catch { return text; }
};
const api = (p, body) => call(`/agents/api/${p}`, body);
async function say(text, session, cwd) {
  session ||= (await api('sessions', { provider: 'claude', project: SHOP, cwd, mode: 'auto' })).session.id;
  await api(`sessions/${session}/send`, { text, mode: 'auto' });
  return session;
}
const chatOf = (session) => until(async () => (await api('workspace')).sessions.find((s) => s.id === session)?.chat, 'the chat to start');
const reply = (id, has) => until(async () => JSON.stringify((await api(`chats/${id}/older`)).items).includes(has), `the reply with ${has}`);
async function terminal(cwd, word) {
  await until(async () => (await call('/tmux/api/sessions')) && true, 'the terminal server');
  await call('/tmux/api/sessions', { name: word, cwd });
  await call(`/tmux/api/windows/${word}/0/keys`, { text: `echo ${word}-$((1+1)); test -S /var/run/docker.sock && echo on-the-server || echo in-a-workspace`, keys: ['Enter'] });
  return until(async () => { const { text } = await call(`/tmux/api/windows/${word}/0/capture`); return text.includes(`${word}-2`) && /^(on-the-server|in-a-workspace)/m.test(text) && text; }, 'the command in the terminal');
}
const seen = async () => {
  const ws = await api('workspace'), board = await api('tasks');
  return { projects: ws.projects.map((p) => [p.id, p.label, p.cwd]), sessions: ws.sessions.map((s) => [s.id, s.chat, s.cwd]), tickets: board.tasks.map((t) => [t.id, t.title, t.cwd]) };
};
const serverHas = () => ({ env: fs.readFileSync(ENV, 'utf8'), host: sql('select host_workspace from orgs') });
const step = (name) => console.log(`ok - ${name}`);

let failed = 0;
try {
  // ---- a one-person Homebot in its host workspace ----
  systemctl('start', UNIT);
  owner = await request.newContext({ ignoreHTTPSErrors: true, extraHTTPHeaders: { origin: HOME } });
  await until(async () => (await owner.fetch(`${HOME}/api/auth/state`)).ok(), 'the agent service');
  await call('/api/auth/setup', { passphrase: PASSWORD, email: 'owner@example.test', password: PASSWORD });
  sql('update orgs set host_workspace = true');
  systemctl('restart', UNIT);
  await until(async () => (await owner.fetch(`${HOME}/api/auth/state`)).ok(), 'the agent service');
  await api('secrets', { kind: 'org', name: 'ANTHROPIC_API_KEY', value: 'sk-standin-for-workspaces' });
  await api('projects', { projects: [{ id: SHOP, label: 'Homebot', cwd: INSTALL }] });
  const first = await say('PLAN:[]END hello before the move', null, INSTALL);
  await reply(await chatOf(first), 'ok');
  assert.match(await terminal(INSTALL, 'before'), /^on-the-server/m);
  await api('tasks', { title: 'Made before', text: 'Waits.', project: SHOP });
  await api('pipelines', { project: SHOP, steps: [{ id: 'test', name: 'Tests', command: 'test -f README.md', group: 'check' },
    { id: 'ship', name: 'Ship', command: `test -S /var/run/docker.sock && echo yes > ${DIR}/deployed`, group: 'deploy' }] });
  const before = await seen();
  await until(async () => (await api('workspace')).sessions.every((s) => !['working', 'needs'].includes(s.state)), 'the chats to be quiet');
  step('a one-person Homebot in its host workspace: a chat, a terminal, a ticket and a pipeline');

  // ---- it fails during the copy, and goes back ----
  fs.writeFileSync(`${INSTALL}/locked`, 'cannot be read');
  fs.chmodSync(`${INSTALL}/locked`, 0);
  assert.match(await move(), /^RESULT: the move failed, and Homebot is back as it was\. .*reading/, lastLog());
  assert.deepEqual(serverHas(), { env: envWas, host: 't' });
  assert.deepEqual(await seen(), before);
  fs.rmSync(`${INSTALL}/locked`, { force: true });
  step('a failure during the copy: back by itself, and everything as before');

  // ---- it fails at the start after the switch, and goes back ----
  fs.writeFileSync(`${DIR}/sick`, '');
  assert.match(await move(), /^RESULT: the move failed, and Homebot is back as it was\. /, lastLog());
  assert.match(lastLog(), /Checked: all \d+ files are in the workspace/);
  assert.deepEqual(serverHas(), { env: envWas, host: 't' });
  assert.deepEqual(await seen(), before);
  fs.rmSync(`${DIR}/sick`);
  step('a failure at the start after the switch: back by itself, the database and agents.env as before');

  // ---- killed halfway, then run again ----
  const had = logs().length;
  await upgrade('move');
  await until(async () => logs().length > had && lastLog().includes('Stopping the agent service'), 'the job to stop the service', 120);
  systemctl('kill', '--signal=KILL', `${JOB}.service`);
  await jobOver();
  assert.ok(!lastLog().includes('RESULT:'), `it was over before it was killed:\n${lastLog()}`);
  step('the job was killed halfway');
  assert.match(await move(), /^RESULT: moved\./, lastLog());
  assert.deepEqual(serverHas(), { env: `${envWas}HOMEBOT_SERVER_PIPELINE=${SHOP}\n`, host: 'f' });
  assert.equal(fs.statSync(ENV).mode & 0o777, 0o600);
  step('run again, it moves: the counts, a command in the workspace and the pipeline’s setting were checked');

  // ---- what works afterwards ----
  const moved = '/home/homebot/install';
  const after = await seen();
  assert.deepEqual(after.projects, [[SHOP, 'Homebot', moved]]);
  assert.equal(after.sessions.length, before.sessions.length);
  assert.equal(after.tickets.length, before.tickets.length);
  await say('PLAN:[]END and after it', first);
  await reply(await chatOf(first), 'and after it');
  const made = await say(`look ${plan(bash('cat README.md | head -1; test -S /var/run/docker.sock || echo no-docker-here'))}`, null, moved);
  await reply(await chatOf(made), 'no-docker-here');
  step('a chat from before goes on, and a new one runs in the workspace');
  assert.match(await terminal(moved, 'after'), /^in-a-workspace/m);
  step('a terminal is in the workspace');
  assert.match(await api('shell', { cwd: moved, command: 'echo written-after > note.md; cat note.md' }).then((r) => r.output), /written-after/);
  assert.match(JSON.stringify(await api(`files?cwd=${encodeURIComponent(moved)}&q=note`)), /note\.md/);
  assert.ok(!fs.existsSync(`${INSTALL}/note.md`), 'the server’s copy is left alone');
  step('a file is written and read in the workspace');

  await api('tasks/workflows', { workflow: { id: 'one', name: 'One step', nodes: [{ id: 'build', name: 'Build', provider: 'claude', mode: 'auto', prompt: 'Do what the ticket says, commit it, and report.', x: 0, y: 0, column: 'building' }], edges: [] } });
  const { task } = await api('tasks', { project: SHOP, type: 'story', title: 'A banner', workflow: 'one', text: `Add a banner. ${plan(bash('echo banner > banner.txt && git add banner.txt && git commit -qm banner && echo committed'), ['mcp__homebot__ticket_report', { notes: 'The banner is in.' }])}` });
  await api(`tasks/${task.id}/move`, { column: 'building' });
  await until(async () => {
    const t = await api(`tasks/${task.id}`), s = (t.task || t).steps?.build;
    if (s?.state === 'failed') throw Object.assign(new Error(s.line || s.notes), { stop: true });
    return s?.state === 'done';
  }, 'the ticket’s step', 300);
  step('a ticket is built in the workspace');

  const { run } = await api('pipelines/start', { project: SHOP });
  const runNow = async () => { const r = await api(`pipelines/${run.id || run}`); return r.run || r; };
  const state = (wanted) => until(async () => {
    const r = await runNow();
    if (/failed|stopped/.test(r.state)) throw Object.assign(new Error(`${r.state}: ${r.line}`), { stop: true });
    return r.state === wanted && r;
  }, `the run to be ${wanted}`, 300);
  const waiting = await state('waiting');
  await api(`pipelines/${waiting.id}/ok`, { commit: waiting.commit });
  await until(async () => fs.existsSync(`${DIR}/deployed`), 'the deploy step, on the server', 300);
  await state('deployed');
  step('a harmless pipeline deploys, on the server');

  // ---- and back ----
  systemctl('stop', UNIT);
  await upgrade('back');
  systemctl('start', UNIT);
  await until(async () => (await owner.fetch(`${HOME}/api/auth/state`)).ok(), 'the agent service');
  assert.deepEqual(serverHas(), { env: envWas, host: 't' });
  assert.ok(!fs.existsSync(`${STATE}/move.json`));
  const back = await seen();
  assert.deepEqual(back.projects, before.projects);
  for (const s of before.sessions) assert.deepEqual(back.sessions.find((x) => x[0] === s[0]), s);
  for (const t of before.tickets) assert.deepEqual(back.tickets.find((x) => x[0] === t[0]), t);
  await say('PLAN:[]END back again', first);
  await reply(await chatOf(first), 'back again');
  assert.match(await terminal(INSTALL, 'back'), /^on-the-server/m);
  step('back: the host workspace, agents.env, projects, chats and tickets as before; a chat and a terminal work');
} catch (e) {
  failed = 1;
  console.log(`NOT OK - ${e.message}\n${e.stack.split('\n').filter((l) => l.startsWith('    at ')).slice(0, 4).join('\n')}`);
  console.log(`see ${DIR}/service.log and ${STATE}/move-*.log`);
} finally {
  await owner?.dispose();
  for (const [unit, action] of [[JOB, 'stop'], [UNIT, 'stop'], [UNIT, 'reset-failed']]) try { systemctl(action, `${unit}.service`); } catch {}
  fs.rmSync(`${UNITS}/${UNIT}.service`, { force: true });
  systemctl('daemon-reload');
  if (!failed) fs.rmSync(DIR, { recursive: true, force: true });
}
process.exit(failed);
