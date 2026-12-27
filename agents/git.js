// What git says about a session's folder, and the one thing Homebot changes there: the branch.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gitEnv, safeGit } from '../tmuxlab/lib/git-safe.js';
import { listPanes } from '../tmuxlab/lib/tmux.js';
import { environ, fail } from './check.js';

const exec = (command, args, options = {}) => new Promise((resolve, reject) => {
  execFile(command, args, { maxBuffer: 4_000_000, timeout: 15_000, env: environ(), ...options },
    (error, out, err) => (error ? reject(new Error(String(err || error.message).trim())) : resolve(out)));
});
// how every git call here reads a repository (git-safe.js keeps it from running what that repository's config names)
const SAFE = ['-c', 'core.quotePath=false', '-c', 'status.showUntrackedFiles=normal'];
const run = async (cwd, args, { env, ...options } = {}) => {
  const safe = await safeGit(cwd, [...SAFE, ...args], env || environ());
  return exec('git', ['-C', cwd, ...safe.args], { ...options, env: safe.env });
};
const git = (cwd, ...args) => run(cwd, args);
export { git as inRepo }; // setup.js reads a repository the same careful way
// rewriting a branch or a working folder can take a while
const slow = (cwd, ...args) => run(cwd, args, { timeout: 120_000 });
// talking to a remote can take a while, and must fail rather than wait for a password nobody can type
const remote = (cwd, ...args) => run(cwd, args, { timeout: 60_000, env: { ...environ(), GIT_TERMINAL_PROMPT: '0' } });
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
  const mainName = main.trim().replace(/^origin\//, '') || 'main';
  return {
    repo: true, root,
    branch: head.trim() || (await maybe(cwd, 'rev-parse', '--short', 'HEAD')).trim(), detached: !head.trim(),
    upstream: !!counts, ahead: ahead || 0, behind: behind || 0,
    dirty: lines(status).length,
    branches: lines(branches).slice(0, 200),
    main: mainName, vsMain: await against(cwd, mainName),
    commits: lines(log).map((l) => { const [hash, subject, author, at] = l.split('\x1f'); return { hash, subject, author, at: Number(at) * 1000 }; }),
    web: githubRepo(remote), origin: !!remote.trim(),
  };
}

