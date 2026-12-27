const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
const write = (file, text, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, mode ? { mode } : {}); };
const read = (file) => fs.readFileSync(file, 'utf8');

function repo() {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'setup-')), 'app');
  fs.mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'a@example.com');
  git(root, 'config', 'user.name', 'A');
  write(path.join(root, '.gitignore'), '.env\ndeps/\n/out\nkept.cfg\n');
  write(path.join(root, 'tracked.txt'), 'tracked\n');
  write(path.join(root, 'deps', 'forced.txt'), 'x');
  git(root, 'add', '.gitignore', 'tracked.txt');
  git(root, 'commit', '-qm', 'start');
  return root;
}
let count = 0;
function tree(root) {
  const dir = `${root}-worktrees/t${++count}`;
  git(root, 'worktree', 'add', '-q', '-b', `homebot/t${count}`, dir);
  return dir;
}

test('listed ignored files and folders are copied, with their permissions; links inside are not; the command runs once', async () => {
  const { setUp } = await import('../agents/setup.js');
  const root = repo();
  write(path.join(root, '.env'), 'SECRET=1', 0o600);
  write(path.join(root, 'deps', 'bin', 'tool'), '#!/bin/sh', 0o755);
  fs.rmSync(path.join(root, 'deps', 'forced.txt'));
  fs.symlinkSync('/etc/hostname', path.join(root, 'deps', 'link'));
  const dir = tree(root);
  const what = { copy: '.env\n./deps/\nmissing.json', command: 'echo ran >> out' };
  const r = await setUp(root, dir, what);
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /not copied: missing\.json/);
  assert.equal(read(path.join(dir, '.env')), 'SECRET=1');
  assert.equal(fs.statSync(path.join(dir, '.env')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(dir, 'deps', 'bin', 'tool')).mode & 0o777, 0o755);
  assert.equal(fs.existsSync(path.join(dir, 'deps', 'link')), false);
  await setUp(root, dir, what);
  assert.equal(read(path.join(dir, 'out')), 'ran\n');
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.match((await setUp(root, tree(root), { copy: 'nothing' })).text, /None of the files/);
});

test('unsafe paths are refused', async () => {
  const { setUp, pathProblem } = await import('../agents/setup.js');
  for (const bad of ['/etc/passwd', '~/x', '../x', 'a/../../x', '.git/config', 'a/.GIT', '*.env', '.', ':(top)x']) assert.ok(pathProblem(`ok\n${bad}`), bad);
  assert.equal(pathProblem('.env\n\nconfig/[id]/local.json\n'), '');
  const root = repo(), outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
  write(path.join(outside, 'f'), 'no');
  write(path.join(root, 'loose.txt'), 'not ignored');
  fs.symlinkSync(path.join(outside, 'f'), path.join(root, '.env'));
  fs.symlinkSync(outside, path.join(root, 'out'));
  for (const [copy, why] of [['../x', /not allowed/], [path.join(outside, 'f'), /absolute/], ['.env', /is a link/], ['out/f', /passes through/], ['tracked.txt', /git tracks/], ['deps', /git tracks|ignore/], ['loose.txt', /does not ignore/]]) {
    if (copy === 'deps') git(root, 'add', '-f', 'deps/forced.txt');
    const dir = tree(root), r = await setUp(root, dir, { copy, command: 'touch ran' });
    assert.equal(r.ok, false, copy);
    assert.match(r.text, why, copy);
    assert.equal(fs.existsSync(path.join(dir, 'ran')), false);
  }
});

test('nothing is written through a link the branch has, or over its files, or where it would be committed', async () => {
  const { setUp } = await import('../agents/setup.js');
  const root = repo(), outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
  write(path.join(root, 'deps', 'a'), 'secret');
  fs.rmSync(path.join(root, 'deps', 'forced.txt'));
  write(path.join(root, 'kept.cfg'), 'project');

  const linked = tree(root);
  fs.symlinkSync(outside, path.join(linked, 'deps'));
  assert.match((await setUp(root, linked, { copy: 'deps' })).text, /is a link/);
  assert.deepEqual(fs.readdirSync(outside), []);

  const own = tree(root);
  write(path.join(own, 'kept.cfg'), 'branch');
  assert.equal((await setUp(root, own, { copy: 'kept.cfg' })).ok, true);
  assert.equal(read(path.join(own, 'kept.cfg')), 'branch');

  const open = tree(root);
  write(path.join(open, '.gitignore'), '');
  assert.match((await setUp(root, open, { copy: 'kept.cfg' })).text, /This branch does not ignore/);
});

