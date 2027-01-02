// Claude's auto memory for a folder (the markdown files Claude Code keeps in ~/.claude/projects/<folder>/memory) and the rule
// files the agents read (CLAUDE.md, rules folders, AGENTS.md), yours and the project's. Read, and written only by name from this list.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { inside } from './check.js';

const LIMIT = 256 * 1024;
const NAME_RE = /^[\w][\w.-]{0,80}\.md$/;
const refuse = (status, message) => Object.assign(new Error(message), { status });

// shortcut: Claude Code hashes paths over 200 chars; those folders won't be found, fix if anyone has one
const CHANGED = 'Changed since you opened it. Nothing was saved.'; // app/ui/confirm.js looks for its first words
export const memoryFolder = (home, cwd) => path.join(home, '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), 'memory');

async function readText(file) {
  const h = await fs.promises.open(file, 'r');
  try {
    const { size } = await h.stat();
    const buf = Buffer.alloc(Math.min(size, LIMIT));
    const { bytesRead } = await h.read(buf, 0, buf.length, 0);
    return { text: buf.toString('utf8', 0, bytesRead), cut: size > LIMIT };
  } finally { await h.close(); }
}

// name, description and type from the frontmatter; type may sit under `metadata:`
function parse(text) {
  const meta = { name: '', description: '', type: '' };
  let body = text;
  if (text.startsWith('---\n')) {
    const end = text.indexOf('\n---', 4);
    if (end > 0) {
      for (const line of text.slice(4, end).split('\n')) {
        const m = line.match(/^\s*(name|description|type):\s*(.*)$/);
        if (m) meta[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, '$2');
      }
      body = text.slice(end + 4).replace(/^\r?\n/, '');
    }
  }
  if (!['user', 'feedback', 'project', 'reference'].includes(meta.type)) meta.type = '';
  return { ...meta, body };
}

const mdFiles = async (dir) => { try { return (await fs.promises.readdir(dir, { withFileTypes: true })).filter((d) => d.isFile() && NAME_RE.test(d.name)).map((d) => d.name).sort(); } catch { return []; } };

// every rule file there is, by id; the two CLAUDE.md files are listed even when missing, so they can be started
async function ruleFiles(home, cwd) {
  const out = [
    { id: 'global', label: 'Your CLAUDE.md', scope: 'Global', path: path.join(home, '.claude/CLAUDE.md'), always: true },
    { id: 'project', label: 'Project CLAUDE.md', scope: 'Project', path: path.join(cwd, 'CLAUDE.md'), always: true },
    { id: 'project-dot', label: '.claude/CLAUDE.md', scope: 'Project', path: path.join(cwd, '.claude/CLAUDE.md') },
    { id: 'local', label: 'CLAUDE.local.md (not committed)', scope: 'Project', path: path.join(cwd, 'CLAUDE.local.md') },
    { id: 'agents', label: 'AGENTS.md (all agents)', scope: 'Project', path: path.join(cwd, 'AGENTS.md') },
    { id: 'codex', label: 'Your AGENTS.md (Codex)', scope: 'Global', path: path.join(home, '.codex/AGENTS.md') },
    // shortcut: XDG_CONFIG_HOME is not looked at here; use it if a server sets one
    { id: 'opencode', label: 'Your AGENTS.md (OpenCode)', scope: 'Global', path: path.join(home, '.config/opencode/AGENTS.md'), always: true,
      note: 'Without this file, OpenCode reads your CLAUDE.md. In a project it reads CLAUDE.md where there is no AGENTS.md.' },
  ];
  for (const [scope, dir] of [['Global', path.join(home, '.claude/rules')], ['Project', path.join(cwd, '.claude/rules')]])
    for (const name of await mdFiles(dir)) out.push({ id: `rule:${scope.toLowerCase()}:${name}`, label: `rules/${name}`, scope, path: path.join(dir, name) });
  return out;
}

export async function readMemory(home, cwd) {
  const folder = memoryFolder(home, cwd);
  const memories = [];
  for (const name of await mdFiles(folder)) {
    try {
      const file = path.join(folder, name);
      const [{ text, cut }, st] = await Promise.all([readText(file), fs.promises.stat(file)]);
      memories.push({ file: name, ...parse(text), text, modified: st.mtimeMs, cut });
    } catch { /* vanished or unreadable: skip it */ }
  }
  memories.sort((a, b) => b.modified - a.modified);
  const instructions = [];
  for (const r of await ruleFiles(home, cwd)) {
    try { const { text, cut } = await readText(r.path); instructions.push({ id: r.id, label: r.label, scope: r.scope, path: r.path, note: r.note, body: text, cut, exists: true }); }
    catch { if (r.always) instructions.push({ id: r.id, label: r.label, scope: r.scope, path: r.path, note: r.note, body: '', exists: false }); }
  }
  return { folder, memories, instructions };
}

// writes or removes one file: a memory by file name (a new one too), or a rule file by id (rule:global|project:<name>.md starts a new rule); never through a link
// was: the text the change was made from; when the file says something else by now (an agent wrote it too) nothing is written
export async function writeMemory(home, cwd, { file, rule, body, was, remove = false }) {
  if (!remove && (typeof body !== 'string' || Buffer.byteLength(body) > LIMIT)) throw refuse(400, 'Write up to 256 KB.');
  let target;
  if (file != null) {
    if (!NAME_RE.test(String(file))) throw refuse(400, 'A memory file name uses letters, digits, dots, dashes and underscores, and ends in .md.');
    target = path.join(memoryFolder(home, cwd), String(file));
  } else {
    const known = (await ruleFiles(home, cwd)).find((x) => x.id === rule);
    const fresh = /^rule:(global|project):([\w][\w.-]{0,80}\.md)$/.exec(String(rule));
    if (!known && !fresh) throw refuse(404, 'No such rule file.');
    target = known ? known.path : path.join(fresh[1] === 'global' ? home : cwd, '.claude/rules', fresh[2]);
    // a repository can commit a linked folder; your own files may be linked where you like
    if ((known ? known.scope === 'Project' : fresh[1] === 'project') && !inside(cwd, path.dirname(target))) throw refuse(409, 'That folder is a link out of the project.');
  }
  try { if ((await fs.promises.lstat(target)).isSymbolicLink()) throw refuse(409, 'That file is a link; edit it where it points.'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (remove) { await fs.promises.rm(target, { force: true }); return; }
  if (typeof was === 'string' && await readText(target).then((r) => r.text, () => '') !== was) throw refuse(409, CHANGED);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.promises.writeFile(temp, body, { mode: file != null ? 0o600 : 0o644, flag: 'wx' }); // memory may hold secrets
    await fs.promises.rename(temp, target);
  } finally { await fs.promises.rm(temp, { force: true }); }
}