// origin's main branch when it is there, else the local one
const baseOf = async (cwd, main) => ((await maybe(cwd, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${main}`)).trim() ? `origin/${main}` : main);
// how far this is from it; null when there is nothing to compare (no such branch, no commits yet)
async function against(cwd, main) {
  const ref = await baseOf(cwd, main);
  const counts = await maybe(cwd, 'rev-list', '--left-right', '--count', `${ref}...HEAD`, '--');
  const [behind, ahead] = counts.trim().split(/\s+/).map(Number);
  return counts ? { ref, ahead, behind } : null;
}

// only a branch that is already there; git itself refuses when switching would overwrite uncommitted work
export async function switchBranch(cwd, branch) {
  const found = await repo(cwd);
  if (!found.repo || !found.branches.includes(branch)) throw fail(400, 'No such branch.');
  try { await git(cwd, 'switch', '--no-guess', branch); }
  catch (e) { throw fail(409, e.message.slice(0, 600)); }
}

// gh with its arguments, never through a shell; it must fail rather than ask anything
// gh runs git itself, so it gets the same settings
const ghEnv = (cwd) => gitEnv(cwd, { ...environ(), GH_PROMPT_DISABLED: '1' });
const ghRun = async (cwd, args, timeout = 30_000) => exec('gh', args, { cwd, timeout, env: await ghEnv(cwd) });
// which: a pull request's link or number; none means the current branch's
const PR_RE = /^(?:\d{1,7}|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d{1,7})$/;
const which = (pr) => { if (pr && !PR_RE.test(String(pr))) throw fail(400, 'Bad pull request.'); return pr ? [String(pr)] : []; };
export async function pullRequest(cwd, pr = '', run = ghRun) {
  try { return JSON.parse(await run(cwd, ['pr', 'view', ...which(pr), '--json', 'number,title,state,url,baseRefName,headRefName,isCrossRepository'])); } catch { return null; } // none, no GitHub, or gh not signed in
}

// null when they cannot be read (no GitHub, gh not signed in), which is not the same as none
export async function openPulls(cwd, run = ghRun) {
  try { return JSON.parse(await run(cwd, ['pr', 'list', '--state', 'open', '--limit', '20', '--json', 'number,title,url,headRefName,isDraft'])); } catch { return null; }
}

const FAILED = ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'];
const METHODS = { squash: 'squashMergeAllowed', rebase: 'rebaseMergeAllowed', merge: 'mergeCommitAllowed' };
// all a merge dialog shows: the pull request, where it goes, its checks and what GitHub says, and the ways this repository merges
export async function prDetail(cwd, pr = '', run = ghRun) {
  let got;
  try { got = JSON.parse(await run(cwd, ['pr', 'view', ...which(pr), '--json', 'number,title,url,state,isDraft,baseRefName,headRefName,headRefOid,isCrossRepository,mergeable,mergeStateStatus,statusCheckRollup,reviewDecision'])); }
  catch (e) { throw e.status ? e : fail(404, e.message.slice(0, 600) || 'No pull request.'); }
  const slug = got.url.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\//)[1];
  // a link can name any repository the token reaches: only the folder's own, or the one it is a fork of, is served
  if (/^https:/.test(pr)) {
    const own = await Promise.all(['origin', 'upstream'].map(async (name) => githubRepo(await maybe(cwd, 'remote', 'get-url', name)).toLowerCase()));
    if (!own.includes(`https://github.com/${slug}`.toLowerCase())) throw fail(403, 'That pull request belongs to another repository than this folder’s.');
  }
  let repo = {};
  try { repo = JSON.parse(await run(cwd, ['repo', 'view', slug, '--json', 'squashMergeAllowed,rebaseMergeAllowed,mergeCommitAllowed,deleteBranchOnMerge'])); } catch {}
  const checks = { passed: 0, failed: 0, pending: 0 };
  for (const c of got.statusCheckRollup || []) {
    const end = String(c.conclusion || c.state || '').toUpperCase(); // check runs say conclusion, older statuses say state
    if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(end)) checks.passed++;
    else if (FAILED.includes(end)) checks.failed++;
    else checks.pending++;
  }
  return {
    number: got.number, title: got.title, url: got.url, state: got.state, draft: !!got.isDraft, repo: slug,
    base: got.baseRefName, head: got.headRefName, sha: got.headRefOid, fork: !!got.isCrossRepository,
    mergeable: got.mergeable, why: blocked[got.mergeStateStatus] || '', checks, review: got.reviewDecision || '',
    methods: Object.keys(METHODS).filter((m) => repo[METHODS[m]]), deleteBranch: !!repo.deleteBranchOnMerge,
  };
}
// what GitHub's merge state means, in plain words; CLEAN and UNKNOWN need none
const blocked = { BEHIND: 'The branch is behind its target.', BLOCKED: 'The target branch\'s rules block it (reviews or required checks).', DIRTY: 'It has conflicts with its target.', DRAFT: 'It is a draft.', UNSTABLE: 'Some checks are failing.', HAS_HOOKS: '' };

// ---- what a finished ticket can be sent back with: the failing checks and the review comments of its pull request

