// The git a pipeline does in a project's folder: run by the service for this server's, by the runner for a workspace's.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { environ } from './check.js';
import { repo } from './git.js';
import { safeGit } from '../tmuxlab/lib/git-safe.js';

const git = async (cwd, ...args) => {
  const safe = await safeGit(cwd, args, { ...environ(), GIT_TERMINAL_PROMPT: '0' });
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', cwd, ...safe.args], { env: safe.env, timeout: 120_000, maxBuffer: 4_000_000 },
      (error, out, err) => (error ? reject(new Error(String(err || error.message).trim().slice(0, 600))) : resolve(out.trim())));
  });
};

export const pipeHead = (cwd) => git(cwd, 'rev-parse', 'HEAD');

// the clean copy of merged main under `copies`, one per project (`key`) so installed packages are reused.
// null: the pull request went into another branch than `base`
export async function pipeCheckout(cwd, key, base, copies) {
  const found = await repo(cwd);
  if (!found.repo) throw new Error('The project’s folder is not a git repository.');
  if (base && base !== found.main) return null;
  await git(found.root, 'fetch', 'origin', found.main);
  const sha = await git(found.root, 'rev-parse', '--verify', `refs/remotes/origin/${found.main}`);
  const dir = path.join(copies, crypto.createHash('sha256').update(`${key}\n${found.root}`).digest('hex').slice(0, 16));
  // only ever reset a folder that really is our copy, never a repository around it
  const ours = fs.existsSync(dir) && await git(dir, 'rev-parse', '--show-toplevel').catch(() => '') === fs.realpathSync(dir);
  if (ours) {
    await git(dir, 'reset', '--hard', '--quiet');
    await git(dir, 'checkout', '--detach', '--force', '--quiet', sha);
    await git(dir, 'clean', '-fdq'); // ignored files (installed packages) stay
  } else {
    fs.rmSync(dir, { recursive: true, force: true });
    await git(found.root, 'worktree', 'prune');
    await git(found.root, 'worktree', 'add', '--detach', dir, sha);
  }
  return { sha, dir: path.join(dir, path.relative(found.root, fs.realpathSync(cwd))) };
}

// why the folder cannot be deployed from; otherwise it is brought to the tested commit
export async function pipeBring(cwd, sha) {
  try {
    const found = await repo(cwd);
    if (!found.repo || found.branch !== found.main || found.detached) return `The project’s folder is not on ${found.main || 'main'}. Switch it, then give the OK again.`;
    if (found.dirty) return 'The project’s folder has uncommitted changes. Commit or remove them, then give the OK again.';
    await git(cwd, 'fetch', 'origin', found.main);
    await git(cwd, 'merge', '--ff-only', '--no-autostash', sha);
    if (await git(cwd, 'rev-parse', 'HEAD') !== sha) return `The project’s ${found.main} has commits the tested one does not. Push them, then use Run again.`;
  } catch (e) { return `The project’s folder could not be brought to the tested commit: ${e.message}`; }
  return '';
}

// other worktrees with work nobody committed: it is not in what is about to be deployed
export async function pipeUnsaved(cwd, copies) {
  try {
    const root = (await repo(cwd)).root;
    const dirs = (await git(root, 'worktree', 'list', '--porcelain')).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
    const found = await Promise.all(dirs.filter((d) => d !== root && !path.resolve(d).startsWith(copies + path.sep) && fs.existsSync(d))
      .map(async (d) => ((await git(d, 'status', '--porcelain').catch(() => '')) ? `${d} has uncommitted work.` : '')));
    return found.filter(Boolean);
  } catch (e) { return [`The worktrees could not be checked: ${e.message}`]; }
}
