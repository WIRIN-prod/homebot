// Removing a worktree deletes files, so what matters is every case where it must not. Real git, a tmux server of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// through a runner (runner.test.js), the socket is the runner test's
if (!process.env.HOMEBOT_TEST_RUNNER) process.env.TMUXLAB_SOCKET = `hbw${process.pid}`;
const sock = process.env.TMUXLAB_SOCKET;
const { addWorktree, removeWorktree, worktrees } = await import('./via.js');
const { heldBy } = await import('../worktrees.js');
const { createServer } = await import('../server.js');
const { createWorkspace } = await import('../workspace.js');
const { createHub } = await import('../hub.js');
const { fakeProvider } = await import('../fake.js');

const tmux = (...args) => execFileSync('tmux', ['-L', sock, ...args], { stdio: 'pipe' });
test.after(() => { try { tmux('kill-server'); } catch {} });

const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' }).toString();
const put = (dir, name, text = 'x\n') => fs.writeFileSync(path.join(dir, name), text);
const commit = (dir, name) => { put(dir, name); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', name); };

async function made() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trees-')));
  sh(root, 'init', '-q', '-b', 'main');
  put(root, '.gitignore', '.env\nnode_modules/\n');
  commit(root, 'a.txt');
  const dir = await addWorktree(root, 'one');
  const row = async (at = dir) => (await worktrees(root)).find((t) => t.dir === at);
  return { root, dir, row, branch: `homebot/${path.basename(dir)}` };
}
const refused = async (m, why, shown = []) => {
  if (why) assert.match((await m.row()).why, why);
  await assert.rejects(removeWorktree(m.root, m.dir, shown), why || /./);
  assert.ok(fs.existsSync(m.dir), 'the folder stays');
};

test('a merged and clean one is removed, and its branch stays', async () => {
  const m = await made();
  commit(m.dir, 'work.txt');
  sh(m.root, 'merge', '-q', '--ff-only', m.branch);
  const row = await m.row();
  assert.deepEqual([row.branch, row.why, row.ignored, row.size > 0], [m.branch, '', [], true]);
  await removeWorktree(m.root, m.dir, []);
  assert.ok(!fs.existsSync(m.dir));
  assert.ok(sh(m.root, 'branch', '--list', m.branch).includes(m.branch));
  assert.deepEqual(await worktrees(m.root), []);
});

test('uncommitted, untracked and unpushed work stays; pushed work may go', async () => {
  let m = await made();
  put(m.dir, 'a.txt', 'changed\n');
  await refused(m, /uncommitted or untracked/);
  m = await made();
  put(m.dir, 'new.txt');
  await refused(m, /uncommitted or untracked/);
  m = await made();
  sh(m.dir, 'update-index', '--assume-unchanged', 'a.txt');
  put(m.dir, 'a.txt', 'hidden\n');
  await refused(m, /does not see/);
  m = await made();
  commit(m.dir, 'work.txt');
  await refused(m, /neither pushed nor in the main branch/);
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'bare-'));
  sh(bare, 'init', '-q', '--bare');
  sh(m.root, 'remote', 'add', 'origin', bare);
  sh(m.dir, 'push', '-q', 'origin', m.branch);
  assert.equal((await m.row()).why, '');
  await removeWorktree(m.root, m.dir, []);
  assert.ok(!fs.existsSync(m.dir));
});

test('an open rebase, a lock and a terminal keep it', async () => {
  let m = await made();
  commit(m.dir, 'a2.txt'); sh(m.root, 'merge', '-q', '--ff-only', m.branch);
  try { sh(m.dir, 'rebase', '-x', 'false', 'HEAD~1'); } catch {}
  await refused(m, /rebase or merge is open/);
  m = await made();
  sh(m.root, 'worktree', 'lock', m.dir);
  await refused(m, /locked/);
  m = await made();
  fs.mkdirSync(path.join(m.dir, 'node_modules', 'deep'), { recursive: true });
  tmux('new-session', '-d', '-s', 'held', '-c', path.join(m.dir, 'node_modules', 'deep'), 'sleep 60');
  await refused(m, /terminal/, ['node_modules/']);
  tmux('kill-session', '-t', 'held');
  assert.equal((await m.row()).why, '');
});

test('ignored files are listed, and a list that changed since is refused', async () => {
  const m = await made();
  put(m.dir, '.env', 'SECRET=1\n');
  assert.deepEqual((await m.row()).ignored, ['.env']);
  await refused(m, null, []);
  fs.mkdirSync(path.join(m.dir, 'node_modules')); put(m.dir, 'node_modules/x');
  await assert.rejects(removeWorktree(m.root, m.dir, ['.env']), /changed/);
  await removeWorktree(m.root, m.dir, ['.env', 'node_modules/']);
  assert.ok(!fs.existsSync(m.dir));
});

