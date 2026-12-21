import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { githubRepo, mergePullRequest, prDetail, pullBranch, pullRequest, pushBranch, repo, switchBranch } from '../git.js';

function made() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-'));
  const run = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' }).toString();
  const write = (name, text) => fs.writeFileSync(path.join(root, name), text);
  run('init', '-q', '-b', 'main'); write('a.txt', 'one\n'); run('add', '.'); run('commit', '-qm', 'First');
  run('branch', 'other'); write('a.txt', 'two\n'); run('commit', '-qam', 'Second');
  return { root, run, write };
}

test('the branch, its commits, the other branches and what is uncommitted', async () => {
  const { root, run, write } = made();
  write('new.txt', 'x'); write('a.txt', 'three\n');
  run('remote', 'add', 'origin', 'https://someone:secret-token@github.com/o/r.git');
  const found = await repo(root);
  assert.deepEqual([found.repo, found.branch, found.dirty, found.upstream], [true, 'main', 2, false]);
  assert.deepEqual(found.branches, ['main', 'other']);
  assert.deepEqual(found.commits.map((c) => c.subject), ['Second', 'First']);
  assert.equal(found.web, 'https://github.com/o/r');
  assert.doesNotMatch(JSON.stringify(found), /secret-token/);
  assert.deepEqual(await repo(os.tmpdir()), { repo: false });
});

test('only GitHub addresses become links', () => {
  assert.equal(githubRepo('git@github.com:o/r.git'), 'https://github.com/o/r');
  assert.equal(githubRepo('ssh://git@github.com/o/r'), 'https://github.com/o/r');
  assert.equal(githubRepo('https://gitlab.com/o/r.git'), '');
  assert.equal(githubRepo('https://github.com.evil.example/o/r'), '');
});

test('switching keeps uncommitted work, and refuses rather than lose it', async () => {
  const { root, write } = made();
  write('a.txt', 'mine\n');
  await assert.rejects(switchBranch(root, 'other'), /overwritten|local changes/i);
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'mine\n');
  write('a.txt', 'two\n'); write('new.txt', 'kept');
  await switchBranch(root, 'other');
  assert.equal((await repo(root)).branch, 'other');
  assert.equal(fs.readFileSync(path.join(root, 'new.txt'), 'utf8'), 'kept');
  await assert.rejects(switchBranch(root, '--orphan'), /No such branch/);
  await assert.rejects(switchBranch(root, 'nowhere'), /No such branch/);
});

test('the pull request of a branch, or none', async () => {
  const found = { number: 12, title: 'T', state: 'OPEN', url: 'https://github.com/o/r/pull/12' };
  const asked = [];
  assert.deepEqual(await pullRequest('/tmp', '', async (_cwd, args) => { asked.push(args); return JSON.stringify(found); }), found);
  assert.equal(await pullRequest('/tmp', '', async () => { throw new Error('no pull requests found'); }), null);
  await pullRequest('/tmp', found.url, async (_cwd, args) => { asked.push(args); return '{}'; });
  assert.deepEqual(asked.map((a) => a.slice(0, 3)), [['pr', 'view', '--json'], ['pr', 'view', found.url]]);
  assert.equal(await pullRequest('/tmp', '--repo=x', async () => '{}'), null); // never an option in disguise
});

// a stand-in gh: answers views from what it is given, and keeps every call
function fakeGh({ pr = {}, repo = { squashMergeAllowed: true, rebaseMergeAllowed: false, mergeCommitAllowed: false, deleteBranchOnMerge: false }, refuse = '' } = {}) {
  const calls = [];
  const view = { number: 7, title: 'Add banner', url: 'https://github.com/o/r/pull/7', state: 'OPEN', isDraft: false, baseRefName: 'main', headRefName: 'homebot/banner', headRefOid: 'a'.repeat(40),
    isCrossRepository: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: '',
    statusCheckRollup: [{ conclusion: 'SUCCESS' }, { conclusion: 'FAILURE' }, { state: 'PENDING' }, { conclusion: '', status: 'IN_PROGRESS' }], ...pr };
  const run = async (_cwd, args) => {
    calls.push(args);
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(view);
    if (args[0] === 'repo') return JSON.stringify(repo);
    if (args[0] === 'pr' && args[1] === 'merge' && refuse) throw new Error(refuse);
    return '';
  };
  return { run, calls };
}

