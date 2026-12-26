// A tmux terminal the agent and you share: the agent types into it, you can type in it too (a password, say),
// and the agent reads the screen. Anything typed by you stays in the terminal; it never passes through the chat.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { environ } from './check.js';

const exec = promisify(execFile);
const SOCK = process.env.TMUXLAB_SOCKET ? ['-L', process.env.TMUXLAB_SOCKET] : [];
const tmux = async (...args) => (await exec('tmux', [...SOCK, ...args], { maxBuffer: 8 << 20, env: environ() })).stdout;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const WAITING = /(password|passphrase)[^\n]*:\s*$/i; // the screen ends in a prompt for a secret
// always shown to you first, whatever the permissions. Quotes and backslashes are dropped first, and a path may lead to it.
// shortcut: a hint, not a shell parser (a variable or an alias gets past it); only asking about every command would be sure
const ROOT = /(^|[\s;&|(){}`<>=/$])(sudo|su|doas)(?![\w./-])/;
export const NEEDS_YOU = { test: (command) => ROOT.test(command.replace(/["'\\]/g, '')) };

async function ensure(name, cwd) {
  try { await tmux('has-session', '-t', `=${name}`); }
  catch { await tmux('new-session', '-d', '-s', name, '-c', cwd.replaceAll('#', '##'), /* -c is read as a tmux format */ '-x', '200', '-y', '50'); }
}

export async function screen(name, lines = 60) {
  const out = (await tmux('capture-pane', '-p', '-J', '-t', `=${name}:`, '-S', `-${lines}`)).trimEnd();
  return out.length > 4000 ? `… (cut)\n${out.slice(-4000)}` : out;
}

// types the command, then waits until it ends, asks for a secret, or `ms` is up
export async function run(name, cwd, command, ms = 60_000) {
  await ensure(name, cwd);
  const tag = Math.random().toString(36).slice(2, 10);
  await tmux('send-keys', '-t', `=${name}:`, '-l', `${command}; echo "[hb-${tag} exit $?]"\n`);
  const done = new RegExp(`^\\[hb-${tag} exit (\\d+)\\]$`, 'm');
  for (const end = Date.now() + ms; ; await sleep(300)) {
    const text = await screen(name);
    const m = text.match(done);
    if (m) return { status: 'done', exit: Number(m[1]), screen: text.slice(0, m.index).trimEnd() };
    if (WAITING.test(text)) return { status: 'waiting', screen: text };
    if (Date.now() > end) return { status: 'running', screen: text };
  }
}

// `!command`: run once in a folder and hand back what it printed
export function shell(command, cwd, ms = 60_000) {
  return new Promise((resolve) => {
    const child = spawn('bash', ['-lc', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: environ() });
    let output = '', over = false;
    const add = (d) => { if (output.length < 20_000) output += d; };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const timer = setTimeout(() => { over = true; child.kill('SIGKILL'); }, ms);
    child.on('close', (code) => { clearTimeout(timer); resolve({ output: output.trimEnd(), exit: over ? null : code, timedOut: over }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ output: e.message, exit: 1, timedOut: false }); });
  });
}
