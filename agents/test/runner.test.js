// The runner inside a workspace and the service's side of it, over a Unix socket in place of `docker exec`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createRunner, messages, prove, same } from '../runner.js';
import { remote, runnerKey } from '../places.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = runnerKey('secret', 'u-ana');

async function setup(t, { key = KEY, terminals } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-'));
  const root = path.join(base, 'home'), keyFile = path.join(base, 'key'), socket = path.join(base, 's');
  fs.mkdirSync(root);
  fs.writeFileSync(keyFile, key);
  const open = new Set();
  let server;
  const start = async () => {
    server = createRunner({ root, keyFile, jobs: path.join(base, 'jobs'), terminals }).on('connection', (c) => { open.add(c); c.on('close', () => open.delete(c)); });
    await new Promise((ok) => server.listen(socket, ok));
  };
  const drop = () => { for (const c of open) c.destroy(); };
  const stop = () => new Promise((ok) => { server.close(ok); drop(); });
  await start();
  t.after(stop);
  const connect = async () => net.connect(socket);
  return { base, root, connect, drop, stop, start, at: (more = {}) => remote({ connect, key: KEY, root, pause: 50, ...more }) };
}

test('commands run in a folder of the workspace, and their output is carried back as it comes', async (t) => {
  const { root, at } = await setup(t);
  const seen = [];
  const r = await at().shell('echo one; sleep 1; echo two; exit 3', root, 10_000, (s) => seen.push(s));
  assert.deepEqual(r, { output: 'one\ntwo', exit: 3, timedOut: false });
  assert.equal(seen[0], 'one\n', 'the first line came before the command ended');
});

test('paths and links that lead out of the workspace are refused', async (t) => {
  const { base, root, at } = await setup(t);
  fs.symlinkSync(base, path.join(root, 'out'));
  fs.writeFileSync(path.join(base, 'secret.txt'), 'x');
  fs.symlinkSync(path.join(base, 'secret.txt'), path.join(root, 'build'));
  for (const cwd of [base, `${root}/..`, path.join(root, 'out'), '/']) {
    await assert.rejects(at().shell('pwd', cwd), { status: 404 }, cwd);
    await assert.rejects(at().findFiles(cwd, ''), { status: 404 }, cwd);
  }
  assert.equal(await at().latestBuild(root, 'build'), null);
  assert.equal(await at().latestBuild(root, '../secret.txt'), null);
});

test('neither side believes another workspace’s key', async (t) => {
  const { root, at } = await setup(t);
  await assert.rejects(at({ key: runnerKey('secret', 'u-bo') }).repo(root), /key/);
  const other = await setup(t, { key: runnerKey('secret', 'u-bo') });
  await assert.rejects(other.at().repo(other.root), /key/);
});

test('very large output is cut, and the command still ends', async (t) => {
  const { root, at } = await setup(t);
  const r = await at().shell('head -c 5000000 /dev/zero | tr "\\0" x; echo done >&2; exit 0', root);
  assert.equal(r.exit, 0);
  assert.ok(r.output.length <= 20_000);
});

test('what a workspace sends is checked for size, type and path', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bad-'));
  const lies = async (result, call) => {
    const socket = path.join(base, `${Math.random().toString(36).slice(2)}`);
    // a taken-over workspace: it has its own key, and answers as it likes
    const server = net.createServer((c) => {
      let n = 0;
      c.on('error', () => {}).on('data', (d) => c.write(n++ ? `${result}\n` : `${JSON.stringify({ proof: prove(KEY, 'runner', JSON.parse(d).nonce, 'x') })}\n`));
      c.write(`${JSON.stringify({ nonce: 'x' })}\n`);
    });
    await new Promise((ok) => server.listen(socket, ok));
    t.after(() => server.close());
    return call(remote({ connect: async () => net.connect(socket), key: KEY, root: '/home/homebot' }));
  };
  const answer = (v) => JSON.stringify({ result: v });
  await assert.rejects(lies(answer({ output: 'x', exit: 'no', timedOut: false }), (s) => s.shell('x', '/home/homebot')), { status: 502 });
  await assert.rejects(lies(answer({ file: '/etc/shadow', size: 1, at: 1 }), (s) => s.latestBuild('/home/homebot', 'x')), { status: 502 });
  await assert.rejects(lies(answer(['../../x']), (s) => s.findFiles('/home/homebot', '')), { status: 502 });
  await assert.rejects(lies(answer('/root/elsewhere'), (s) => s.addWorktree('/home/homebot', 'x')), { status: 502 });
  await assert.rejects(lies('x'.repeat(20_000_000), (s) => s.changes('/home/homebot')), { status: 502 });
});