test('a pull request as the merge dialog shows it', async () => {
  const { run, calls } = fakeGh({ pr: { mergeStateStatus: 'BEHIND' } });
  const d = await prDetail('/tmp', '', run);
  assert.deepEqual([d.number, d.base, d.head, d.repo, d.state, d.mergeable], [7, 'main', 'homebot/banner', 'o/r', 'OPEN', 'MERGEABLE']);
  assert.deepEqual(d.checks, { passed: 1, failed: 1, pending: 2 });
  assert.deepEqual(d.methods, ['squash']);
  assert.match(d.why, /behind/);
  assert.deepEqual(calls[1].slice(0, 3), ['repo', 'view', 'o/r']);
  await assert.rejects(prDetail('/tmp', '', async () => { throw new Error('no pull requests found for branch "x"'); }), (e) => e.status === 404 && /no pull requests/.test(e.message));
});

test('merging uses the chosen method, refuses one the repository does not allow, and passes GitHub\'s refusal on', async () => {
  let gh = fakeGh();
  const done = await mergePullRequest('/tmp', { method: 'squash', deleteBranch: true, sha: 'a'.repeat(40) }, gh.run);
  assert.deepEqual([done.state, done.deleted], ['MERGED', true]);
  assert.deepEqual(gh.calls.find((a) => a[1] === 'merge'), ['pr', 'merge', 'https://github.com/o/r/pull/7', '--squash', '--match-head-commit', 'a'.repeat(40)]);
  assert.deepEqual(gh.calls.at(-1), ['api', '-X', 'DELETE', 'repos/o/r/git/refs/heads/homebot/banner']);
  assert.ok(!gh.calls.flat().includes('--delete-branch')); // that one would switch this folder's branch too

  gh = fakeGh();
  await mergePullRequest('/tmp', { method: 'squash' }, gh.run);
  assert.ok(!gh.calls.some((a) => a[0] === 'api'));
  await assert.rejects(mergePullRequest('/tmp', { method: 'rebase' }, gh.run), (e) => e.status === 400 && /does not allow rebase/.test(e.message));
  await assert.rejects(mergePullRequest('/tmp', { method: 'squash; rm -rf /' }, gh.run), (e) => e.status === 400);
  assert.equal(gh.calls.filter((a) => a[1] === 'merge').length, 1);

  gh = fakeGh({ refuse: 'GraphQL: Pull request is not mergeable: required status checks have not succeeded (mergePullRequest)' });
  await assert.rejects(mergePullRequest('/tmp', {}, gh.run), (e) => e.status === 409 && /required status checks/.test(e.message));
  await assert.rejects(mergePullRequest('/tmp', {}, fakeGh({ pr: { state: 'MERGED' } }).run), (e) => e.status === 409 && /merged/.test(e.message));
  // a branch from someone else's fork is theirs to delete
  gh = fakeGh({ pr: { isCrossRepository: true } });
  assert.equal((await mergePullRequest('/tmp', { deleteBranch: true }, gh.run)).deleted, false);
  assert.ok(!gh.calls.some((a) => a[0] === 'api'));
});

test('push sends this branch and never forces; pull only fast-forwards', async () => {
  const a = made();
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'bare-'));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  a.run('remote', 'add', 'origin', bare);
  // no upstream yet: pushing makes one
  await pushBranch(a.root);
  let found = await repo(a.root);
  assert.deepEqual([found.upstream, found.ahead], [true, 0]);
  // a second clone moves the remote on; this one is behind, and pulling catches up
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-'));
  execFileSync('git', ['clone', '-q', bare, b]);
  fs.writeFileSync(path.join(b, 'b.txt'), 'x');
  execFileSync('git', ['-C', b, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.']);
  execFileSync('git', ['-C', b, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'Third']);
  execFileSync('git', ['-C', b, 'push', '-q']);
  a.run('fetch', '-q');
  assert.equal((await repo(a.root)).behind, 1);
  await pullBranch(a.root);
  assert.equal((await repo(a.root)).behind, 0);
  assert.equal(fs.existsSync(path.join(a.root, 'b.txt')), true);
  // diverged: pull refuses, and push is refused by the remote instead of forced
  a.write('c.txt', 'y'); a.run('add', '.'); a.run('commit', '-qm', 'Mine');
  fs.writeFileSync(path.join(b, 'd.txt'), 'z');
  execFileSync('git', ['-C', b, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.']);
  execFileSync('git', ['-C', b, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'Theirs']);
  execFileSync('git', ['-C', b, 'push', '-q']);
  a.run('fetch', '-q');
  await assert.rejects(pullBranch(a.root), (e) => e.status === 409);
  await assert.rejects(pushBranch(a.root), (e) => e.status === 409);
});

test('push needs a branch and somewhere to send it', async () => {
  const a = made();
  await assert.rejects(pushBranch(a.root), (e) => e.status === 400 && /remote/i.test(e.message));
  a.run('checkout', '-q', '--detach');
  await assert.rejects(pushBranch(a.root), (e) => e.status === 400);
});
