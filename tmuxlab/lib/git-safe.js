// How Homebot runs git in a folder: nothing that repository's own config names is run. The agent service uses it too.
// Settings from your own (global or system) config stay as they are.
import { execFile } from 'node:child_process';

const run = (cwd, args, env) => new Promise((resolve, reject) => {
  execFile('git', ['-C', cwd, ...args], { env, maxBuffer: 4_000_000, timeout: 15_000 }, (e, out) => (e ? reject(e) : resolve(out)));
});

const ALWAYS = [['core.fsmonitor', 'false'], ['core.hooksPath', '/dev/null'], ['protocol.ext.allow', 'never'],
  ['log.showSignature', 'false'], ['submodule.recurse', 'false'], ['diff.ignoreSubmodules', 'dirty'], ['gc.auto', '0'], ['maintenance.auto', 'false']];
const PROGRAMS = { 'core.sshcommand': 'ssh', 'core.askpass': '', 'core.alternaterefscommand': 'true', 'gpg.program': 'gpg', 'gpg.openpgp.program': 'gpg',
  'gpg.x509.program': 'gpgsm', 'gpg.ssh.program': 'ssh-keygen', 'gpg.ssh.defaultkeycommand': 'true' };

async function overrides(cwd, env) {
  const parts = (await run(cwd, ['config', '--list', '--show-scope', '-z'], env)).split('\0');
  const own = [], yours = new Map(), helpers = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const at = parts[i + 1].indexOf('\n'), key = at < 0 ? parts[i + 1] : parts[i + 1].slice(0, at), value = at < 0 ? 'true' : parts[i + 1].slice(at + 1);
    if (parts[i] === 'local' || parts[i] === 'worktree') own.push(key);
    else { yours.set(key, value); if (/^credential\.(.*\.)?helper$/.test(key)) helpers.push([key, value]); }
  }
  const set = [...ALWAYS];
  let credentials = false;
  for (const key of new Set(own)) {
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
  return set;
}

// the environment alone, for programs that run git themselves (gh)
export async function gitEnv(cwd, env = process.env) {
  const set = await overrides(cwd, env);
  const from = Number(env.GIT_CONFIG_COUNT) || 0;
  const out = { ...env, GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', GIT_PAGER: 'cat', GIT_CONFIG_COUNT: String(from + set.length) };
  set.forEach(([key, value], i) => { out[`GIT_CONFIG_KEY_${from + i}`] = key; out[`GIT_CONFIG_VALUE_${from + i}`] = value; });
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

// { args, env } to run `git -C cwd ...args` with
export async function safeGit(cwd, args, env = process.env) {
  const safe = await gitEnv(cwd, env);
  let at = 0;
  while (args[at] === '-c') at += 2;
  const command = args[at], rest = args.slice(at + 1);
  let flags = FLAGS[command] || [];
  if (command === 'push') {
    const to = rest.find((a) => !a.startsWith('-')) || 'origin';
    const urls = (await run(cwd, ['remote', 'get-url', '--push', '--all', '--', to], safe).catch(() => to)).split('\n').filter(Boolean);
    flags = [urls.some(isLocal) ? HERE : '--receive-pack=git-receive-pack', '--no-recurse-submodules'];
  }
  return { args: [...args.slice(0, at + 1), ...flags, ...rest], env: safe };
}