test('the command has none of Homebot’s keys; a failure says how it ended; a chat’s new folder is taken away', async () => {
  const { setUp } = await import('../agents/setup.js');
  const root = repo();
  const keys = ['ASK_KEY', 'AGENTS_KEY', 'DATABASE_URL', 'PREFECT_API_AUTH_STRING', 'GH_TOKEN', 'GITHUB_TOKEN'];
  const had = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) process.env[k] = 'mine';
  try {
    const dir = tree(root);
    assert.equal((await setUp(root, dir, { command: `env | grep -E '^(${keys.join('|')})=' > out || true` })).ok, true);
    assert.equal(read(path.join(dir, 'out')), '');
  } finally { for (const [k, v] of Object.entries(had)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  const dir = tree(root);
  const r = await setUp(root, dir, { command: 'echo broken-here; exit 3', drop: true });
  assert.equal(r.ok, false);
  assert.match(r.text, /failed[\s\S]*broken-here/);
  assert.equal(fs.existsSync(dir), false);
  assert.match((await setUp(root, tree(root), { command: 'sleep 5', ms: 100 })).text, /did not finish in time/);
  // a folder of another repository gets nothing
  write(path.join(root, '.env'), 'x');
  const other = repo();
  assert.equal((await setUp(root, other, { copy: '.env' })).ok, true);
  assert.equal(fs.existsSync(path.join(other, '.env')), false);
});

test('a ticket waits for its new folder; a failure stops the run and Continue tries again', async () => {
  const { createTasks } = await import('../agents/tasks.js');
  const { addWorktree } = await import('../agents/git.js');
  const root = repo();
  const project = { id: 'p', label: 'P', cwd: root, setup: 'echo nope; exit 1' };
  const sessions = [], sent = [];
  let end;
  const workspace = { projects: () => [project], sessions: () => sessions, view: () => ({ sessions }), boardOf: () => '', isTeam: () => false, claim() {}, sessionOf: (chat) => sessions.find((x) => `c_${x.id}` === chat),
    createSession: (s) => { const made = { id: `s_${sessions.length}`, ...s }; sessions.push(made); return made; },
    send: async (id) => { sent.push(id); return { chat: `c_${id}` }; }, closeSession() {} };
  const tasks = createTasks({ workspace, hub: { onEnd(fn) { end = fn; }, stop() {}, state: () => ({}), reopen() {}, release() {} }, apps: { runTask: async () => ({ run: 'r' }) }, addWorktree,
    file: path.join(path.dirname(root), 'tasks.json'), homebot: 'x', key: 'k' });
  const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(ok()); };

  const made = await tasks.add({ project: 'p', title: 'One', type: 'story' });
  await tasks.move(made.id, 'planning');
  const t = () => tasks.all().find((x) => x.id === made.id);
  const step = () => t().steps.plan;
  await tasks.start(made.id, 'plan');
  await until(() => step().state === 'failed');
  assert.match(step().notes, /nope/);
  assert.equal(sent.length, 0);

  project.setup = 'echo ok > out';
  await tasks.resume(made.id);
  await tasks.start(made.id, 'plan');
  await until(() => sent.length === 1);
  assert.equal(read(path.join(t().cwd, 'out')), 'ok\n');

  // tickets inside, built at once: only the one whose folder cannot be set up fails, and Continue tries it again
  project.setup = 'case "$PWD" in *--2) echo inner-broke; exit 1;; esac';
  for (const title of ['A', 'B']) await tasks.add({ project: 'p', title, type: 'task', parent: made.id });
  await tasks.tool({ key: `c_${sent[0]}`, cwd: t().cwd }, 'ticket_report', { notes: 'planned' });
  end(`c_${sent[0]}`);
  await tasks.start(made.id, 'implement');
  const inner = (title) => tasks.all().find((x) => x.title === title);
  await until(() => sent.length === 2 && inner('A').work?.state === 'failed');
  assert.match(inner('A').work.notes, /inner-broke/);
  assert.equal(inner('B').work.state, 'running');

  tasks.stop(made.id);
  project.setup = 'true';
  await tasks.resume(made.id);
  await tasks.start(made.id, 'implement');
  await until(() => sent.length === 4 && inner('A').work.state === 'running');
});
