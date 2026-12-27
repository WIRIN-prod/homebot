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

test('a submodule\'s own programs are not run, by staging or by diffing', async (t) => {
  const { safeGit } = await import('../lib/git-safe.js');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tmuxlab-sub-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'protocol.file.allow=always', ...a], { cwd, env, stdio: 'pipe' }).toString();
  const top = path.join(dir, 'top'), ran = path.join(dir, 'ran');
  const make = (name) => { const at = path.join(dir, name); g(dir, 'init', '-q', '-b', 'main', at); fs.writeFileSync(path.join(at, 'f'), 'a\n'); g(at, 'add', 'f'); g(at, 'commit', '-qm', name); return at; };
  const inner = make('inner'), middle = make('middle');
  g(middle, 'submodule', '--quiet', 'add', inner, 'in'); g(middle, 'commit', '-qm', 'in');
  make('top'); g(top, 'submodule', '--quiet', 'add', middle, 'mid'); g(top, 'submodule', '--quiet', 'update', '--init', '--recursive');
  g(top, 'commit', '-qm', 'mid');
  g(top, 'clone', '-q', inner, 'loose dir'); g(top, 'add', 'loose dir'); g(top, 'commit', '-qm', 'no .gitmodules entry');
  g(top, 'config', 'diff.submodule', 'diff'); g(top, 'config', 'submodule.mid.ignore', 'none');
  const subs = ['mid', 'mid/in', 'loose dir'].map((s) => path.join(top, s));
  for (const sub of subs) {
    for (const key of ['filter.x.clean', 'core.fsmonitor', 'diff.external']) g(sub, 'config', key, `echo '${key} ${path.basename(sub)}' >> ${ran}; cat`);
    const gitDir = path.resolve(sub, g(sub, 'rev-parse', '--git-dir').trim());
    fs.mkdirSync(path.join(gitDir, 'info'), { recursive: true }); fs.writeFileSync(path.join(gitDir, 'info', 'attributes'), '* filter=x\n');
  }
  const touch = () => { const at = new Date(Date.now() - Math.random() * 1e8); for (const sub of subs) fs.utimesSync(path.join(sub, 'f'), at, at); };
  const safe = async (cwd, ...args) => { touch(); const s = await safeGit(cwd, args, env); return execFileSync('git', ['-C', cwd, ...s.args], { env: s.env, stdio: 'pipe' }).toString(); };
  for (const cwd of [top, path.join(top, 'mid')]) {
    await safe(cwd, 'add', '-A'); await safe(cwd, 'status', '--porcelain'); await safe(cwd, 'diff', 'HEAD'); await safe(cwd, 'diff', '--cached');
  }
  assert.equal(fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8') : '', '');
});
