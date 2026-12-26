// What Homebot checks itself before a ticket's branch is pushed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTests, secretsIn } from '../branch-check.js';
import { checkBranch } from './via.js';

const TOKEN = `ghp_${'a1B2'.repeat(9)}`; // put together here, so this file holds no token itself
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'check-'));
function repository({ origin = false } = {}) {
  const cwd = dir();
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();
  const commit = (files, message = 'change') => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); if (text === null) fs.rmSync(path.join(cwd, f)); else fs.writeFileSync(path.join(cwd, f), text); } git('add', '-A', '-f'); git('commit', '-qm', message); };
  git('init', '-q', '-b', 'main'); commit({ 'old.txt': `${TOKEN}\n` }, 'start');
  if (origin) { const bare = dir(); execFileSync('git', ['init', '-q', '--bare', bare]); git('remote', 'add', 'origin', bare); git('push', '-q', '-u', 'origin', 'main'); }
  git('switch', '-qc', 'homebot/1-x');
  return { cwd, git, commit };
}

for (const origin of [true, false]) test(`secrets are found in every new commit, also one a later commit took out again (${origin ? 'with' : 'without'} a remote)`, async () => {
  const { cwd, commit } = repository({ origin });
  commit({ 'a.js': 'fine\n' });
  assert.deepEqual(await secretsIn(cwd), [], 'what main already holds is not this branch\'s');
  commit({ 'src/b.js': `const t = '${TOKEN}';\n` });
  commit({ 'src/b.js': 'const t = process.env.T;\n' });
  const found = await secretsIn(cwd);
  assert.deepEqual(found.map((f) => [f.what, f.file]), [['a GitHub token', 'src/b.js']]);
  assert.ok(!JSON.stringify(found).includes(TOKEN), 'the value is not repeated');
});

test('.env files, a merge\'s own changes and what is not committed yet count; examples and look-alikes do not', async () => {
  const { cwd, git, commit } = repository();
  commit({ '.env.example': 'KEY=\n', 'x.md': `AKIA${'IOSFODNN7'}EXAMPLE, task-${'a1'.repeat(20)}, sk-${'some-long-css-class-name-without-numbers'}\n` });
  assert.deepEqual(await secretsIn(cwd), []);
  git('switch', '-qc', 'side'); commit({ 'side.txt': 'side\n' }); git('switch', '-q', 'homebot/1-x'); commit({ 'mine.txt': 'mine\n' });
  git('merge', '-q', '--no-commit', '--no-ff', 'side'); commit({ 'side.txt': `sk-ant-${'x'.repeat(30)}\n` }, 'merge'); git('branch', '-qD', 'side');
  fs.writeFileSync(path.join(cwd, '.env'), 'A=1\n'); fs.writeFileSync(path.join(cwd, 'x.md'), `-----BEGIN ${'RSA'} PRIVATE KEY-----\n`);
  assert.deepEqual((await secretsIn(cwd)).map((f) => `${f.what}: ${f.file}`).sort(), ['a file of secrets: .env', 'a private key: x.md', 'an Anthropic API key: side.txt']);
});

test('the tests decide; a commit that passed is not tested again', async () => {
  const { cwd, commit } = repository();
  const count = path.join(dir(), 'count'), command = `echo x >> ${count}; test -f good || { echo "good is missing"; exit 3; }`;
  assert.equal((await checkBranch(cwd, command)).ok, true);
  assert.equal(fs.existsSync(count), false, 'nothing new on the branch, nothing to test');
  commit({ 'a.js': 'x\n' });
  const bad = await checkBranch(cwd, command);
  assert.equal(bad.ok, false); assert.match(bad.text, /failed[\s\S]*good is missing/);
  commit({ good: '\n' });
  const ok = await checkBranch(cwd, command);
  assert.equal(ok.ok, true); assert.match(ok.text, /passed/);
  await checkBranch(cwd, command, { tested: ok.tested });
  assert.equal(fs.readFileSync(count, 'utf8').length, 4, 'two runs');
  assert.match((await checkBranch(cwd, '')).text, /no test command/);
});

test('tests that hang are ended with all they started, can be stopped, and never see Homebot\'s keys', async () => {
  const cwd = dir(), started = Date.now();
  assert.deepEqual(await runTests('echo begun; sleep 60', cwd, { ms: 300 }), { passed: false, timedOut: true, output: 'begun' });
  const stop = new AbortController(); setTimeout(() => stop.abort(), 200);
  assert.equal((await runTests('sleep 60', cwd, { signal: stop.signal })).passed, false);
  assert.equal((await runTests('sleep 60 & echo left one behind', cwd)).passed, true);
  assert.ok(Date.now() - started < 10_000);
  process.env.AGENTS_KEY = 'do-not-tell';
  try { assert.equal((await runTests('echo "[$AGENTS_KEY][$CI]"', cwd)).output, '[][1]'); } finally { delete process.env.AGENTS_KEY; }
});

test('a folder git cannot read is an error, never a pass', async () => { await assert.rejects(checkBranch(dir(), '')); });

test('a file git takes for binary and a commit message are scanned too', async () => {
  const r = repository();
  r.commit({ 'blob.bin': `\0${TOKEN}\n` });
  r.commit({ 'a.js': 'x\n' }, `set up\n\n${TOKEN}`);
  assert.deepEqual((await secretsIn(r.cwd)).map((f) => f.file).sort(), ['blob.bin', 'the commit message']);
});

test('commits that another local branch also holds are still checked', async () => {
  const { cwd, git, commit } = repository({ origin: true });
  commit({ 'a.js': `${TOKEN}\n` }); git('branch', 'copy');
  assert.equal((await checkBranch(cwd)).ok, false);
});

test('a commit made while the check runs fails it', async () => {
  const { cwd, commit } = repository();
  commit({ 'a.js': 'x\n' });
  const r = await checkBranch(cwd, 'git -c user.name=t -c user.email=t@t commit -q --allow-empty -m late');
  assert.deepEqual([r.ok, r.broken, r.tested], [false, true, '']);
});
