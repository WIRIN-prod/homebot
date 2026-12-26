// The board and pipelines with workspaces: whose workspace a run works in, what it is given there, and that none of
// it is the server's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cannotRun } from '../../lib/pipeline.js';
import { createPipelines } from '../pipelines.js';
import { createTasks } from '../tasks.js';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';
import { remote } from '../places.js';
import { project, setup, url } from './two-orgs.js';

const sleep = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (const end = Date.now() + 20_000; ;) { const v = await f(); if (v) return v; assert.ok(Date.now() < end, `never: ${f}`); await sleep(); } };
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bw-')));
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// a runner as a workspace has it: a process of its own, with none of the service's environment and a home of its own
async function workspaceAt(t, home) {
  const dir = tmp(), socket = path.join(dir, 's'), keyFile = path.join(dir, 'key');
  fs.writeFileSync(keyFile, 'k');
  const code = `import { createRunner } from ${JSON.stringify(new URL('../runner.js', import.meta.url).href)};
    createRunner({ root: ${JSON.stringify(home)}, keyFile: ${JSON.stringify(keyFile)} }).listen(${JSON.stringify(socket)}, () => console.log('up'));`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((ok) => child.stdout.once('data', ok));
  return remote({ connect: async () => net.connect(socket), key: 'k', root: home });
}
// a project's folder in that home, cloned from an origin that holds one commit
function repository(home) {
  const origin = path.join(home, 'origin.git'), cwd = path.join(home, 'app');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, cwd], { stdio: 'ignore' });
  git(cwd, 'config', 'user.email', 't@t'); git(cwd, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(cwd, 'a'), '1'); git(cwd, 'add', 'a'); git(cwd, 'commit', '-qm', 'first'); git(cwd, 'push', '-q', 'origin', 'HEAD:main');
  return cwd;
}
const pipelinesFor = (cwd) => createPipelines({ projects: () => [{ id: 'p', label: 'P', cwd, team: 't1' }], apps: { runTask: async () => ({ run: 'flow' }) }, file: path.join(tmp(), 'pipelines.json'), homebot: 'http://gw', key: 'k'.repeat(20) });

test('pipeline commands get the workspace’s home and the project’s secrets, and nothing of the server’s', async (t) => {
  const home = tmp(), cwd = repository(home), space = await workspaceAt(t, home);
  const keys = { AGENTS_KEY: 'server-agents-key-000000', ASK_KEY: 'server-ask-key-00000000', HB_SERVER_ONLY: 'server-only-value-00000' };
  Object.assign(process.env, keys);
  t.after(() => { for (const k of Object.keys(keys)) delete process.env[k]; });
  const p = pipelinesFor(cwd), asked = [];
  p.runIn(async (id, user) => { asked.push([id, user]); return { ...space, secrets: async () => ({ DEPLOY_TOKEN: 'deploy-secret-value', DATABASE_URL: 'postgres://app-database-url' }) }; });
  p.savePipeline('p', [{ id: 'env', name: 'Env', command: 'echo "home=$HOME"; env; test -n "$DEPLOY_TOKEN" && test -n "$DATABASE_URL" && echo given', group: 'check' }]);
  const run = p.startByHand('p', 'u1');
  await until(() => p.view('p').runs[0].state === 'checking');
  await p.start(run.id, 'env');
  await until(async () => (await p.status(run.id, 'env')).state !== 'running');
  const log = (await p.detail(run.id)).steps[0].log;
  assert.equal(p.view('p').runs[0].state, 'built', log);
  assert.match(log, new RegExp(`^home=${home}$`, 'm'));
  assert.match(log, /^given$/m);
  assert.doesNotMatch(log, /server-|deploy-secret-value|app-database-url/, 'no key of the server’s, and the project’s own values are hidden');
  assert.ok(asked.every(([id, user]) => id === 'p' && user === 'u1'), JSON.stringify(asked));
  assert.ok(fs.existsSync(path.join(home, '.homebot', 'pipelines', run.id, 'env.log')), 'the log stays in the workspace');
  assert.ok(!('user' in p.view('p').runs[0]));
  assert.equal(p.view('p').workspaces, true);
});

