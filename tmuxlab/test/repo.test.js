import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoOf } from '../lib/git.js';

test('repoOf names the repo, branch and worktree of a folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-repo-'));
  const repo = path.join(dir, 'myapp'), wt = path.join(dir, 'myapp.worktrees', 'feat-x');
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' });
  fs.mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'main'); g(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x');
  g(repo, 'worktree', 'add', '-q', '-b', 'feat-x', wt);
  fs.mkdirSync(path.join(wt, 'src'));
  assert.deepEqual(await repoOf(repo), { branch: 'main', root: fs.realpathSync(repo), repo: 'myapp', wt: '' });
  const w = await repoOf(path.join(wt, 'src'));
  assert.equal(w.repo, 'myapp'); assert.equal(w.branch, 'feat-x'); assert.equal(w.wt, 'feat-x');
  assert.equal(await repoOf(dir), null);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test('config behind an include, a local push target and connection settings', async (t) => {
  const { safeGit, ownKeys, gitEnv } = await import('../lib/git-safe.js');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tmuxlab-inc-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, env, stdio: 'pipe' }).toString();
  const repo = path.join(dir, 'repo'), bare = path.join(dir, 'remote.git');
  g(dir, 'init', '-q', '-b', 'main', repo); g(dir, 'init', '-q', '--bare', bare);
  g(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x');
  fs.writeFileSync(path.join(repo, '.git', 'extra'), '[filter "later"]\n\tsmudge = cat\n');
  g(repo, 'config', 'includeIf.onbranch:other.path', 'extra');
  assert.ok((await ownKeys(repo, env)).has('filter.later.smudge'));
  const set = await gitEnv(repo, env);
  const at = Object.keys(set).find((k) => set[k] === 'filter.later.smudge').replace('KEY', 'VALUE');
  assert.equal(set[at], '');
  g(repo, 'remote', 'add', 'origin', '../remote.git');
  await safeGit(repo, ['push', 'origin', 'main'], env);
  g(bare, 'config', 'hook.x.command', 'true');
  await assert.rejects(safeGit(repo, ['push', 'origin', 'main'], env), /names a hook/);
  g(bare, 'config', '--unset', 'hook.x.command');
  assert.equal((await gitEnv(repo, env)).GIT_NO_LAZY_FETCH, undefined);
  g(repo, 'config', 'http.proxy', 'http://proxy.invalid:1');
  for (const cmd of ['push', 'pull', 'fetch']) await assert.rejects(safeGit(repo, [cmd], env), /connections are made/);
  assert.equal((await gitEnv(repo, env)).GIT_NO_LAZY_FETCH, '1');
  await safeGit(repo, ['status'], env);
});
