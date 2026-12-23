import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changes } from '../folder.js';
import { addWorktree, closeWorktree, diffOf, githubRepo, joinWorktree, mergePullRequest, openPulls, prDetail, pullBranch, pullRequest, pushBranch, repo, switchBranch } from '../git.js';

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

// ---- a sub-ticket's worktree, joined back into its parent's

// a project with a parent ticket's worktree, as the board makes it
async function family() {
  const project = made();
  project.run('config', 'user.name', 't'); project.run('config', 'user.email', 't@t');
  project.write('shared.txt', '1\n2\n3\n4\n5\n6\n7\n8\n9\n'); project.run('add', '.'); project.run('commit', '-qm', 'Shared');
  const parent = await addWorktree(project.root, 'epic');
  const at = (dir) => ({
    dir,
    run: (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe', env: { ...process.env, GIT_EDITOR: 'true' } }).toString(),
    write: (name, text) => fs.writeFileSync(path.join(dir, name), text),
    read: (name) => fs.readFileSync(path.join(dir, name), 'utf8'),
  });
  return { project, parent: at(parent), sub: async (name) => at(await addWorktree(parent, name, { sub: true })) };
}
const commit = (w, name, text) => { w.write(name, text); w.run('add', '-A'); w.run('commit', '-qm', `Edit ${name}`); };
const linear = (w) => assert.equal(w.run('rev-list', '--merges', 'HEAD'), '');

test('a sub-ticket starts from the parent branch, next to it, and opening it again returns it', async () => {
  const { project, parent, sub } = await family();
  commit(parent, 'parent.txt', 'from the parent\n');
  const one = await sub('65');
  assert.equal(path.dirname(one.dir), path.dirname(parent.dir));
  assert.equal(one.read('parent.txt'), 'from the parent\n');
  assert.equal(fs.existsSync(path.join(project.root, 'parent.txt')), false);
  assert.match(one.run('branch', '--show-current'), /^homebot\/epic-\w+--65\n$/);
  one.write('wip.txt', 'still here');
  assert.equal((await sub('65')).dir, one.dir);
  assert.equal(one.read('wip.txt'), 'still here');
  // the folder was lost but the branch was not: its commits come back
  one.run('add', '-A'); one.run('commit', '-qm', 'Wip');
  fs.rmSync(one.dir, { recursive: true });
  assert.equal((await sub('65')).read('wip.txt'), 'still here');
});

test('two branches with different files both arrive, uncommitted and new files too, with no merge commit', async () => {
  const { parent, sub } = await family();
  const one = await sub('1'), two = await sub('2');
  commit(one, 'one.txt', 'one\n');
  two.write('a.txt', 'changed, not committed\n'); two.write('new.txt', 'new\n');
  assert.deepEqual(await joinWorktree(parent.dir, one.dir, 'One'), { state: 'joined' });
  assert.deepEqual(await joinWorktree(parent.dir, two.dir, 'Two'), { state: 'joined' });
  assert.deepEqual([parent.read('one.txt'), parent.read('a.txt'), parent.read('new.txt')], ['one\n', 'changed, not committed\n', 'new\n']);
  linear(parent);
});

test('the same file changed in different places merges by itself', async () => {
  const { parent, sub } = await family();
  const one = await sub('1'), two = await sub('2');
  commit(one, 'shared.txt', 'ONE\n2\n3\n4\n5\n6\n7\n8\n9\n');
  commit(two, 'shared.txt', '1\n2\n3\n4\n5\n6\n7\n8\nTWO\n');
  await joinWorktree(parent.dir, one.dir, 'One');
  assert.deepEqual(await joinWorktree(parent.dir, two.dir, 'Two'), { state: 'joined' });
  assert.equal(parent.read('shared.txt'), 'ONE\n2\n3\n4\n5\n6\n7\n8\nTWO\n');
  linear(parent);
});

test('nothing to join', async () => {
  const { parent, sub } = await family();
  const one = await sub('1');
  assert.deepEqual(await joinWorktree(parent.dir, one.dir, 'One'), { state: 'nothing' });
  commit(parent, 'p.txt', 'p\n');
  assert.deepEqual(await joinWorktree(parent.dir, one.dir, 'One'), { state: 'nothing' });
});

test('a conflict leaves the parent alone, is refused until resolved, then joins', async () => {
  const { parent, sub } = await family();
  const one = await sub('1'), two = await sub('2');
  commit(one, 'a.txt', 'first\n');
  commit(two, 'a.txt', 'second\n'); commit(two, 'shared.txt', 'two\n'); // a second commit that will also clash
  await joinWorktree(parent.dir, one.dir, 'One');
  commit(parent, 'shared.txt', 'parent\n');
  const before = parent.run('rev-parse', 'HEAD');
  const conflict = { state: 'conflict', files: ['a.txt'] };
  assert.deepEqual(await joinWorktree(parent.dir, two.dir, 'Two'), conflict);
  assert.equal(parent.run('rev-parse', 'HEAD'), before);
  assert.deepEqual(await joinWorktree(parent.dir, two.dir, 'Two'), conflict); // still open
  assert.equal((await closeWorktree(parent.dir, two.dir)).closed, false);
  two.write('a.txt', 'both\n'); two.run('add', 'a.txt');
  assert.throws(() => two.run('rebase', '--continue')); // stops again, at the second commit
  // committed with the markers still in it
  two.run('add', 'shared.txt'); two.run('rebase', '--continue');
  assert.deepEqual(await joinWorktree(parent.dir, two.dir, 'Two'), { state: 'conflict', files: ['shared.txt'] });
  assert.equal(parent.run('rev-parse', 'HEAD'), before);
  two.write('shared.txt', 'both\n'); // fixed, left uncommitted
  assert.deepEqual(await joinWorktree(parent.dir, two.dir, 'Two'), { state: 'joined' });
  assert.deepEqual([parent.read('a.txt'), parent.read('shared.txt')], ['both\n', 'both\n']);
  linear(parent);
});

test('two joins at once both arrive', async () => {
  const { parent, sub } = await family();
  const one = await sub('1'), two = await sub('2');
  one.write('one.txt', '1'); two.write('two.txt', '2');
  assert.deepEqual(await Promise.all([joinWorktree(parent.dir, one.dir, 'One'), joinWorktree(parent.dir, two.dir, 'Two')]), [{ state: 'joined' }, { state: 'joined' }]);
  assert.deepEqual([parent.read('one.txt'), parent.read('two.txt')], ['1', '2']);
  linear(parent);
});

test('changes in the way in the parent worktree are never overwritten', async () => {
  const { parent, sub } = await family();
  const one = await sub('1');
  commit(one, 'a.txt', 'theirs\n');
  parent.write('a.txt', 'unsaved\n');
  await assert.rejects(joinWorktree(parent.dir, one.dir, 'One'), (e) => e.status === 409 && /a\.txt/.test(e.message));
  assert.equal(parent.read('a.txt'), 'unsaved\n');
  parent.run('checkout', 'a.txt');
  assert.deepEqual(await joinWorktree(parent.dir, one.dir, 'One'), { state: 'joined' });
});

test('close removes only what the parent already has', async () => {
  const { parent, sub } = await family();
  const one = await sub('1');
  const branch = one.run('branch', '--show-current').trim();
  one.run('config', 'status.showUntrackedFiles', 'no'); // must not hide new work
  one.write('new.txt', 'x');
  let got = await closeWorktree(parent.dir, one.dir);
  assert.deepEqual([got.closed, /uncommitted/.test(got.why), one.read('new.txt')], [false, true, 'x']);
  one.run('add', '-A'); one.run('commit', '-qm', 'New');
  got = await closeWorktree(parent.dir, one.dir);
  assert.deepEqual([got.closed, /not.*joined/.test(got.why)], [false, true]);
  await joinWorktree(parent.dir, one.dir, 'One');
  assert.deepEqual(await closeWorktree(parent.dir, one.dir), { closed: true });
  assert.equal(fs.existsSync(one.dir), false);
  assert.equal(parent.run('branch', '--list', branch), '');
  // never the parent itself, or a folder that is not one of its sub-tickets
  assert.equal((await closeWorktree(parent.dir, parent.dir)).closed, false);
  await assert.rejects(joinWorktree(parent.dir, parent.dir, 'x'), (e) => e.status === 400);
});

test('how far the branch is from the main branch: origin\'s when it is there, else the local one', async () => {
  const { root, run, write } = made();
  run('switch', '-qc', 'work', 'other'); write('b.txt', 'b'); run('add', '.'); run('commit', '-qm', 'Work');
  assert.deepEqual((await repo(root)).vsMain, { ref: 'main', ahead: 1, behind: 1 });
  run('update-ref', 'refs/remotes/origin/main', 'other');
  assert.deepEqual((await repo(root)).vsMain, { ref: 'origin/main', ahead: 1, behind: 0 });
  run('checkout', '-q', '--detach');
  assert.equal((await repo(root)).vsMain.ahead, 1);
});

test('no main branch, or no commits yet, gives no comparison rather than zeros', async () => {
  const { root, run } = made();
  run('switch', '-q', 'other'); run('branch', '-qM', 'main', 'trunk');
  assert.equal((await repo(root)).vsMain, null);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'git-'));
  execFileSync('git', ['init', '-q', '-b', 'main', empty]);
  const found = await repo(empty);
  assert.deepEqual([found.repo, found.vsMain], [true, null]);
});