const ITEM_MAX = 4000;
const FEEDBACK = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) {
  reviewThreads(last: 100) { pageInfo { hasPreviousPage } nodes { id isResolved path line originalLine comments(first: 50) { totalCount nodes { author { login } body } } } }
  latestOpinionatedReviews(first: 50) { nodes { id state body url author { login } } } } } }`;
const webLink = (url) => (/^https:\/\/\S{1,1900}$/.test(url || '') ? url : '');
// `mark` is taken before the cut: an edit anywhere in it is a different item
function item(id, kind, text, more = {}) {
  const full = { author: '', file: '', line: null, link: '', ...more }, cut = text.length > ITEM_MAX || !!more.more;
  delete full.more;
  return { id: id.slice(0, 300), kind, ...full, author: full.author.slice(0, 200), file: full.file.slice(0, 4000),
    mark: crypto.createHash('sha256').update(JSON.stringify([kind, text, full])).digest('hex'), text: cut ? `${text.slice(0, ITEM_MAX)}\n… (cut)` : text, cut };
}

export async function prFeedback(cwd, pr, run = ghRun) {
  let got, more;
  try {
    got = JSON.parse(await run(cwd, ['pr', 'view', ...which(pr), '--json', 'number,url,state,headRefName,isCrossRepository,statusCheckRollup']));
    const [, owner, name] = got.url.match(/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\//);
    more = JSON.parse(await run(cwd, ['api', 'graphql', '-f', `query=${FEEDBACK}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${Number(got.number)}`])).data.repository.pullRequest;
  } catch (e) { throw fail(409, `GitHub could not be read: ${e.message.slice(0, 500)}`); }
  const items = [];
  for (const c of got.statusCheckRollup || []) {
    const end = String(c.conclusion || c.state || '').toUpperCase();
    if (!FAILED.includes(end)) continue;
    const name = [c.workflowName, c.name || c.context].filter(Boolean).join(' / ').slice(0, 300);
    items.push(item(`check:${name}`, 'check', name, { link: webLink(c.detailsUrl || c.targetUrl) }));
  }
  for (const t of more.reviewThreads.nodes) {
    if (t.isResolved) continue;
    const said = t.comments.nodes;
    items.push(item(t.id, 'comment', said.map((c) => `${c.author?.login || 'unknown'}: ${c.body}`).join('\n\n'),
      { author: said[0]?.author?.login || 'unknown', file: t.path || '', line: t.line || t.originalLine || null, more: t.comments.totalCount > said.length }));
  }
  for (const r of more.latestOpinionatedReviews.nodes) {
    if (r.state === 'CHANGES_REQUESTED' && r.body.trim()) items.push(item(r.id, 'review', r.body, { author: r.author?.login || 'unknown', link: webLink(r.url) }));
  }
  // two checks may share a name
  const seen = new Map();
  for (const x of items) { const n = seen.get(x.id) || 0; seen.set(x.id, n + 1); if (n) x.id = `${x.id}#${n + 1}`; }
  return { number: got.number, url: got.url, state: got.state, branch: got.headRefName, fork: !!got.isCrossRepository, more: !!more.reviewThreads.pageInfo.hasPreviousPage, items: items.slice(0, 300) };
}

// GitHub decides; what it says when it refuses is passed on as it is
export async function mergePullRequest(cwd, { pr = '', method = 'squash', deleteBranch = false, sha = '', base = '' } = {}, run = ghRun) {
  const found = await prDetail(cwd, pr, run);
  if (found.state !== 'OPEN') throw fail(409, `This pull request is ${found.state.toLowerCase()}.`);
  if (!found.methods.includes(method)) throw fail(400, `This repository does not allow ${method} merges.`);
  if (sha && !/^[0-9a-f]{40}$/.test(sha)) throw fail(400, 'Bad commit.');
  if (base && base !== found.base) throw fail(409, `This pull request now goes into ${found.base}, not ${base}. Look again, then merge.`);
  // the commit you saw: if the branch moved on since, GitHub refuses
  try { await run(cwd, ['pr', 'merge', found.url, `--${method}`, ...(sha ? ['--match-head-commit', sha] : [])], 60_000); } catch (e) { throw refused(e); }
  // the branch on GitHub only: gh's own --delete-branch would also switch this folder's branch
  let deleted = false;
  if (deleteBranch && !found.fork && /^[\w./-]+$/.test(found.head)) deleted = await run(cwd, ['api', '-X', 'DELETE', `repos/${found.repo}/git/refs/heads/${found.head}`]).then(() => true, () => false);
  return { ...found, state: 'MERGED', deleted };
}

const refused = (e) => fail(409, e.message.slice(0, 600));