test('a file changed between listing and removing is caught', async () => {
  const m = await made();
  assert.equal((await m.row()).why, '');
  put(m.dir, 'a.txt', 'late\n');
  await assert.rejects(removeWorktree(m.root, m.dir, []), /uncommitted/);
});

test('the project folder, a hand-made worktree and a path outside are never offered or removed', async () => {
  const m = await made();
  const hand = `${m.root}-by-hand`, beside = `${m.root}-worktrees/hand`;
  sh(m.root, 'worktree', 'add', '-q', '-b', 'homebot/hand', hand);
  sh(m.root, 'worktree', 'add', '-q', '-b', 'mine', beside); // beside Homebot's, but not on its branches
  assert.deepEqual((await worktrees(m.root)).map((t) => t.dir), [m.dir]);
  for (const dir of [m.root, hand, beside, os.tmpdir(), `${m.dir}/../../${path.basename(m.root)}`]) {
    await assert.rejects(removeWorktree(m.root, dir, []), /not a worktree Homebot made/);
  }
});

test('an inner ticket’s worktree is listed and removed like any other', async () => {
  const m = await made();
  const inner = await addWorktree(m.dir, '7', { sub: true });
  assert.equal((await m.row(inner)).why, '');
  await removeWorktree(m.root, inner, []);
  assert.ok(!fs.existsSync(inner) && fs.existsSync(m.dir));
});

test('a project, a chat, a running or unfinished ticket and an open pull request keep it', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'held-')));
  const ticket = { n: 4, cwd: dir, pr: 'https://github.com/o/r/pull/1' };
  const ask = (more = {}) => heldBy(more.dir || dir, { projects: [], sessions: [], tickets: [], stateOf: (t) => t.state || 'done', pullRequest: async () => ({ state: 'MERGED' }), ...more });
  assert.equal(await ask(), '');
  assert.equal(await ask({ tickets: [ticket] }), '');
  assert.match(await ask({ projects: [{ cwd: `${dir}/sub` }] }), /project/);
  assert.match(await ask({ sessions: [{ cwd: dir, name: 'Fix it' }] }), /Fix it/);
  assert.doesNotMatch(await ask({ sessions: [{ cwd: dir, name: 'Theirs' }], seeChat: () => false }), /Theirs/);
  // a finished ticket's step chat stays open for good: it counts only while it works
  assert.equal(await ask({ sessions: [{ cwd: dir, ticket: 't', state: 'idle' }] }), '');
  assert.match(await ask({ sessions: [{ cwd: dir, ticket: 't', state: 'working', name: 'Step' }] }), /Step/);
  assert.match(await ask({ tickets: [{ ...ticket, state: 'running' }] }), /running/);
  assert.match(await ask({ dir: `${dir}--9`, tickets: [{ ...ticket, state: 'running' }] }), /running/);
  for (const state of ['failed', 'stopped', 'idle']) assert.match(await ask({ tickets: [{ ...ticket, state }] }), /not finished/);
  assert.match(await ask({ tickets: [ticket], pullRequest: async () => ({ state: 'OPEN' }) }), /still open/);
  assert.match(await ask({ tickets: [ticket], pullRequest: async () => null }), /cannot find out/);
  assert.match(await ask({ tickets: [ticket], pullRequest: async () => { throw new Error('gh'); } }), /cannot find out/);
});

test('the routes list, refuse while a chat or a run uses it, and remove', async (t) => {
  const m = await made();
  const hub = createHub({ claude: fakeProvider('claude') });
  const workspace = createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trees-ws-')), 'workspace.json') });
  workspace.saveProjects([{ id: 'p', label: 'P', cwd: m.root }]);
  let state = 'running';
  const gone = [];
  const tasks = { all: () => [{ n: 3, title: 'Work', project: 'p', cwd: m.dir }], stateOf: () => state, folderRemoved: (...args) => gone.push(args) };
  const server = createServer({ hub, workspace, tasks, key: 'test-key-0123456789' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); hub.close(); });
  const call = async (at, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${at}`, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer test-key-0123456789' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const list = async () => (await call('/api/worktrees?project=p')).body.worktrees;
  const remove = (more) => call('/api/worktrees/remove', { project: 'p', cwd: m.dir, ignored: [], ...more });
  assert.deepEqual((await list()).map((w) => [w.label, w.why]), [['#3 Work', 'Ticket #3 is running.']]);
  assert.equal((await remove()).status, 409);
  state = 'done';
  const session = workspace.createSession({ provider: 'claude', cwd: m.dir, project: 'p' });
  assert.match((await remove()).body.error, /chat/);
  workspace.closeSession(session.id);
  assert.equal((await remove({ cwd: m.root })).status, 404);
  assert.equal((await remove({ ignored: undefined })).status, 400);
  assert.equal((await call('/api/worktrees?project=nope')).status, 404);
  assert.ok(fs.existsSync(m.dir));
  assert.equal((await remove()).status, 200);
  assert.ok(!fs.existsSync(m.dir));
  assert.deepEqual(gone, [[m.dir, 'p']]);
});
