import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runDir, start, status, stop } from '../pipeline-run.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-run-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ms = 10_000) => { const end = Date.now() + ms; for (;;) { const v = what(); if (v) return v; assert.ok(Date.now() < end, 'waited too long'); await sleep(50); } };
const folder = () => { const dir = path.join(root, `p${++n}`); fs.mkdirSync(dir); return dir; };
const logOf = (dir) => fs.readFileSync(path.join(dir, 'step.log'), 'utf8');
const done = (dir) => until(() => { const s = status(dir, 'step'); return s && !s.running && s; });
const run = async (command, { cwd = folder(), ...more } = {}) => {
  const dir = path.join(root, `r${++n}`);
  start(dir, 'step', { command, cwd, detached: true, ...more });
  return { dir, ...await done(dir), log: logOf(dir) };
};
const alive = (pid) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8') !== ''; } catch { return false; } };

test('a run has its own folder beside the other state', () => {
  assert.match(runDir('abc-1'), /pipelines[/\\]abc-1$/);
  assert.throws(() => runDir('../x'));
});

test('success: what the command printed, files only the owner can read, CI set, Homebot keys left out', async () => {
  process.env.ASK_KEY = 'own-key-' + 'value-123';
  const r = await run('echo out; echo err >&2; echo "ci=$CI ask=${ASK_KEY:-none}"; echo own-key-value-123');
  delete process.env.ASK_KEY;
  assert.equal(r.passed, true);
  assert.equal(r.code, 0);
  assert.match(r.log, /out\n/);
  assert.match(r.log, /err\n/);
  assert.match(r.log, /ci=1 ask=none\n\[hidden\]\n/);
  assert.equal(fs.statSync(r.dir).mode & 0o777, 0o700);
  for (const f of fs.readdirSync(r.dir)) assert.equal(fs.statSync(path.join(r.dir, f)).mode & 0o777, 0o600, f);
});

test('failure gives the exit code', async () => {
  const r = await run('echo no; exit 3');
  assert.deepEqual([r.passed, r.code, r.timedOut, r.stopped], [false, 3, false, false]);
});

test('a command that takes too long is ended', async () => {
  const r = await run('echo start; sleep 30', { ms: 1000 });
  assert.deepEqual([r.passed, r.timedOut], [false, true]);
  assert.match(r.log, /start/);
});

test('stop ends the command and everything it started, also what left its process group', async () => {
  const dir = path.join(root, `r${++n}`), cwd = folder();
  start(dir, 'step', { command: 'sleep 30 & echo $! > a; setsid sleep 30 & echo $! > b; wait', cwd, detached: true });
  const pids = await until(() => { try { const p = ['a', 'b'].map((f) => Number(fs.readFileSync(path.join(cwd, f), 'utf8'))); return p.every(Boolean) && p; } catch { return null; } });
  await stop(dir, 'step');
  const s = status(dir, 'step');
  assert.deepEqual([s.running, s.passed, s.stopped], [false, false, true]);
  await until(() => !pids.some(alive));
});

test('stop straight after start', async () => {
  const dir = path.join(root, `r${++n}`);
  start(dir, 'step', { command: 'sleep 30', cwd: folder(), detached: true });
  await stop(dir, 'step');
  assert.equal(status(dir, 'step').stopped, true);
});

test('a very long log keeps its start and its end', async () => {
  const r = await run('echo FIRST; yes "0123456789012345678901234567890123456789" | head -n 120000; echo LAST');
  assert.ok(Buffer.byteLength(r.log) <= 2 * 1024 * 1024);
  assert.match(r.log, /^FIRST\n/);
  assert.match(r.log, /LAST\n$/);
  assert.match(r.log, /left out/);
});

test('a line too long to check is left out, not written in pieces', async () => {
  const r = await run('head -c 500000 /dev/zero | tr "\\0" x; echo; echo after');
  assert.match(r.log, /too long/);
  assert.match(r.log, /after\n/);
  assert.ok(r.log.length < 1000);
});

test('a secret split over two writes is hidden', async () => {
  const token = 'gh' + 'p_' + 'a1'.repeat(20);
  const r = await run(`printf 'token ${token.slice(0, 10)}'; sleep 0.3; printf '${token.slice(10)} end\\n'`);
  assert.equal(r.log, 'token [hidden] end\n');
});

test('values from the project\'s .env files are hidden, short ones and examples are not', async () => {
  const project = folder();
  fs.mkdirSync(path.join(project, 'web'));
  fs.writeFileSync(path.join(project, '.env'), 'export PASSWORD="correct horse battery"\nSHORT=abc\n# C=commented-out-value\n');
  fs.writeFileSync(path.join(project, 'web', '.env.local'), 'TOKEN=nested-token-value # note\nLINES="first-line-of-it\nsecond-line-of-it"\n');
  fs.writeFileSync(path.join(project, '.env.example'), 'NAME=an-example-value\n');
  const r = await run('echo "correct horse battery|abc|nested-token-value|an-example-value"; echo second-line-of-it', { envDirs: [project] });
  assert.equal(r.log, '[hidden]|abc|[hidden]|an-example-value\n[hidden]\n');
});

test('a private key is hidden whole', async () => {
  const head = '-----BEGIN ' + 'RSA PRIVATE KEY-----', tail = '-----END ' + 'RSA PRIVATE KEY-----';
  const r = await run(`echo before; printf '%s\\n' '${head}' MIIEowIBAAKCAQEA0 q83vEiNFZ4mrze8 '${tail}'; echo '{"k":"${head}\\nMIIEabc\\n${tail}"}'; echo after`);
  assert.equal(r.log, 'before\n[hidden]\n{"k":"[hidden]"}\nafter\n');
});

test('the service goes away while a command runs, and finds it again', async () => {
  const dir = path.join(root, `r${++n}`), cwd = folder();
  const module = new URL('../pipeline-run.js', import.meta.url).href;
  const service = spawn(process.execPath, ['--input-type=module', '-e', `const { start } = await import(${JSON.stringify(module)});
    start(${JSON.stringify(dir)}, 'step', { command: 'sleep 1.5; echo finished', cwd: ${JSON.stringify(cwd)}, detached: true });
    console.log('up'); setInterval(() => {}, 1000);`], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => service.stdout.once('data', r));
  await until(() => fs.existsSync(path.join(dir, 'step.pid')));
  process.kill(-service.pid, 'SIGKILL'); // all of its group, as a restart would
  await new Promise((r) => service.on('exit', r));
  assert.equal(status(dir, 'step').running, true);
  assert.equal((await done(dir)).passed, true);
  assert.equal(logOf(dir), 'finished\n');
});

test('a command whose process is gone without a result failed, and nothing of it is left', async () => {
  const dir = path.join(root, `r${++n}`), cwd = folder();
  start(dir, 'step', { command: 'echo $$ > a; exec sleep 30', cwd, detached: true });
  const child = await until(() => { try { return Number(fs.readFileSync(path.join(cwd, 'a'), 'utf8')); } catch { return 0; } });
  process.kill(Number(fs.readFileSync(path.join(dir, 'step.pid'), 'utf8')), 'SIGKILL');
  const s = await done(dir);
  assert.deepEqual([s.passed, s.lost], [false, true]);
  await until(() => !alive(child));
});

test('a command that cannot start fails and says why', async () => {
  const r = await run('true', { cwd: path.join(root, 'nowhere') });
  assert.equal(r.passed, false);
  assert.match(r.log, /ENOENT/);
});
