// What Review shows is what Commit all, Push and Merge then do.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commitAll, diffOf, mergePullRequest, pushBranch } from '../git.js';
import { parseDiff } from '../../lib/diff.js';

Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' });
const sh = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { stdio: 'pipe' }).toString();
function repoWith() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rx-')); sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(`${dir}/a.txt`, 'one\n'); sh(dir, 'add', '.'); sh(dir, 'commit', '-qm', 'first');
  return dir;
}

test('every new file is in the review, and looking stages nothing', async () => {
  const dir = repoWith();
  for (let i = 0; i < 45; i++) fs.writeFileSync(`${dir}/n${i}.txt`, `${i}\n`);
  const { diff, files, cut } = await diffOf(dir);
  assert.equal(files.length, 45); assert.equal(parseDiff(diff).length, 45); assert.equal(cut, false);
  assert.equal(sh(dir, 'diff', '--cached', '--name-only'), '');
});

test('a diff too long to show still names every changed file', async () => {
  const dir = repoWith();
  fs.writeFileSync(`${dir}/b-big.txt`, 'x'.repeat(500_000)); fs.writeFileSync(`${dir}/z-last.txt`, 'z\n');
  const { files, cut } = await diffOf(dir);
  assert.equal(cut, true); assert.deepEqual(files, ['b-big.txt', 'z-last.txt']);
});

test('names git quotes are shown under their own name', async () => {
  const dir = repoWith();
  const names = ['a b/c.txt', 'quo"te.txt', 'back\\slash', 'tab\there', 'line\nbreak', 'ünï.txt'];
  fs.mkdirSync(`${dir}/a b`);
  for (const n of names) fs.writeFileSync(path.join(dir, n), 'x\n');
  const { diff, files } = await diffOf(dir);
  assert.deepEqual(parseDiff(diff).map((f) => f.name).sort(), [...names].sort());
  assert.deepEqual([...files].sort(), [...names].sort());
});

test('a commit is refused when the folder changed after the review', async () => {
  const dir = repoWith();
  fs.writeFileSync(`${dir}/a.txt`, 'two\n');
  const { state } = await diffOf(dir);
  fs.writeFileSync(`${dir}/late.txt`, 'late\n');
  await assert.rejects(commitAll(dir, 'x', state), (e) => e.status === 409);
  await assert.rejects(commitAll(dir, 'x', ''), (e) => e.status === 409);
  assert.equal(sh(dir, 'log', '--oneline').trim().split('\n').length, 1);
  await commitAll(dir, 'x', (await diffOf(dir)).state);
  assert.equal(sh(dir, 'status', '--porcelain'), '');
});

test('the first commit of a new repository can be reviewed and made', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rx-')); sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(`${dir}/a.txt`, 'one\n');
  const { files, state } = await diffOf(dir);
  assert.deepEqual(files, ['a.txt']);
  await commitAll(dir, 'first', state);
});

test('a push goes only to the branch that was confirmed', async () => {
  const dir = repoWith(), there = fs.mkdtempSync(path.join(os.tmpdir(), 'rx-there-'));
  sh(there, 'init', '-q', '--bare'); sh(dir, 'remote', 'add', 'origin', there);
  sh(dir, 'switch', '-qc', 'work');
  await assert.rejects(pushBranch(dir, 'main'), (e) => e.status === 409);
  await assert.rejects(pushBranch(dir, ''), (e) => e.status === 409);
  assert.equal(sh(there, 'for-each-ref'), '');
  await pushBranch(dir, 'work');
  assert.match(sh(there, 'for-each-ref'), /refs\/heads\/work/);
});

test('a merge is refused when the pull request no longer goes where the dialog said', async () => {
  const calls = [];
  const run = async (_cwd, args) => {
    calls.push(args);
    if (args[1] === 'view' && args[0] === 'repo') return JSON.stringify({ squashMergeAllowed: true });
    return JSON.stringify({ number: 1, title: 't', url: 'https://github.com/o/r/pull/1', state: 'OPEN', baseRefName: 'main', headRefName: 'w', headRefOid: 'a'.repeat(40) });
  };
  await assert.rejects(mergePullRequest('/tmp', { base: 'dev' }, run), (e) => e.status === 409 && /main/.test(e.message));
  assert.ok(!calls.some((a) => a[1] === 'merge'));
  await mergePullRequest('/tmp', { base: 'main' }, run);
  assert.ok(calls.some((a) => a[1] === 'merge'));
});