test('the open pull requests, or null when they cannot be read', async () => {
  const found = [{ number: 3, title: 'T', url: 'https://github.com/o/r/pull/3', headRefName: 'x', isDraft: true }];
  let asked;
  assert.deepEqual(await openPulls('/tmp', async (_cwd, args) => { asked = args.join(' '); return JSON.stringify(found); }), found);
  assert.equal(asked, 'pr list --state open --limit 20 --json number,title,url,headRefName,isDraft');
  assert.equal(await openPulls('/tmp', async () => { throw new Error('gh: not signed in'); }), null);
});

test('nothing a repository’s own config names is run: reading, diffing, pushing, pulling', async () => {
  const { root, run, write } = made();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'mark-'));
  const program = path.join(out, 'program'), marks = path.join(out, 'ran');
  fs.writeFileSync(program, `#!/bin/sh\necho "$0 $*" >> ${marks}\ncat 2>/dev/null\n`, { mode: 0o755 });
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'bare-'));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  fs.writeFileSync(path.join(bare, 'hooks', 'post-receive'), `#!/bin/sh\n${program} hook\n`, { mode: 0o755 });
  write('.gitattributes', '*.txt filter=f diff=d merge=m\n');
  run('add', '.gitattributes'); run('commit', '-qm', 'Attributes'); run('remote', 'add', 'origin', bare);
  for (const key of ['diff.external', 'diff.d.command', 'diff.d.textconv', 'filter.f.clean', 'filter.f.smudge', 'filter.f.process', 'merge.m.driver',
    'core.fsmonitor', 'core.sshCommand', 'core.askPass', 'credential.helper', 'credential.https://example.invalid.helper', 'gpg.program',
    'remote.origin.receivepack', 'remote.origin.uploadpack']) run('config', key, key.includes('credential') ? `!${program}` : program);
  run('config', 'log.showSignature', 'true');
  const hook = path.join(root, '.git', 'hooks', 'pre-push');
  fs.writeFileSync(hook, `#!/bin/sh\n${program} hook\n`, { mode: 0o755 });

  write('a.txt', 'changed\n'); write('new.txt', 'new\n');
  await repo(root);
  await changes(root);
  for (const source of ['uncommitted', 'branch']) await diffOf(root, source);
  await diffOf(root, 'commit', run('rev-parse', 'HEAD').trim());
  await pushBranch(root);
  await pullBranch(root);
  assert.equal(fs.existsSync(marks) && fs.readFileSync(marks, 'utf8'), false);
  assert.match((await diffOf(root)).diff, /\+changed/);

  // over ssh and https too
  for (const url of ['ssh://git@example.invalid/o/r.git', 'https://example.invalid/o/r.git']) {
    run('remote', 'set-url', 'origin', url);
    await assert.rejects(pushBranch(root));
    await assert.rejects(pullBranch(root));
    assert.equal(fs.existsSync(marks) && fs.readFileSync(marks, 'utf8'), false);
  }
});

test('a branch whose name starts with a plus is still never forced', async () => {
  const { root, run, write } = made();
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'bare-'));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  run('remote', 'add', 'origin', bare);
  run('switch', '-qc', '+topic'); run('push', '-q', 'origin', 'refs/heads/+topic:refs/heads/+topic');
  run('reset', '-q', '--hard', 'HEAD~1'); write('b.txt', 'x'); run('add', '.'); run('commit', '-qm', 'Other');
  await assert.rejects(pushBranch(root), (e) => e.status === 409);
});
