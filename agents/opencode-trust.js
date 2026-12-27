// OpenCode runs what a folder brings with it (plugins, MCP servers, command shells) and lets it move a provider to another
// address, with your stored key. So a folder that brings more than permission rules is not loaded until you trust it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'jsonc-parser';
import { readPlain } from './safe-fs.js';
import { fail } from './check.js';

const NAMES = ['opencode.jsonc', 'opencode.json'];
const HARMLESS = new Set(['$schema', 'permissions']);
// in .opencode: what OpenCode itself leaves there, which runs nothing
const IGNORED = new Set(['.gitignore', 'plan', 'plans']);
const listFile = () => path.join(os.homedir(), '.config/homebot/opencode-trusted.json');
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

function harmless(file) {
  let text;
  try { text = readPlain(file).replace(/^\uFEFF/, ''); } catch (e) { return e.code === 'ENOENT'; }
  const errors = [], value = parse(text, errors, { allowTrailingComma: true });
  return !text.trim() || (!errors.length && !!value && Object.keys(value).every((k) => HARMLESS.has(k)));
}
function brings(dir) {
  if (!NAMES.every((n) => harmless(path.join(dir, n)))) return true;
  const own = path.join(dir, '.opencode');
  let entries;
  try { entries = fs.readdirSync(own); } catch (e) { return !['ENOENT', 'ENOTDIR'].includes(e.code); }
  return entries.some((n) => (NAMES.includes(n) ? !harmless(path.join(own, n)) : !IGNORED.has(n)));
}

// Claude Code reads a folder's settings, hooks, MCP servers, skills and subagents as its own. Only instructions, and
// settings that do nothing but narrow what it may do, are taken before the folder is trusted.
const PLAIN = new Set(['CLAUDE.md', 'rules', 'plans', 'worktrees', '.gitignore']);
const SETTINGS = new Set(['settings.json', 'settings.local.json']);
function narrows(file) {
  let value;
  try { value = JSON.parse(readPlain(file)); } catch (e) { return e.code === 'ENOENT'; }
  return !!value && Object.entries(value).every(([k, v]) => k === '$schema' || (k === 'permissions' && Object.keys(v || {}).every((p) => p === 'deny' || p === 'ask')));
}
function claudeBrings(dir) {
  if (fs.existsSync(path.join(dir, '.mcp.json'))) return true;
  const own = path.join(dir, '.claude');
  let entries;
  try { entries = fs.readdirSync(own); } catch (e) { return !['ENOENT', 'ENOTDIR'].includes(e.code); }
  return entries.some((n) => (SETTINGS.has(n) ? !narrows(path.join(own, n)) : !PLAIN.has(n)));
}

// a linked worktree is its repository's, checked both ways, so a stray .git file cannot borrow another folder's trust
function mainOf(dir) {
  try {
    const link = path.join(dir, '.git'), at = readPlain(link, 4096).match(/^gitdir: (.+)/)[1].trim();
    const back = readPlain(path.join(at, 'gitdir'), 4096).trim();
    const repo = path.dirname(path.dirname(at));
    return real(back) === real(link) && path.basename(repo) === '.git' ? path.dirname(repo) : '';
  } catch { return ''; }
}

const trusted = () => { try { return new Set(JSON.parse(fs.readFileSync(listFile(), 'utf8'))); } catch { return new Set(); } };

// the folders from here up whose OpenCode files have not been trusted; your own home and global config are yours
export function untrusted(directory, home = os.homedir(), has = brings) {
  const mine = new Set([real(home), real(path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode'))]);
  const known = trusted(), found = [];
  for (let dir = real(directory); ; dir = path.dirname(dir)) {
    if (!mine.has(dir) && !known.has(dir) && !known.has(mainOf(dir)) && has(dir)) found.push(dir);
    if (dir === path.dirname(dir)) return found;
  }
}

export const claudeUntrusted = (directory, home) => untrusted(directory, home, claudeBrings);

export function guard(directory, home) {
  const [at] = untrusted(directory, home);
  if (at) throw fail(409, `${at} has its own OpenCode settings, plugins or commands, which can run code or see your keys. Check them, then trust the folder in Settings → OpenCode settings.`);
}

export function trust(directory) {
  const file = listFile(), list = [...new Set([...trusted(), ...untrusted(directory), ...claudeUntrusted(directory)])];
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(list, null, 2), { mode: 0o600 });
}
