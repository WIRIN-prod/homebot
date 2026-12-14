// What git says about a session's folder, and the one thing Homebot changes there: the branch.
import { execFile } from 'node:child_process';
import { fail } from './check.js';

const exec = (command, args, options = {}) => new Promise((resolve, reject) => {
  execFile(command, args, { maxBuffer: 4_000_000, timeout: 15_000, ...options },
    (error, out, err) => (error ? reject(new Error(String(err || error.message).trim())) : resolve(out)));
});
// a repository's own settings must not make reading it (or switching) run a program
const git = (cwd, ...args) => exec('git', ['-C', cwd, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.quotePath=false', ...args]);
// talking to a remote can take a while, and must fail rather than wait for a password nobody can type
const remote = (cwd, ...args) => exec('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', ...args], { timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
const maybe = (cwd, ...args) => git(cwd, ...args).catch(() => '');
const lines = (text) => text.split('\n').filter(Boolean);

// only a link is made from the remote, so a password written into its address never leaves
export function githubRepo(remote) {
  const m = String(remote).trim().match(/^(?:https:\/\/(?:[^@/]*@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return m ? `https://github.com/${m[1]}/${m[2]}` : '';
}

export async function repo(cwd) {
  let root;
  try { root = (await git(cwd, 'rev-parse', '--show-toplevel')).trim(); } catch { return { repo: false }; }
  const [head, status, branches, log, counts, remote, main] = await Promise.all([
    maybe(cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD'),
    maybe(cwd, 'status', '--porcelain'),
    maybe(cwd, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'),
    maybe(cwd, 'log', '-n', '20', '--format=%h%x1f%s%x1f%an%x1f%ct'),
    maybe(cwd, 'rev-list', '--left-right', '--count', '@{upstream}...HEAD'),
    maybe(cwd, 'remote', 'get-url', 'origin'),
    maybe(cwd, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'),
  ]);
  const [behind, ahead] = counts.trim().split(/\s+/).map(Number);
  return {
    repo: true, root,
    branch: head.trim() || (await maybe(cwd, 'rev-parse', '--short', 'HEAD')).trim(), detached: !head.trim(),
    upstream: !!counts, ahead: ahead || 0, behind: behind || 0,
    dirty: lines(status).length,
    branches: lines(branches).slice(0, 200),
    main: main.trim().replace(/^origin\//, '') || 'main',
    commits: lines(log).map((l) => { const [hash, subject, author, at] = l.split('\x1f'); return { hash, subject, author, at: Number(at) * 1000 }; }),
    web: githubRepo(remote), origin: !!remote.trim(),
  };
}

// only a branch that is already there; git itself refuses when switching would overwrite uncommitted work
export async function switchBranch(cwd, branch) {
  const found = await repo(cwd);
  if (!found.repo || !found.branches.includes(branch)) throw fail(400, 'No such branch.');
  try { await git(cwd, 'switch', '--no-guess', branch); }
  catch (e) { throw fail(409, e.message.slice(0, 600)); }
}

const gh = (cwd) => exec('gh', ['pr', 'view', '--json', 'number,title,state,url'], { cwd, env: { ...process.env, GH_PROMPT_DISABLED: '1' } });
export async function pullRequest(cwd, view = gh) {
  try { return JSON.parse(await view(cwd)); } catch { return null; } // none, no GitHub, or gh not signed in
}

const refused = (e) => fail(409, e.message.slice(0, 600));

// the current branch to origin: never forced, so a remote that moved on says no
export async function pushBranch(cwd) {
  const found = await repo(cwd);
  if (!found.repo) throw fail(400, 'This folder is not a git repository.');
  if (found.detached) throw fail(400, 'Switch to a branch first.');
  if (!lines(await maybe(cwd, 'remote')).includes('origin')) throw fail(400, 'This folder has no remote called origin to push to.');
  try { await remote(cwd, 'push', ...(found.upstream ? [] : ['-u', 'origin', found.branch])); } catch (e) { throw refused(e); }
}

// only when it is a straight catch-up; anything else is for you to decide
export async function pullBranch(cwd) {
  const found = await repo(cwd);
  if (!found.repo || found.detached || !found.upstream) throw fail(400, 'This branch has nothing to pull from.');
  try { await remote(cwd, 'pull', '--ff-only'); } catch (e) { throw refused(e); }
}

// ---- reviewing and committing what changed

const MAX_DIFF = 400_000;
// git exits 1 for "there are differences" with --no-index, so the output counts either way
const keep = (cwd, args) => new Promise((resolve) => execFile('git', ['-C', cwd, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.quotePath=false', ...args],
  { maxBuffer: 8_000_000, timeout: 15_000 }, (_e, out) => resolve(out || '')));

// source: 'uncommitted' (with new files), 'branch' (everything since the main branch) or 'commit' (one, by hash)
export async function diffOf(cwd, source = 'uncommitted', sha = '') {
  const found = await repo(cwd);
  if (!found.repo) throw fail(400, 'This folder is not a git repository.');
  let text = '';
  if (source === 'uncommitted') {
    text = await keep(cwd, ['diff', 'HEAD', '--no-color']);
    for (const f of lines(await maybe(cwd, 'ls-files', '--others', '--exclude-standard')).slice(0, 30)) text += await keep(cwd, ['diff', '--no-index', '--no-color', '--', '/dev/null', f]);
  } else if (source === 'branch') {
    const base = (await maybe(cwd, 'rev-parse', '--verify', '--quiet', `origin/${found.main}`)).trim() ? `origin/${found.main}` : found.main;
    text = await keep(cwd, ['diff', '--no-color', `${base}...HEAD`]);
  } else if (source === 'commit') {
    if (!/^[0-9a-f]{4,40}$/.test(sha)) throw fail(400, 'Bad commit.');
    text = await keep(cwd, ['show', '--no-color', '--format=', sha]);
  } else throw fail(400, 'Bad source.');
  return { diff: text.length > MAX_DIFF ? `${text.slice(0, MAX_DIFF)}\n… (cut)` : text, cut: text.length > MAX_DIFF };
}

export async function commitAll(cwd, message) {
  const found = await repo(cwd);
  if (!found.repo) throw fail(400, 'This folder is not a git repository.');
  if (typeof message !== 'string' || !message.trim() || message.length > 4000) throw fail(400, 'Write a commit message.');
  if (!found.dirty) throw fail(400, 'Nothing to commit.');
  try { await git(cwd, 'add', '-A'); await git(cwd, 'commit', '-m', message.trim()); } catch (e) { throw refused(e); }
}

// a one-line message from the changes: the model when it answers, else a plain count
export async function suggestMessage(cwd, ask = askModel) {
  const found = await repo(cwd);
  if (!found.repo || !found.dirty) throw fail(400, 'Nothing to commit.');
  const { diff } = await diffOf(cwd, 'uncommitted');
  const files = [...diff.matchAll(/^diff --git a\/(.+?) b\//gm)].map((m) => m[1]);
  const plain = `Update ${files.length || found.dirty} file${(files.length || found.dirty) === 1 ? '' : 's'}`;
  try {
    const said = (await ask(`Write one git commit message line, imperative mood, at most 70 characters, no quotes, for this change:\n\n${diff.slice(0, 12_000)}`)).trim().split('\n')[0].replace(/^["'`]+|["'`]+$/g, '');
    return said && said.length <= 120 ? said : plain;
  } catch { return plain; }
}
const askModel = (prompt) => exec(process.env.CLAUDE_BIN || 'claude', ['-p', prompt, '--model', 'haiku'], { timeout: 45_000, env: { ...process.env, CLAUDECODE: '' } });

export async function createPullRequest(cwd) {
  await pushBranch(cwd);
  try { return (await exec('gh', ['pr', 'create', '--fill'], { cwd, timeout: 60_000, env: { ...process.env, GH_PROMPT_DISABLED: '1' } })).trim().split('\n').pop(); }
  catch (e) { throw refused(e); }
}

// a folder of its own on a new branch, so two chats in one project cannot step on each other
export async function addWorktree(cwd, name) {
  const found = await repo(cwd);
  if (!found.repo) throw fail(400, 'Worktrees need a git repository.');
  const slug = `${String(name || 'chat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'chat'}-${Math.random().toString(36).slice(2, 6)}`;
  const dir = `${found.root}-worktrees/${slug}`;
  try { await git(found.root, 'worktree', 'add', '-b', `homebot/${slug}`, dir); } catch (e) { throw refused(e); }
  return dir;
}