test('a lost connection, or a runner that starts again, does not lose a running command', async (t) => {
  const { root, at, drop, stop, start } = await setup(t);
  const command = 'echo ran >> ran; echo one; sleep 2; echo two';
  const running = at().shell(command, root, 20_000);
  await wait(500);
  drop();
  await wait(300);
  await stop();
  await start();
  assert.deepEqual(await running, { output: 'one\ntwo', exit: 0, timedOut: false });
  assert.equal(fs.readFileSync(path.join(root, 'ran'), 'utf8'), 'ran\n', 'run once');
});

test('a command that outlasts its time is ended, with what it started', async (t) => {
  const { root, at } = await setup(t);
  const r = await at().shell('(sleep 3; touch late) & sleep 30', root, 500);
  assert.deepEqual([r.exit, r.timedOut], [null, true]);
  await wait(3200);
  assert.ok(!fs.existsSync(path.join(root, 'late')));
});

test('the git, folder, build, terminal, board and pipeline tests pass against the runner', { timeout: 300_000 }, () => {
  const files = ['git', 'review', 'review-exact', 'build', 'terminal', 'branch-check', 'parallel', 'pipelines', 'worktrees'].map((n) => new URL(`${n}.test.js`, import.meta.url).pathname);
  const env = { ...process.env, HOMEBOT_TEST_RUNNER: '1', TMUXLAB_SOCKET: `hbr${process.pid}` };
  delete env.NODE_TEST_CONTEXT; // so the run reports like any other
  const r = spawnSync(process.execPath, ['--test', ...files], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`.slice(-4000));
});

// The service runs no command and no git of its own for a request: that is the runner's, or the host workspace's
// (places.js). What is left is named here, with the ticket that moves it.
test('nothing else in the agent service runs a user’s command or git', () => {
  const dir = new URL('..', import.meta.url);
  const INSIDE = ['runner.js', 'places.js', 'git.js', 'folder.js', 'build.js', 'terminal.js', 'branch-check.js', 'setup.js', 'pipeline-run.js', 'pipeline-git.js', 'archive.js'];
  const LEFT = {
    'codex.js': '#119', 'opencode-server.js': '#119', 'helpers.js': '#119', 'config.js': '#121',
    'app-ops.js': 'the manager’s own', 'workspaces.js': 'the manager’s own', 'fake.js': 'stand-ins', 'fake-apps.js': 'stand-ins', 'upgrade.js': 'the server owner’s own command, never for a request',
    'data-export.js': 'only tar, over an export the service has just written itself',
    'backup.js': 'the server owner’s own command, never for a request', 'update.js': 'the server owner’s own command, never for a request',
  };
  // what may still be imported: none of these runs anything
  const ALLOWED = [/^import \{ saveUpload, uploaded \} from '\.\/folder\.js';/];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !INSIDE.includes(f) && !LEFT[f])) {
    for (const line of fs.readFileSync(new URL(file, dir), 'utf8').split('\n').filter((l) => /^\s*(import|export)\b.* from |\bimport\(/.test(l))) {
      const runs = /child_process|['"]\.\/(folder|build|git)\.js['"]|git-safe/.test(line) && !ALLOWED.some((ok) => ok.test(line));
      const terminal = line.includes("'./terminal.js'") && !line.startsWith('import { NEEDS_YOU } from');
      assert.ok(!runs && !terminal, `${file}: ${line}`);
    }
  }
});

test('a connection to the terminal server is handed over byte for byte, and only to who holds the key', async (t) => {
  const echo = net.createServer((c) => c.pipe(c));
  await new Promise((ok) => echo.listen(0, '127.0.0.1', ok));
  let dialled = 0;
  const { at } = await setup(t, { terminals: async () => { dialled++; return net.connect(echo.address().port, '127.0.0.1'); } });
  t.after(() => echo.close());
  const stream = await at().terminals();
  const sent = Buffer.from([0x81, 0x00, 0xff, 0x0a, 0xc3, 0x0a, 0x7b]); // a frame: neither text nor lines
  const got = await new Promise((ok) => { let all = Buffer.alloc(0); stream.on('data', (d) => { all = Buffer.concat([all, d]); if (all.length >= sent.length) ok(all); }); stream.write(sent); });
  stream.destroy();
  assert.deepEqual(got, sent);
  await assert.rejects(at({ key: runnerKey('secret', 'u-bo') }).terminals(), /key/);
  assert.equal(dialled, 1);
  // looking without waking goes the other way in
  await assert.rejects(at({ peek: async () => { throw Object.assign(new Error('asleep'), { status: 409 }); } }).terminals({ wake: false }), { status: 409 });
});

test('a message that cannot be taken ends its own connection, and nothing else', async () => {
  for (const sent of ['{"nonce":{"toString":1}}\n', 'not json\n', 'null\n']) {
    const stream = new PassThrough();
    const closed = new Promise((ok) => stream.on('error', ok));
    messages(stream, {}, (m) => String(m.nonce));
    stream.write(sent);
    assert.equal((await closed).status, 502, sent);
  }
  assert.equal(same('é'.repeat(64), 'a'.repeat(64)), false);
  assert.equal(same('a'.repeat(64), 'a'.repeat(64)), true);
});

test('each request keeps its own token and name, also while another runs', async (t) => {
  const { root, at } = await setup(t);
  const as = (name) => at({ env: async () => ({ GH_TOKEN: name, GIT_AUTHOR_NAME: name }) });
  const command = 'sleep 0.4; echo "$GH_TOKEN $GIT_AUTHOR_NAME"';
  const [ana, bo] = await Promise.all([as('ana').shell(command, root), wait(100).then(() => as('bo').shell(command, root))]);
  assert.deepEqual([ana.output, bo.output], ['ana ana', 'bo bo']);
  assert.equal(process.env.GH_TOKEN === 'ana' || process.env.GH_TOKEN === 'bo', false);
});

test('a schedule’s check runs in the workspace, and is ended when its time is up', async (t) => {
  const { root, at } = await setup(t);
  assert.equal((await at().runCheck(root, 'touch here', 10_000)).passed, true);
  assert.ok(fs.existsSync(path.join(root, 'here')));
  assert.deepEqual((({ passed, timedOut }) => [passed, timedOut])(await at().runCheck(root, 'sleep 30', 300)), [false, true]);
  await assert.rejects(at().runCheck(os.tmpdir(), 'true', 1000), /outside the workspace/);
});

test('a new worktree is set up in the workspace, and only from and into its folders', async (t) => {
  const { base, root, at } = await setup(t);
  const app = path.join(root, 'app'), dir = path.join(root, 'app-worktrees', 'a');
  const git = (...args) => spawnSync('git', ['-C', app, ...args]);
  fs.mkdirSync(app);
  git('init', '-q');
  fs.writeFileSync(path.join(app, '.gitignore'), '.env\n');
  git('add', '.');
  git('-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit', '-qm', 'x');
  git('worktree', 'add', '-q', '-b', 'homebot/a', dir);
  fs.writeFileSync(path.join(app, '.env'), 'A=1');
  assert.deepEqual(await at().setUp(app, dir, { copy: '.env\ngone' }), { ok: true, text: 'Not in the project’s folder, so not copied: gone.' });
  assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'A=1');
  await assert.rejects(at().setUp(base, dir, {}), { status: 404 });
  await assert.rejects(at().setUp(app, base, {}), { status: 404 });
});
