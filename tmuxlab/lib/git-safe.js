// How Homebot runs git in a folder: nothing that repository's own config names is run. The agent service uses it too.
// Settings from your own (global or system) config stay as they are.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const run = (cwd, args, env) => new Promise((resolve, reject) => {
  execFile('git', ['-C', cwd, ...args], { env, maxBuffer: 4_000_000, timeout: 15_000 }, (e, out) => (e ? reject(e) : resolve(out)));
});

const ALWAYS = [['core.fsmonitor', 'false'], ['core.hooksPath', '/dev/null'], ['protocol.ext.allow', 'never'],
  ['log.showSignature', 'false'], ['submodule.recurse', 'false'], ['diff.ignoreSubmodules', 'dirty'], ['gc.auto', '0'], ['maintenance.auto', 'false']];
const PROGRAMS = { 'core.sshcommand': 'ssh', 'core.askpass': '', 'core.alternaterefscommand': 'true', 'gpg.program': 'gpg', 'gpg.openpgp.program': 'gpg',
  'gpg.x509.program': 'gpgsm', 'gpg.ssh.program': 'ssh-keygen', 'gpg.ssh.defaultkeycommand': 'true' };

// settings that decide where a connection goes and how it is checked
const TRANSPORT = /^http\.(.*\.)?(proxy.*|ssl.*|pinnedpubkey|curloptresolve|savecookies)$|^remote\..*\.proxy(authmethod)?$/;
const INCLUDE = /^include(if\..*)?\.path$/;

const entries = (text) => text.split('\0').filter(Boolean).map((e) => {
  const at = e.indexOf('\n');
  return at < 0 ? [e, 'true'] : [e.slice(0, at), e.slice(at + 1)];
});

// Every setting a repository's own files hold. `git config --list` shows what applies here and now; an include can depend
// on the branch or the worktree, and each worktree may have its own file, so those are read whatever their condition.
export async function ownKeys(cwd, env, listed) {
  listed ??= await scoped(cwd, env);
  const keys = new Set(listed.filter(([scope]) => scope === 'local' || scope === 'worktree').map(([, key]) => key));
  if (![...keys].some((k) => INCLUDE.test(k) || k === 'extensions.worktreeconfig')) return keys;
  const common = path.resolve(cwd, (await run(cwd, ['rev-parse', '--git-common-dir'], env)).trim());
  const trees = path.join(common, 'worktrees');
  const files = ['config', 'config.worktree'].map((f) => path.join(common, f))
    .concat((fs.existsSync(trees) ? fs.readdirSync(trees) : []).map((d) => path.join(trees, d, 'config.worktree')));
  const seen = new Set();
  for (const file of files) { // grows while it is walked
    if (seen.has(file) || !fs.existsSync(file)) continue;
    if (seen.add(file).size > 100) throw new Error(`this repository's git config includes too many files`);
    for (const [key, value] of entries(await run(cwd, ['config', '--file', file, '--list', '-z'], env))) {
      keys.add(key);
      if (INCLUDE.test(key)) files.push(path.resolve(path.dirname(file), value.replace(/^~(?=\/)/, env.HOME || os.homedir())));
    }
  }
  return keys;
}

async function scoped(cwd, env) {
  const parts = (await run(cwd, ['config', '--list', '--show-scope', '-z'], env)).split('\0'), out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) out.push([parts[i], ...entries(parts[i + 1])[0]]);
  return out;
}

async function overrides(cwd, env) {
  const listed = await scoped(cwd, env), yours = new Map(), helpers = [];
  for (const [scope, key, value] of listed) {
    if (scope === 'local' || scope === 'worktree') continue;
    yours.set(key, value); if (/^credential\.(.*\.)?helper$/.test(key)) helpers.push([key, value]);
  }
  const own = await ownKeys(cwd, env, listed);
  const set = [...ALWAYS];
  let credentials = false;
  for (const key of own) {
    const back = (fallback) => set.push([key, yours.get(key) ?? fallback]);
    let m;
    if (Object.hasOwn(PROGRAMS, key)) back(PROGRAMS[key]);
    else if (/^filter\..*\.(clean|smudge|process)$/.test(key)) back(''); // empty switches the filter off
    else if (/^merge\..*\.driver$/.test(key)) back('git merge-file --marker-size=%L %A %O %B'); // git's own text merge
    else if (/^remote\..*\.vcs$/.test(key)) back('');
    else if ((m = key.match(/^(hook\..*)\.command$/))) set.push([`${m[1]}.enabled`, 'false']);
    else if (key === 'core.gitproxy') set.push(['protocol.git.allow', 'never']); // the first value wins, so it cannot be overridden
    else if (/^credential\.(.*\.)?helper$/.test(key)) credentials = true;
  }
  if (credentials) set.push(['credential.helper', ''], ...helpers); // empty clears the list, then yours again
  return { set, own: [...own] };
}

