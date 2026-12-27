// A new worktree is set up as its project says (Edit project): chosen ignored files are copied from the project's folder,
// then a command runs once in the new one. Both are kept by Homebot, never read from the repository.
import fs from 'node:fs';
import path from 'node:path';
import { runTests } from './branch-check.js';
import { fail } from './check.js';
import { inRepo } from './git.js';

const MAX_BYTES = 1_000_000_000;
const MARK = 'homebot-setup'; // in the worktree's own git folder, so it goes when the worktree does

// the listed paths, one a line, as they are used
export const pathsOf = (text) => String(text || '').split('\n').map((l) => l.trim()).filter(Boolean)
  .map((l) => (l.startsWith('/') ? l : l.split('/').filter((part) => part && part !== '.').join('/') || '.'));

// why a listed path is refused, or ''. Also asked when the project is saved
export function pathProblem(text) {
  for (const p of pathsOf(text)) {
    const parts = p.split('/');
    const why = p.startsWith('/') || p.startsWith('~') ? 'give it from the project’s folder, not as an absolute path'
      : p === '.' ? 'it is the whole project'
        : parts.includes('..') ? '“..” is not allowed'
          : parts.some((x) => x.toLowerCase() === '.git') ? 'nothing in .git can be copied'
            : /[*?\0]/.test(p) || p.startsWith(':') ? 'wildcards are not allowed, name each file or folder' : '';
    if (why) return `Files to copy, ${p}: ${why}.`;
  }
  return '';
}

// what is at root/rel, not following links: null when nothing is there; a link anywhere on the way is refused
async function at(root, rel) {
  let full = root, info = null;
  for (const part of rel.split('/').filter(Boolean)) {
    full = path.join(full, part);
    try { info = await fs.promises.lstat(full); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; }
    if (info.isSymbolicLink()) throw fail(400, `${rel} is a link, or passes through one, so it is not copied.`);
  }
  return info;
}

// every file and folder under one listed path; links, and anything that is neither, stay behind
async function walk(from, to, info, out, signal) {
  if (signal?.aborted) throw fail(409, 'Stopped.');
  if (info.isFile()) { out.bytes += info.size; if (out.bytes > MAX_BYTES) throw fail(400, 'The files to copy are over 1 GB together. List fewer, or fetch them with the setup command.'); }
  out.list.push({ from, to, info });
  if (!info.isDirectory()) return;
  for (const name of await fs.promises.readdir(from)) {
    if (name.toLowerCase() === '.git') continue;
    const child = path.join(from, name), found = await fs.promises.lstat(child);
    if (found.isFile() || found.isDirectory()) await walk(child, path.join(to, name), found, out, signal);
  }
}

async function copy(from, dir, rels, signal) {
  const prefix = (await inRepo(from, 'rev-parse', '--show-prefix')).trim(); // the project may be a folder inside its repository
  const ignored = (cwd, p) => inRepo(cwd, 'check-ignore', '-q', '--', p).then(() => true, () => false);
  const missing = [], out = { bytes: 0, list: [] };
  // every path is looked at before anything is copied
  for (const rel of rels) {
    const info = await at(from, rel);
    if (!info) { missing.push(rel); continue; }
    if (!info.isFile() && !info.isDirectory()) throw fail(400, `${rel} is not a file or a folder.`);
    if ((await inRepo(from, '--literal-pathspecs', 'ls-files', '-z', '--', rel))) throw fail(400, `git tracks ${rel}, so the new folder has it already. Only files git ignores are copied.`);
    if (!(await ignored(from, rel))) throw fail(400, `git does not ignore ${rel}. Only ignored files are copied, so that they are never committed.`);
    const there = prefix + rel;
    await at(dir, there); // the branch may have a link where the copy would go
    if (!(await ignored(dir, info.isDirectory() ? `${there}/` : there))) throw fail(400, `This branch does not ignore ${rel}, so it is not copied there.`);
    await walk(path.join(from, rel), there, info, out, signal);
  }
  const made = [];
  for (const { from: source, to, info } of out.list) {
    if (signal?.aborted) throw fail(409, 'Stopped.');
    let has;
    try { has = await at(dir, to); } catch { continue; } // the branch has a link there
    const target = path.join(dir, to);
    if (info.isDirectory()) {
      if (!has && await fs.promises.mkdir(target, { recursive: true })) made.push([target, info.mode]);
      continue;
    }
    if (has) continue; // never over a file the branch has
    try {
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.copyFile(source, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      await fs.promises.chmod(target, info.mode);
    } catch (e) { if (!['EEXIST', 'ENOTDIR'].includes(e.code)) throw e; }
  }
  for (const [target, mode] of made.reverse()) await fs.promises.chmod(target, mode); // last, or a read-only folder could not be filled
  if (!missing.length) return '';
  return missing.length === rels.length ? `None of the files to copy are in the project’s folder (${from}).` : `Not in the project’s folder, so not copied: ${missing.join(', ')}.`;
}

// from: the project's folder; dir: the new worktree. { ok, text }: what to tell, such as files that were not there.
// drop: a failed worktree nobody has worked in is taken away again, never by force
export async function setUp(from, dir, { copy: files = '', command = '', drop = false, ms } = {}, { signal } = {}) {
  let note = '';
  try {
    // only a worktree of the project's own repository gets the project's files
    const common = async (cwd) => fs.realpathSync((await inRepo(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')).trim());
    if (await common(from) !== await common(dir)) return { ok: true, text: '' };
    const mark = path.resolve(dir, (await inRepo(dir, 'rev-parse', '--git-path', MARK)).trim());
    if (fs.existsSync(mark)) return { ok: true, text: '' };
    const bad = pathProblem(files);
    if (bad) throw fail(400, bad);
    const rels = pathsOf(files);
    if (rels.length) note = await copy(from, dir, rels, signal);
    if (command) {
      const r = await runTests(command, dir, { signal, ms });
      if (!r.passed) throw fail(422, `The setup command (${command}) ${r.timedOut ? 'did not finish in time' : 'failed'}. The end of its output:\n\n${r.output.replace(/^/gm, '    ') || '    (nothing)'}`);
    }
    fs.writeFileSync(mark, '');
    return { ok: true, text: note };
  } catch (e) {
    if (drop) {
      const branch = (await inRepo(dir, 'symbolic-ref', '--quiet', '--short', 'HEAD').catch(() => '')).trim();
      await inRepo(from, 'worktree', 'remove', '--', dir).then(() => branch && inRepo(from, 'branch', '-d', branch)).catch((x) => console.error(`${dir} stays: ${x.message}`));
    }
    return { ok: false, text: [`The new folder could not be set up. ${e.message}`, note].filter(Boolean).join('\n\n').slice(-20_000) };
  }
}