// the current branch to origin: never forced, so a remote that moved on says no
export async function pushBranch(cwd, confirmed) {
  const found = await repo(cwd);
  if (!found.repo) throw fail(400, 'This folder is not a git repository.');
  if (found.detached) throw fail(400, 'Switch to a branch first.');
  if (!lines(await maybe(cwd, 'remote')).includes('origin')) throw fail(400, 'This folder has no remote called origin to push to.');
  const set = async (key) => (await maybe(cwd, 'config', '--get', key)).trim();
  const to = await set(`branch.${found.branch}.pushRemote`) || await set('remote.pushDefault') || await set(`branch.${found.branch}.remote`) || 'origin';
  // the full name on both sides: no branch name can then read as an instruction to force
  const ref = (await git(cwd, 'symbolic-ref', 'HEAD')).trim();
  if (confirmed !== undefined && ref !== `refs/heads/${confirmed}`) throw fail(409, `The folder is now on ${ref.replace('refs/heads/', '')}, not the branch you confirmed. Look again, then push.`);
  try { await remote(cwd, 'push', ...(found.upstream ? [] : ['-u']), '--', to, `${ref}:${ref}`); } catch (e) { throw refused(e); }
}

// only when it is a straight catch-up; anything else is for you to decide
export async function pullBranch(cwd) {
  const found = await repo(cwd);
  if (!found.repo || found.detached || !found.upstream) throw fail(400, 'This branch has nothing to pull from.');
  try { await remote(cwd, 'pull', '--ff-only'); } catch (e) { throw refused(e); }
}

// ---- reviewing and committing what changed

const MAX_DIFF = 400_000;
// the output even when git stopped short, and whether it did
const keep = async (cwd, args) => {
  const safe = await safeGit(cwd, [...SAFE, ...args], environ());
  return new Promise((resolve) => execFile('git', ['-C', cwd, ...safe.args], { env: safe.env, maxBuffer: 8_000_000, timeout: 15_000 }, (error, out) => resolve({ out: out || '', failed: !!error })));
};