// the environment alone, for programs that run git themselves (gh)
export async function gitEnv(cwd, env = process.env) {
  const { set, own } = await overrides(cwd, env);
  const from = Number(env.GIT_CONFIG_COUNT) || 0;
  const out = { ...env, GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', GIT_PAGER: 'cat', GIT_CONFIG_COUNT: String(from + set.length) };
  set.forEach(([key, value], i) => { out[`GIT_CONFIG_KEY_${from + i}`] = key; out[`GIT_CONFIG_VALUE_${from + i}`] = value; });
  // reading must not fetch missing objects through a program or connection the repository chose
  if (own.some((k) => TRANSPORT.test(k) || /^remote\..*\.(uploadpack|vcs)$/.test(k))) out.GIT_NO_LAZY_FETCH = '1';
  return out;
}

const DIFFS = ['--no-ext-diff', '--no-textconv'];
const FLAGS = {
  status: ['--ignore-submodules=dirty'],
  diff: [...DIFFS, '--ignore-submodules=dirty'],
  show: DIFFS,
  log: DIFFS,
  fetch: ['--upload-pack=git-upload-pack', '--no-recurse-submodules'],
  pull: ['--upload-pack=git-upload-pack', '--no-recurse-submodules'],
};
// a repository on this machine: git would run that one's hooks too, and our settings do not carry over to it
const HERE = "--receive-pack=git -c core.hooksPath=/dev/null -c core.alternateRefsCommand=true -c receive.autogc=false -c receive.denyCurrentBranch=refuse receive-pack";
const isLocal = (url) => url.startsWith('file://') || (!/^[\w+.-]+:\/\//.test(url) && !/^[^/]+:/.test(url));

const NETWORK = ['fetch', 'pull', 'push', 'ls-remote'];
const refuse = (why) => Object.assign(new Error(why), { code: 400 });

// a push runs hooks in the repository it goes to; ones named in that config cannot be switched off from here
async function checkTarget(cwd, url, env) {
  const top = (await run(cwd, ['rev-parse', '--show-toplevel'], env).catch(() => cwd)).trim();
  const at = url.startsWith('file://') ? decodeURIComponent(url.slice(7)) : url.replace(/^~(?=\/)/, env.HOME || os.homedir());
  for (const suffix of ['', '/.git', '.git', '.git/.git']) {
    const dir = path.resolve(top, at) + suffix;
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
    const keys = await ownKeys(dir, env).catch(() => new Set()); // not a repository: git will not push there
    const hook = [...keys].find((k) => /^hook\..*\.command$/.test(k));
    if (hook) throw refuse(`the repository pushed to names a hook in its own config (${hook}), which is not run from here: use a terminal`);
  }
}

// { args, env } to run `git -C cwd ...args` with
export async function safeGit(cwd, args, env = process.env) {
  const safe = await gitEnv(cwd, env);
  let at = 0;
  while (args[at] === '-c') at += 2;
  const command = args[at], rest = args.slice(at + 1);
  let flags = FLAGS[command] || [];
  if (NETWORK.includes(command)) {
    const key = [...await ownKeys(cwd, env)].find((k) => TRANSPORT.test(k));
    if (key) throw refuse(`this repository's own git config changes how connections are made (${key}): use a terminal, or set it in your own config`);
  }
  if (command === 'push') {
    const to = rest.find((a) => !a.startsWith('-')) || 'origin';
    const urls = (await run(cwd, ['remote', 'get-url', '--push', '--all', '--', to], safe).catch(() => to)).split('\n').filter(Boolean);
    for (const url of urls.filter(isLocal)) await checkTarget(cwd, url, safe);
    flags = [urls.some(isLocal) ? HERE : '--receive-pack=git-receive-pack', '--no-recurse-submodules'];
  }
  return { args: [...args.slice(0, at + 1), ...flags, ...rest], env: safe };
}