test('a command that needs Docker or the server says so', () => {
  for (const c of ['docker build .', 'cd x && docker compose up -d', 'systemctl --user restart homebot-agents', 'sudo make install']) assert.match(cannotRun(c), /workspace/i, c);
  for (const c of ['npm test', 'cat docker-compose.yml.example', 'echo dockerfile']) assert.equal(cannotRun(c), '', c);
});

test('a folder that is not in the workspace is said, for a pipeline and for a ticket', async (t) => {
  const home = tmp(), elsewhere = repository(tmp()), space = await workspaceAt(t, home);
  const p = pipelinesFor(elsewhere);
  p.runIn(async () => space);
  p.savePipeline('p', [{ id: 'a', name: 'A', command: 'true', group: 'check' }]);
  p.startByHand('p');
  assert.match((await until(() => p.view('p').runs[0].state === 'failed' && p.view('p').runs[0])).line, /not in its workspace/);

  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 30, cacheMs: 0 });
  t.after(() => hub.close());
  const workspace = createWorkspace({ hub, file: path.join(tmp(), 'w.json'), every: 0, away: true });
  workspace.saveProjects([{ id: 'p', label: 'P', cwd: elsewhere }]);
  const tasks = createTasks({ workspace, hub, apps: { runTask: async () => ({ run: 'r' }) }, addWorktree: async () => assert.fail('not on the server'), file: path.join(tmp(), 'tasks.json'), homebot: 'x', key: 'k'.repeat(20) });
  tasks.runIn(async () => space);
  const made = await tasks.add({ project: 'p', title: 'T' });
  await assert.rejects(tasks.move(made.id, 'planning').then(() => tasks.start(made.id, 'plan')), /not in its workspace/);
});

test('a project folder need only exist in the workspace for a chat to open there', () => {
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 30, cacheMs: 0 });
  const away = createWorkspace({ hub, file: path.join(tmp(), 'w.json'), every: 0, away: true }), here = createWorkspace({ hub, file: path.join(tmp(), 'w.json'), every: 0 });
  assert.ok(away.createSession({ provider: 'claude', cwd: '/home/homebot/app' }));
  assert.throws(() => away.createSession({ provider: 'claude', cwd: 'app' }), /does not exist/);
  assert.throws(() => here.createSession({ provider: 'claude', cwd: '/home/homebot/app' }), /does not exist/);
  hub.close();
});

test('a team project’s run works in the project’s workspace with that project’s secrets, a private one in its owner’s', { skip: !url }, async (t) => {
  const made = [], fns = {};
  const spaces = { isolated: true, of: (who, team = null) => { const s = { id: team ? `p:${team.project}` : `u:${who.user}`, team }; made.push(s); return s; }, stop: async () => {} };
  const stub = (name) => ({ guard() {}, runIn: (fn) => { fns[name] = fn; }, view: () => ({ tasks: [], pipelines: {}, runs: [] }), all: () => [], waiting: () => [], byTicket: () => ({}), tool: async () => '', boardView: () => ({}), projectOfPr: () => '' });
  const s = await setup(t, { server: { masterKey: Buffer.alloc(32, 7).toString('base64'), spaces, tasks: stub('tasks'), pipelines: stub('pipelines') } });
  await s.json(s.admin, '/api/projects', { projects: [project('red-app', s.folder('red'), s.red), project('mine', s.folder('mine'))] });
  for (const [kind, owner, name, value] of [['project', 'red-app', 'DEPLOY_TOKEN', 'red-token-1234'], ['project', 'red-app', 'ANTHROPIC_API_KEY', 'sk-model-key'], ['project', 'red-app', 'dotted.name', 'x1234567'], ['team', s.red, 'TEAM_ONLY', 'team-value-1234']]) {
    await s.server.secrets.set(s.admin.who, { kind, owner, name, value });
  }
  const team = await fns.pipelines('red-app', s.ann.id);
  assert.equal(team.id, 'p:red-app');
  assert.deepEqual(await team.secrets(), { DEPLOY_TOKEN: 'red-token-1234' }, 'never a model key, the team’s own, or a name no shell takes');
  const own = await fns.tasks('mine', s.admin.id);
  assert.equal(own.id, `u:${s.admin.id}`);
  await assert.rejects(fns.tasks('red-app', '00000000-0000-0000-0000-000000000000'), /no longer/);
});
