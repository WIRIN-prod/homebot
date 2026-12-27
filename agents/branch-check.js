// What Homebot checks by itself before a ticket's branch is pushed: no secret in its commits, and the project's own tests.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { environ } from './check.js';
import { safeGit } from '../tmuxlab/lib/git-safe.js';

// each must stay linear on any text (hide() runs on everyone's): a lookahead looks a bounded way ahead
export const SECRETS = [
  ['a private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY/],
  ['an AWS access key', /\bAKIA(?![0-9A-Z]{9}EXAMPLE)[0-9A-Z]{16}\b/],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/],
  ['an Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['an OpenAI API key', /\bsk-(?!ant-)(?=[A-Za-z_-]{0,100}\d)[A-Za-z0-9_-]{32,}/],
  ['a Slack token', /\bxox[abprs]-(?=[A-Za-z-]{0,100}\d)[A-Za-z0-9-]{10,}/],
  ['a Google API key', /\bAIza[A-Za-z0-9_-]{35}/],
  ['a Stripe live key', /\b[rs]k_live_[A-Za-z0-9]{20,}/],
];
export const isEnv = (file) => /^\.env(\..+)?$/.test(path.basename(file)) && !/\.(example|sample|template|dist|defaults?|test)$/.test(file);
const MAX_FOUND = 20;
const TEST_MS = 15 * 60_000;
const TAIL = 6000; // of the tests' output, for whoever fixes them
const GIT_KEYS = /^(GH|GITHUB)_TOKEN$/; // for pushing the branch, not for its tests
export const OWN_ENV = /^(AGENTS_|ASK_|DATABASE_URL$|PREFECT_API_AUTH)/; // this service's own keys are not for a project's tests

// one git command, line by line, so a branch of any size can be read; the repository's own settings run no program
async function git(cwd, args, onLine = () => {}) {
  // the scan reads what a push would send, whatever the repository's own log and diff settings say
  const safe = await safeGit(cwd, ['-c', 'core.quotePath=false', '-c', 'log.showRoot=true', '-c', 'diff.relative=false', ...args], environ());
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', cwd, '--no-replace-objects', ...safe.args], { env: safe.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    // git ends lines with LF only; a lone CR or a Unicode separator is part of the line it is in
    let held = [];
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data) => {
      const [first, ...rest] = data.split('\n');
      held.push(first);
      for (const next of rest) { onLine(held.join('')); held = [next]; }
    });
    child.on('error', reject);
    child.on('close', (code) => { // after stdout has ended
      const last = held.join('');
      if (last) onLine(last);
      if (code) reject(new Error(err.trim() || `git ${args[0]} failed`)); else resolve();
    });
  });
}
const linesOf = async (cwd, ...args) => { const out = []; await git(cwd, args, (l) => out.push(l)); return out; };
const PATCH = ['--no-color', '--default-prefix', '--text', '--submodule=short']; // --text: a file git calls binary is read too

