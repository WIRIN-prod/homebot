// Claude's auto memory for a folder: the markdown files Claude Code keeps in ~/.claude/projects/<folder>/memory, read-only.
import fs from 'node:fs';
import path from 'node:path';

const LIMIT = 256 * 1024;

// shortcut: Claude Code hashes paths over 200 chars; those folders won't be found, fix if anyone has one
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

async function optional(label, file) {
  try { return [{ label, path: file, body: (await readText(file)).text }]; } catch { return []; }
}

export async function readMemory(home, cwd) {
  const folder = memoryFolder(home, cwd);
  let entries = [];
  try { entries = await fs.promises.readdir(folder, { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const memories = [];
  for (const d of entries) {
    if (!d.isFile() || !d.name.endsWith('.md')) continue;
    try {
      const file = path.join(folder, d.name);
      const [{ text, cut }, st] = await Promise.all([readText(file), fs.promises.stat(file)]);
      memories.push({ file: d.name, ...parse(text), modified: st.mtimeMs, cut });
    } catch { /* vanished or unreadable: skip it */ }
  }
  memories.sort((a, b) => b.modified - a.modified);
  const instructions = [...await optional('Your CLAUDE.md', path.join(home, '.claude/CLAUDE.md')), ...await optional('Project CLAUDE.md', path.join(cwd, 'CLAUDE.md'))];
  return { folder, memories, instructions };
}