// what a commit would be compared with: the empty tree before the first one
const headOf = async (cwd) => (await maybe(cwd, 'rev-parse', '--verify', '--quiet', 'HEAD')).trim() || '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
// the tree Commit all would commit now, made in a copy of the index so that looking stages nothing
async function snapshot(cwd) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homebot-index-'));
  try {
    const real = await gitPath(cwd, 'index'), index = path.join(dir, 'index');
    // with its own time, or git would take a file written just after it for unchanged
    if (fs.existsSync(real)) { const { atime, mtime } = fs.statSync(real); fs.copyFileSync(real, index); fs.utimesSync(index, atime, mtime); }
    const env = { ...environ(), GIT_INDEX_FILE: index };
    await run(cwd, ['add', '-A'], { env, timeout: 120_000 });
    return (await run(cwd, ['write-tree'], { env })).trim();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const SHOWN = ['--no-color', '--src-prefix=a/', '--dst-prefix=b/'];
// source: 'uncommitted' (with new files), 'branch' (everything since the main branch) or 'commit' (one, by hash)
// uncommitted also says every changed file (the text may be cut short) and the state to send with the commit
export async function diffOf(cwd, source = 'uncommitted', sha = '') {
  const found = await repo(cwd);
  if (!found.repo) throw fail(400, 'This folder is not a git repository.');
  let got, more = {};
  if (source === 'uncommitted') {
    const head = await headOf(cwd), tree = await snapshot(cwd);
    got = await keep(cwd, ['diff', ...SHOWN, head, tree]);
    more = { files: (await git(cwd, 'diff', '--name-only', '-z', head, tree)).split('\0').filter(Boolean), state: `${head}:${tree}` };
  } else if (source === 'branch') {
    got = await keep(cwd, ['diff', ...SHOWN, `${await baseOf(cwd, found.main)}...HEAD`]);
  } else if (source === 'commit') {
    if (!/^[0-9a-f]{4,40}$/.test(sha)) throw fail(400, 'Bad commit.');
    got = await keep(cwd, ['show', ...SHOWN, '--format=', sha]);
  } else throw fail(400, 'Bad source.');
  const long = got.out.length > MAX_DIFF;
  return { diff: long ? `${got.out.slice(0, MAX_DIFF)}\n… (cut)` : got.out, cut: long || got.failed, ...more };
}

// reviewed: the state diffOf gave; the commit is refused when the folder has changed since
export async function commitAll(cwd, message, reviewed) {
  const found = await repo(cwd);
  if (!found.repo) throw fail(400, 'This folder is not a git repository.');
  if (typeof message !== 'string' || !message.trim() || message.length > 4000) throw fail(400, 'Write a commit message.');
  if (!found.dirty) throw fail(400, 'Nothing to commit.');
  try { await slow(cwd, 'add', '-A'); } catch (e) { throw refused(e); }
  // compared after staging: what is in the index is what gets committed, whatever is written meanwhile
  if (reviewed !== undefined && reviewed !== `${await headOf(cwd)}:${(await git(cwd, 'write-tree')).trim()}`) throw fail(409, 'The files changed after you reviewed them. Look again, then commit.');
  try { await git(cwd, 'commit', '-m', message.trim()); } catch (e) { throw refused(e); }
}

// a one-line message from the changes: the model when it answers, else a plain count
export async function suggestMessage(cwd, ask, on = { repo, diffOf }) { // `on`: where the folder is, when not on this server
  const found = await on.repo(cwd);
  if (!found.repo || !found.dirty) throw fail(400, 'Nothing to commit.');
  const { diff, files = [] } = await on.diffOf(cwd, 'uncommitted');
  const plain = `Update ${files.length || found.dirty} file${(files.length || found.dirty) === 1 ? '' : 's'}`;
  try {
    const said = (await ask(`Write one git commit message line, imperative mood, at most 70 characters, no quotes, for this change:\n\n${diff.slice(0, 12_000)}`, { model: 'haiku', timeout: 45_000 })).trim().split('\n')[0].replace(/^["'`]+|["'`]+$/g, '');
    return said && said.length <= 120 ? said : plain;
  } catch (e) { if (e.setup) throw e; return plain; } // with neither agent set up, say what to do
}

export async function createPullRequest(cwd, branch) {
  await pushBranch(cwd, branch);
  try { return (await ghRun(cwd, ['pr', 'create', '--fill'], 60_000)).trim().split('\n').pop(); }
  catch (e) { throw refused(e); }
}

// a folder of its own on a new branch, so two chats in one project cannot step on each other.
// sub: cwd is a parent ticket's worktree; the new one goes next to it, from its branch, and the same name opens the same one again
export async function addWorktree(cwd, name, { sub = false } = {}) {
  const found = await repo(cwd);
  if (!found.repo) throw fail(400, 'Worktrees need a git repository.');
  if (sub && found.detached) throw fail(409, 'The parent ticket\'s folder is not on a branch.');
  const plain = String(name || 'chat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'chat';
  const slug = sub ? plain : `${plain}-${Math.random().toString(36).slice(2, 6)}`;
  const dir = sub ? `${found.root}--${slug}` : `${found.root}-worktrees/${slug}`;
  const branch = sub ? `${found.branch}--${slug}` : `homebot/${slug}`;
  let had = false;
  if (sub) {
    await maybe(found.root, 'worktree', 'prune'); // forgets only folders that are gone
    if (lines(await git(found.root, 'worktree', 'list', '--porcelain')).includes(`worktree ${dir}`)) return dir;
    had = !!(await maybe(found.root, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`));
  }
  try { await git(found.root, 'worktree', 'add', ...(had ? [dir, branch] : ['-b', branch, dir])); } catch (e) { throw refused(e); }
  return dir;
}

// ---- joining a sub-ticket's worktree back into its parent's

// one join or close at a time for each parent
const queues = new Map();
const inTurn = (key, work) => {
  const next = (queues.get(key) || Promise.resolve()).then(work, work);
  queues.set(key, next.catch(() => {}));
  return next;
};
const gitPath = async (cwd, name) => path.resolve(cwd, (await git(cwd, 'rev-parse', '--git-path', name)).trim());
const rebasing = async (cwd) => fs.existsSync(await gitPath(cwd, 'rebase-merge')) || fs.existsSync(await gitPath(cwd, 'rebase-apply'));
const names = async (cwd, ...args) => lines(await git(cwd, 'diff', '--name-only', '--no-renames', ...args));
// the parent's branch, and the sub-ticket's if `dir` really is one of its worktrees
async function pair(parent, dir) {
  const branch = (await maybe(parent, 'symbolic-ref', '--quiet', '--short', 'HEAD')).trim();
  if (!branch) throw fail(409, 'The parent ticket\'s folder is not on a branch.');
  // mid-rebase there is no current branch; git keeps its name in head-name
  let own = (await maybe(dir, 'symbolic-ref', '--quiet', '--short', 'HEAD')).trim();
  if (!own && await rebasing(dir)) own = fs.readFileSync(await gitPath(dir, 'rebase-merge/head-name'), 'utf8').trim().replace('refs/heads/', '');
  if (!own.startsWith(`${branch}--`)) throw fail(400, 'That folder is not a sub-ticket of this one.');
  return { branch, own };
}

// brings the sub-ticket's work onto the parent's branch without a merge commit:
// { state: 'joined' | 'nothing' } or { state: 'conflict', files }, with the rebase left open in `dir`
export function joinWorktree(parent, dir, message) {
  return inTurn(path.resolve(parent), async () => {
    const { branch } = await pair(parent, dir);
    // the files that may hold markers are kept in the worktree's git folder, so a restart does not forget them
    const note = await gitPath(dir, 'homebot-conflicts');
    let clashed = [];
    try { clashed = JSON.parse(fs.readFileSync(note, 'utf8')); } catch {}
    const open = await rebasing(dir);
    const unmerged = await names(dir, '--diff-filter=U');
    if (open || unmerged.length) return { state: 'conflict', files: unmerged.length ? unmerged : clashed };
    if ((await git(dir, 'status', '--porcelain')).trim()) await commitAll(dir, message);
    if (clashed.length) {
      // only marker lines this branch added; --check exits non-zero when it finds any
      const { out: found } = await keep(dir, ['diff', '--check', `${branch}...HEAD`, '--', ...clashed]);
      const files = [...new Set([...found.matchAll(/^(.+):\d+: leftover conflict marker$/gm)].map((m) => m[1]))];
      if (files.length) return { state: 'conflict', files };
    }
    // every file both sides changed: a rebase may stop more than once, and we only see the first
    const base = (await git(dir, 'merge-base', branch, 'HEAD')).trim();
    const theirs = new Set(await names(dir, base, branch));
    const both = (await names(dir, base, 'HEAD')).filter((f) => theirs.has(f));
    try { await slow(dir, '-c', 'rerere.enabled=false', '-c', 'rebase.updateRefs=false', 'rebase', '--merge', '--no-autostash', branch); }
    catch (e) {
      const files = await names(dir, '--diff-filter=U');
      if (!files.length) { await maybe(dir, 'rebase', '--abort'); throw refused(e); }
      fs.writeFileSync(note, JSON.stringify([...new Set([...clashed, ...both, ...files])]));
      return { state: 'conflict', files };
    }
    const count = Number((await git(dir, 'rev-list', '--count', `${branch}..HEAD`)).trim());
    if (count) {
      try { await slow(parent, 'merge', '--ff-only', '--no-autostash', (await git(dir, 'rev-parse', 'HEAD')).trim()); } catch (e) { throw refused(e); }
    }
    fs.rmSync(note, { force: true });
    return { state: count ? 'joined' : 'nothing' };
  });
}

// removes the worktree and its branch only when nothing would be lost; never forced
export function closeWorktree(parent, dir) {
  return inTurn(path.resolve(parent), async () => {
    const kept = (why) => ({ closed: false, why });
    if (!fs.existsSync(dir)) return kept('That folder is not there.');
    try {
      const { branch, own } = await pair(parent, dir);
      if (await rebasing(dir)) return kept('A rebase is still open there.');
      if ((await git(dir, 'status', '--porcelain')).trim()) return kept('It has uncommitted work.');
      if (Number((await git(parent, 'rev-list', '--count', `${branch}..${own}`)).trim())) return kept('It has commits that are not joined into the parent.');
      await git(parent, 'worktree', 'remove', dir);
      await git(parent, 'branch', '-d', own);
    } catch (e) { return kept(e.message.slice(0, 600)); }
    return { closed: true };
  });
}

// ---- the worktrees addWorktree made: what each holds, and removing one. Whatever cannot be found out refuses

const MAX_IGNORED = 500;
const realOf = (dir) => { try { return fs.realpathSync(dir); } catch { return path.resolve(dir); } };

// only those beside the project, on a homebot/ branch: never the project's own folder or one made by hand
async function made(cwd) {
  const root = (await maybe(cwd, 'rev-parse', '--show-toplevel')).trim();
  if (!root) return { root, all: [], own: [] };
  const all = (await git(root, 'worktree', 'list', '--porcelain', '-z')).split('\0\0').filter(Boolean).map((block) => {
    const at = Object.fromEntries(block.split('\0').map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)]));
    return { dir: at.worktree, branch: (at.branch || '').replace('refs/heads/', ''), locked: 'locked' in at, gone: 'prunable' in at };
  });
  const own = [];
  for (const t of all) {
    if (path.dirname(t.dir) !== `${root}-worktrees` || t.gone) continue;
    // mid-rebase there is no current branch; git keeps its name in head-name
    const branch = t.branch || await gitPath(t.dir, 'rebase-merge/head-name').then((f) => fs.readFileSync(f, 'utf8').trim().replace('refs/heads/', '')).catch(() => '');
    if (branch.startsWith('homebot/')) own.push({ ...t, branch });
  }
  return { root, all, own };
}

// why it must stay, or ''; and the ignored files that would go with it
async function check(root, tree, all, panes) {
  const { dir } = tree, no = (why) => ({ why, ignored: [] });
  try {
    if (tree.locked) return no('Git says it is locked.');
    if (all.some((t) => t.dir.startsWith(`${dir}/`))) return no('Another worktree is inside it.');
    const open = await Promise.all(['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG'].map(async (n) => fs.existsSync(await gitPath(dir, n))));
    if (open.some(Boolean)) return no('A rebase or merge is open there.');
    if ((await git(dir, 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none')).trim()) return no('It has uncommitted or untracked files.');
    // assume-unchanged and skip-worktree hide changes from status
    if (lines(await git(dir, 'ls-files', '-v')).some((l) => /^[a-zS] /.test(l))) return no('Some files are marked so that git does not see their changes.');
    const main = (await maybe(root, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD')).trim().replace(/^origin\//, '');
    const mains = [];
    for (const name of main ? [main] : ['main', 'master']) if ((await maybe(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`)).trim()) mains.push(`refs/heads/${name}`);
    if (Number(await git(dir, 'rev-list', '--count', 'HEAD', '--not', '--remotes', ...mains, '--'))) return no('It has commits that are neither pushed nor in the main branch.');
    if (!panes) return no('Homebot cannot find out whether a terminal is using it.');
    const real = realOf(dir);
    if (panes.some((p) => `${realOf(p.pane_current_path)}/`.startsWith(`${real}/`))) return no('A terminal is in it.');
    const ignored = (await git(dir, 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory')).split('\0').filter(Boolean);
    if (ignored.length > MAX_IGNORED) return no('It has too many ignored files to list.');
    return { why: '', ignored };
  } catch (e) { return no(`Homebot could not check it: ${e.message.slice(0, 300)}`); }
}

const terminalsNow = () => listPanes().catch(() => null);
// in KB from du, under a time limit: no size rather than a long wait
const sizeOf = (dir) => exec('du', ['-sk', '--', dir], { timeout: 10_000 }).then((out) => parseInt(out, 10) * 1024, () => null);

export async function worktrees(cwd) {
  const { root, all, own } = await made(cwd), panes = own.length ? await terminalsNow() : [];
  return Promise.all(own.map(async (t) => ({ dir: t.dir, branch: t.branch, size: await sizeOf(t.dir), ...await check(root, t, all, panes) })));
}

// `shown`: the ignored files you were told about. Everything is checked again; never forced; the branch stays
export function removeWorktree(cwd, dir, shown) {
  const work = async () => {
    const { root, all, own } = await made(cwd), tree = own.find((t) => t.dir === dir);
    if (!tree) throw fail(404, 'That is not a worktree Homebot made for this project.');
    const { why, ignored } = await check(root, tree, all, await terminalsNow());
    if (why) throw fail(409, why);
    if (JSON.stringify(ignored) !== JSON.stringify(shown)) throw fail(409, 'The ignored files in it changed. Look again, then remove.');
    try { await slow(root, 'worktree', 'remove', '--', dir); } catch (e) { throw refused(e); }
  };
  // in turn with the joins and closes of its own parts, and for a sub-ticket's with its parent's
  const parent = String(dir).replace(/--\d+$/, '');
  return parent === dir ? inTurn(dir, work) : inTurn(parent, () => inTurn(dir, work));
}
