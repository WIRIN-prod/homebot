// Uploads for the agents to read, and what is in a session's folder.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { safeGit } from '../tmuxlab/lib/git-safe.js';
import { fail } from './check.js';

export function saveUpload(dir, name, data) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const safe = path.basename(String(name)).replace(/[^\w.-]+/g, '_').replace(/\.{2,}/g, '.').replace(/^\.+/, '').slice(-80) || 'file';
  const file = path.join(dir, `${crypto.randomBytes(4).toString('hex')}-${safe}`);
  fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
  return file;
}

// only files that really sit in the upload folder may be attached
export function uploaded(dir, files = []) {
  const ok = Array.isArray(files) && files.length <= 20 && files.every((f) => {
    try { return typeof f === 'string' && path.dirname(f) === dir && path.dirname(fs.realpathSync(f)) === fs.realpathSync(dir) && fs.statSync(f).isFile(); } catch { return false; }
  });
  if (!ok) throw fail(400, 'Attach the file again.');
  return files;
}

// a repository's own settings must not make reading it run a program
const git = async (cwd, ...args) => {
  const safe = await safeGit(cwd, ['-c', 'core.quotePath=false', ...args]).catch(() => null);
  return safe && new Promise((resolve) => execFile('git', ['-C', cwd, ...safe.args], { env: safe.env, maxBuffer: 16_000_000, timeout: 10_000 }, (error, out) => resolve(error ? null : out)));
};

const SKIP = new Set(['.git', 'node_modules', '.next', '.venv', '__pycache__']);
function walk(root, limit = 5000) {
  const found = [], queue = [''];
  while (queue.length && found.length < limit) {
    const at = queue.shift();
    let entries = [];
    try { entries = fs.readdirSync(path.join(root, at), { withFileTypes: true }); } catch {}
    for (const e of entries) {
      const name = at ? `${at}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP.has(e.name) && name.split('/').length < 6) queue.push(name); } else if (e.isFile()) found.push(name);
    }
  }
  return found;
}

export async function findFiles(cwd, query) {
  const listed = await git(cwd, 'ls-files', '-z', '--cached', '--others', '--exclude-standard');
  const all = listed === null ? walk(cwd) : listed.split('\0').filter(Boolean);
  const q = query.toLowerCase();
  return all.filter((f) => f.toLowerCase().includes(q)).sort((a, b) => a.length - b.length || a.localeCompare(b)).slice(0, 20);
}

export async function changes(cwd) {
  const status = await git(cwd, 'status', '--short');
  if (status === null) return { repo: false, status: '', diff: '' };
  const diff = await git(cwd, 'diff', '--no-color', 'HEAD', '--') ?? await git(cwd, 'diff', '--no-color', '--') ?? ''; // no commit yet
  return { repo: true, status: status.slice(0, 20_000), diff: diff.length > 200_000 ? `${diff.slice(0, 200_000)}\n… (cut)` : diff };
}
