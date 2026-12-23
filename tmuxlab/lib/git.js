import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { httpErr, resolveCwd } from './util.js';
import { gitEnv, safeGit } from './git-safe.js';

const run = promisify(execFile);
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', NO_COLOR: '1' };
// A repository's own config (which an unpacked archive or an agent can write) must not make tmuxlab run a program.
// git-safe.js switches such settings off for every command; on top of that, a repository that names one is refused for writing.
const PROGRAM = /^(filter\..*\.(clean|smudge|process)|core\.(sshcommand|askpass|gitproxy|alternaterefscommand)|credential\.(.*\.)?helper|gpg\.(.*\.)?(program|defaultkeycommand)|remote\..*\.(receivepack|uploadpack|vcs)|protocol\.(.*\.)?allow)$/;

async function ownPrograms(cwd) {
  const out = (await run('git', ['config', '--list', '--name-only', '--show-scope', '-z'], { cwd, env: ENV }).catch(() => ({ stdout: '' }))).stdout.split('\0');
  return out.filter((k, i) => i % 2 && /^(local|worktree)$/.test(out[i - 1]) && PROGRAM.test(k));
}

// reading goes on without a filter the repository requires; writing there is refused, so nothing is stored unfiltered
async function readEnv(cwd) {
  const env = { ...ENV }, from = +ENV.GIT_CONFIG_COUNT || 0;
  const filters = [...new Set((await ownPrograms(cwd)).map((k) => k.match(/^(filter\..*)\.[a-z]+$/)?.[1]).filter(Boolean))];
  filters.forEach((f, i) => { env[`GIT_CONFIG_KEY_${from + i}`] = `${f}.required`; env[`GIT_CONFIG_VALUE_${from + i}`] = 'false'; });
  env.GIT_CONFIG_COUNT = String(from + filters.length);
  return env;
}
const exec = async (cwd, args) => {
  const safe = await safeGit(cwd, args, await readEnv(cwd));
  return run('git', safe.args, { cwd, env: safe.env, maxBuffer: 32 << 20 });
};
export const git = async (cwd, ...args) => (await exec(cwd, args)).stdout;
const NO_DIFF_PROGRAMS = ['--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty']; // a submodule has its own config

async function writable(p) {
  const r = await root(p), [key] = await ownPrograms(r);
  if (key) throw httpErr(400, `this repository's own git config names a program (${key}), which tmuxlab does not run: use a terminal`);
  return r;
}
const BRANCH_RE = /^(?!.*\.\.)(?!\/)(?!.*\/$)[\w./-]{1,100}$/;

// where a folder sits in git: branch, repo name, and the worktree folder when it isn't the main checkout.
// Cached briefly because the session list asks on every poll.
const cache = new Map();
export async function repoOf(cwd) {
  const c = cache.get(cwd);
  if (c && Date.now() - c.t < 10000) return c.v;
  const out = await git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD', '--show-toplevel', '--git-dir', '--git-common-dir').then((x) => x.trim().split('\n'), () => null);
  let v = null;
  if (out?.length === 4) {
    const [branch, root, gitDir, commonDir] = out;
    const common = path.resolve(cwd, commonDir), isWt = path.resolve(cwd, gitDir) !== common;
    v = { branch, root, repo: path.basename(path.basename(common) === '.git' ? path.dirname(common) : common).replace(/\.git$/, ''), wt: isWt ? path.basename(root) : '' };
  }
  cache.set(cwd, { v, t: Date.now() });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return v;
}

async function root(p) {
  const cwd = resolveCwd(p);
  try { return (await git(cwd, 'rev-parse', '--show-toplevel')).trim(); } catch { throw httpErr(400, 'not a git repository'); }
}