// what HEAD holds that was never pushed; without a remote, what no other branch has
async function unpublished(cwd) {
  const [origin] = await linesOf(cwd, 'for-each-ref', '--count=1', '--format=x', 'refs/remotes/origin');
  const [branch] = await linesOf(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
  return ['HEAD', '--not', ...(origin ? ['--remotes=origin'] : [`--exclude=${branch}`, '--branches'])];
}

// what pushing HEAD would publish for the first time, and what is not committed yet. Values are never repeated, only where they are.
export async function secretsIn(cwd) {
  const found = new Map();
  const add = (what, file, commit) => { if (found.size < MAX_FOUND) found.set(`${what} ${file}`, { what, file, commit }); };
  const reader = (commit = '') => {
    let file = '', isNew = false;
    return (line) => {
      if (line.startsWith('\0')) { commit = line.slice(1); return; }
      if (line.startsWith('--- ')) isNew = line === '--- /dev/null';
      else if (line.startsWith('+++ b/')) { file = line.slice(6).replace(/\t$/, ''); if (isNew && isEnv(file)) add('a file of secrets', file, commit); }
      if (line.startsWith('+') || line.startsWith(' +')) for (const [what, re] of SECRETS) if (re.test(line)) add(what, file, commit); // " +": a merge's own changes
    };
  };
  const range = await unpublished(cwd);
  await git(cwd, ['log', '-p', '--cc', '--encoding=none', ...PATCH, '--format=%x00%h', ...range], reader());
  let commit = '';
  await git(cwd, ['log', '--encoding=none', '--format=%x00%h%n%B', ...range], (line) => {
    if (line.startsWith('\0')) commit = line.slice(1);
    else for (const [what, re] of SECRETS) if (re.test(line)) add(what, 'the commit message', commit);
  });
  await git(cwd, ['diff', ...PATCH, 'HEAD'], reader('not committed yet'));
  for (const file of await linesOf(cwd, 'ls-files', '--others', '--exclude-standard')) {
    const full = path.join(cwd, file);
    let info; try { info = fs.lstatSync(full); } catch { continue; }
    if (!info.isFile()) continue;
    if (isEnv(file)) add('a file of secrets', file, 'not committed yet');
    if (info.size > 5_000_000) continue; // shortcut: a new, uncommitted file over 5 MB is not read, stream it when such files matter
    const text = fs.readFileSync(full, 'utf8');
    for (const [what, re] of SECRETS) if (re.test(text)) add(what, file, 'not committed yet');
  }
  return [...found.values()];
}

// the project's test command, in the branch's folder; the end of what it printed is what tells you why
export function runTests(command, cwd, { signal, ms = TEST_MS } = {}) {
  return new Promise((resolve) => {
    const env = { ...Object.fromEntries(Object.entries(environ()).filter(([k]) => !OWN_ENV.test(k) && !GIT_KEYS.test(k))), CI: '1' }; // CI: test runners that would watch for changes do one run
    const child = spawn('bash', ['-lc', command], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let output = '', over = false;
    const add = (d) => { output = (output + d).slice(-TAIL * 2); };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }; // the whole group: what the command started goes too
    const timer = setTimeout(() => { over = true; kill(); }, ms);
    signal?.addEventListener('abort', kill, { once: true });
    if (signal?.aborted) kill();
    const end = (passed) => { clearTimeout(timer); signal?.removeEventListener('abort', kill); resolve({ passed, timedOut: over, output: output.slice(-TAIL).trim() }); };
    child.on('exit', (code) => { kill(); setTimeout(() => end(!over && code === 0), 50); }); // a server the tests left behind would hold the pipes open
    child.on('error', (e) => { output = e.message; end(false); });
  });
}

// ok, and a few lines for the ticket. tested: what an earlier check returned, so the same commit is not tested twice.
export async function checkBranch(cwd, command = '', { signal, tested = '', ms } = {}) {
  const state = async () => {
    const [head] = await linesOf(cwd, 'rev-parse', 'HEAD');
    const [own] = await linesOf(cwd, 'rev-list', '--count', ...await unpublished(cwd));
    const status = await linesOf(cwd, 'status', '--porcelain');
    // tracked: what may not move under a check; files the tests leave behind may
    return { head, tracked: status.filter((l) => !l.startsWith('??')).join('\n'), changed: Number(own) > 0 || status.length > 0, key: status.length ? '' : `${head} ${command}` };
  };
  const before = await state();
  if (!before.changed) return { ok: true, text: 'Homebot checked the branch itself: nothing on it is new.', tested };
  const secrets = await secretsIn(cwd);
  const tests = !command || (before.key && before.key === tested) ? null : await runTests(command, cwd, { signal, ms });
  const after = await state();
  if (after.head !== before.head || after.tracked !== before.tracked) return { ok: false, broken: true, text: '**Homebot could not check the branch: a commit or a tracked file changed while it was being checked.** Continue checks it again.', tested: '' };
  const bad = [
    secrets.length && `It holds what looks like secrets:\n${secrets.map((s) => `- ${s.what} in \`${s.file}\` (${s.commit})`).join('\n')}\n\nTake them out of the commits as well as the files (amend or rebase: these commits have not been pushed), and read such values from the environment. A made-up value in a test must not look like a real one: put it together from parts.`,
    tests && !tests.passed && `\`${command}\` ${tests.timedOut ? 'did not finish in time' : 'failed'}. The end of its output:\n\n${tests.output.replace(/^/gm, '    ') || '    (nothing)'}`,
  ].filter(Boolean);
  if (bad.length) return { ok: false, text: `**Homebot checked the branch itself, and it is not ready.**\n\n${bad.join('\n\n')}`, tested: '' };
  return { ok: true, text: `Homebot checked the branch itself: no secrets found; ${command ? `\`${command}\` passed.` : 'no tests run, as the project has no test command.'}`, tested: command && after.key ? before.key : '' };
}