export async function info(p) {
  const r = await root(p);
  const head = await git(r, 'status', '--porcelain=v1', '--branch', '-z', '--ignore-submodules=dirty');
  const [branchLine, ...rest] = head.split('\0');
  const files = [];
  for (let i = 0; i < rest.length; i++) {
    const e = rest[i]; if (!e) continue;
    const st = e.slice(0, 2), file = e.slice(3);
    if (st[0] === 'R' || st[0] === 'C') i++; // rename: next entry is the old path
    files.push({ status: st.trim() || st, file });
  }
  const num = await git(r, 'diff', ...NO_DIFF_PROGRAMS, 'HEAD', '--numstat', '-z').catch(() => '');
  const stats = {};
  for (const e of num.split('\0')) { const m = e.match(/^(\d+|-)\t(\d+|-)\t(.+)$/); if (m) stats[m[3]] = { add: +m[1] || 0, del: +m[2] || 0 }; }
  for (const f of files) Object.assign(f, stats[f.file] || { add: 0, del: 0 });
  const b = branchLine.match(/^## (?:No commits yet on )?([^.\s]+)(?:\.\.\.(\S+))?(?: \[(.+)\])?/) || [];
  const wtl = await git(r, 'worktree', 'list', '--porcelain');
  const worktrees = wtl.split('\n\n').filter(Boolean).map((blk) => ({
    path: blk.match(/^worktree (.+)$/m)?.[1], branch: blk.match(/^branch refs\/heads\/(.+)$/m)?.[1] || '' }));
  const remote = (await git(r, 'remote', 'get-url', 'origin').catch(() => '')).trim();
  const last = (await git(r, 'log', '-1', '--format=%h %s').catch(() => '')).trim();
  return { root: r, branch: b[1] || '', upstream: b[2] || '', track: b[3] || '', files, worktrees,
    isWorktree: worktrees[0]?.path !== r, remote, last };
}

export async function diff(p, file) {
  const r = await root(p);
  if (typeof file !== 'string' || !file || file.includes('\0')) throw httpErr(400, 'bad file');
  const abs = path.resolve(r, file);
  if (!abs.startsWith(r + path.sep)) throw httpErr(400, 'file outside repo');
  const tracked = await git(r, 'ls-files', '--error-unmatch', '--', file).then(() => true, () => false);
  if (tracked) return git(r, 'diff', ...NO_DIFF_PROGRAMS, 'HEAD', '--', file);
  // untracked: diff against nothing (exit code 1 means "differences found")
  return exec(r, ['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--', '/dev/null', file])
    .then((x) => x.stdout, (e) => (e.code === 1 ? e.stdout : Promise.reject(e)));
}

export async function commit(p, message) {
  if (typeof message !== 'string' || !message.trim() || message.length > 5000) throw httpErr(400, 'commit message required');
  const r = await writable(p);
  await git(r, 'add', '-A');
  return (await git(r, 'commit', '-m', message)).trim().split('\n')[0];
}

// the full name on both sides: no branch name can then read as an instruction to force
async function pushHead(r) {
  const ref = (await git(r, 'symbolic-ref', '--quiet', 'HEAD').catch(() => { throw httpErr(400, 'switch to a branch first'); })).trim();
  await git(r, 'push', '-u', 'origin', `${ref}:${ref}`);
}

export async function push(p) {
  await pushHead(await writable(p));
  return 'pushed';
}

export async function pr(p, title, body) {
  const r = await writable(p);
  await pushHead(r);
  const args = ['pr', 'create', ...(title ? ['--title', title, '--body', body || ''] : ['--fill'])];
  const out = await run('gh', args, { cwd: r, env: await gitEnv(r, await readEnv(r)) }).catch((e) => {
    const existing = (e.stderr || '').match(/https:\/\/\S+\/pull\/\d+/);
    if (existing) return { stdout: existing[0] };
    throw e;
  });
  return out.stdout.trim().split('\n').pop();
}

// new branch in a sibling folder: <repo>.worktrees/<branch>
export async function addWorktree(p, branch) {
  if (!BRANCH_RE.test(branch || '')) throw httpErr(400, 'bad branch name');
  const r = await writable(p);
  const dir = path.join(path.dirname(r), path.basename(r) + '.worktrees', branch.replace(/\//g, '-'));
  if (fs.existsSync(dir)) throw httpErr(409, `${dir} already exists`);
  const exists = await git(r, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).then(() => true, () => false);
  await git(r, 'worktree', 'add', ...(exists ? [dir, branch] : ['-b', branch, dir]));
  return dir;
}

export async function removeWorktree(p, force) {
  const r = await root(p);
  const main = (await git(r, 'worktree', 'list', '--porcelain')).match(/^worktree (.+)$/m)[1];
  if (main === r) throw httpErr(400, 'this is the main checkout, not a worktree');
  await git(main, 'worktree', 'remove', ...(force ? ['--force'] : []), r);
  return main;
}

// every repo that sessions work in, with all its worktrees: branch, uncommitted files, ahead/behind, last commit
export async function overview(cwds) {
  const mains = new Map(); // main checkout -> worktree list
  for (const c of new Set(cwds)) {
    if (!(await repoOf(c))) continue;
    const list = await git(c, 'worktree', 'list', '--porcelain').catch(() => '');
    const wts = list.split('\n\n').filter(Boolean).map((b) => ({ path: b.match(/^worktree (.+)$/m)?.[1], branch: b.match(/^branch refs\/heads\/(.+)$/m)?.[1] || '', bare: /^bare$/m.test(b) }))
      .filter((w) => w.path && !w.bare && fs.existsSync(w.path));
    if (wts.length && !mains.has(wts[0].path)) mains.set(wts[0].path, wts);
  }
  return Promise.all([...mains].map(async ([main, wts]) => ({
    root: main, name: path.basename(main),
    worktrees: await Promise.all(wts.map(async (w) => {
      const [st, ab, last] = await Promise.all([
        git(w.path, 'status', '--porcelain=v1', '--ignore-submodules=dirty').catch(() => ''),
        git(w.path, 'rev-list', '--left-right', '--count', '@{u}...HEAD').catch(() => ''),
        git(w.path, 'log', '-1', '--format=%ct%x09%s').catch(() => '')]);
      const [behind, ahead] = ab.trim().split(/\s+/).map(Number);
      const [t, ...subj] = last.trim().split('\t');
      return { path: w.path, branch: w.branch || '(detached)', main: w.path === main, changed: st.split('\n').filter(Boolean).length,
        ahead: ahead || 0, behind: behind || 0, upstream: ab !== '', last: subj.join('\t'), when: +t || 0 };
    })),
  })));
}
