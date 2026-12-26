// The file library: what `/api/files`, `raw`, `asset`, `page`, `read` and `search` show of one folder: this server's
// library for the host workspace, or a workspace's home, read there by its runner. `library` says what was found (which
// a workspace may be lying about), and `reply` writes the answer and its headers, always in the service.
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { offline, pagePolicy, selfContained } from './page.js';

export const EXTENSIONS = new Set([
  '.md', '.mdx', '.mdoc', '.txt', '.rst', '.adoc', '.markdown',
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts',
  '.py', '.go', '.rs', '.java', '.kt', '.kts', '.c', '.h', '.cc', '.cpp', '.hpp',
  '.cs', '.php', '.rb', '.swift', '.sh', '.bash', '.zsh', '.fish', '.ps1',
  '.html', '.htm', '.css', '.scss', '.sass', '.less', '.json', '.jsonc', '.json5',
  '.yaml', '.yml', '.toml', '.xml', '.sql', '.graphql', '.gql', '.proto',
  '.dockerfile', '.makefile', '.ini', '.conf', '.properties', '.env.example', '.csv', '.tsv',
  '.vue', '.svelte', '.astro', '.ipynb', '.diff', '.patch', '.log',
]);
export const PLAIN_NAMES = new Set([
  'README', 'LICENSE', 'NOTICE', 'Dockerfile', 'Makefile', 'Containerfile',
  'Procfile', 'Justfile', 'Gemfile', 'Rakefile', 'Brewfile', 'Taskfile',
  '.gitignore', '.dockerignore', '.editorconfig', '.npmrc', '.nvmrc', '.env', '.env.local', '.env.development', '.env.production', '.env.example',
]);
export const IMAGE_TYPES = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.svg', 'image/svg+xml'],
  ['.avif', 'image/avif'], ['.ico', 'image/x-icon'], ['.bmp', 'image/bmp'],
]);
export const OMIT_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', 'coverage', '.cache', '.turbo']);

// HTML and SVG can run script when opened directly, which would then act as the signed-in user
export function sandboxHeaders(extension) {
  return ['.html', '.htm', '.svg'].includes(extension)
    ? { 'content-security-policy': "sandbox; default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'" } : {};
}

export function isReadableText(name) {
  return EXTENSIONS.has(path.extname(name).toLowerCase()) || PLAIN_NAMES.has(path.basename(name));
}

// Extra care when the folder is the whole server (DOCS_DIR=/).
const NEVER = new Set(['proc', 'sys', 'dev']); // live kernel and process data, not files
const NOISE = new Set([...NEVER, 'run', 'usr', 'var', 'snap', 'boot', 'lib', 'lib32', 'lib64', 'lost+found']);
export const blockedPath = (whole, relative) => whole && NEVER.has(relative.split('/')[0]);
export const skipInSearch = (whole, parent, name) => whole && !parent && NOISE.has(name);

const TYPES = new Map([
  ...IMAGE_TYPES,
  ['.pdf', 'application/pdf'], ['.mp4', 'video/mp4'], ['.m4v', 'video/mp4'], ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'], ['.ogv', 'video/ogg'], ['.mp3', 'audio/mpeg'], ['.m4a', 'audio/mp4'],
  ['.wav', 'audio/wav'], ['.ogg', 'audio/ogg'], ['.oga', 'audio/ogg'], ['.flac', 'audio/flac'],
  ['.aac', 'audio/aac'], ['.opus', 'audio/ogg'], ['.html', 'text/html; charset=utf-8'], ['.htm', 'text/html; charset=utf-8'],
  ['.csv', 'text/csv; charset=utf-8'], ['.tsv', 'text/tab-separated-values; charset=utf-8'],
]);
const MAX_READ = 2 * 1024 * 1024;
const refuse = (status, error) => ({ status, error });

export function cleanRelative(input = '') {
  const value = input.replaceAll('\\', '/').replace(/^\/+/, '');
  const normalized = path.posix.normalize(value || '.');
  if (normalized === '..' || normalized.startsWith('../')) throw Object.assign(new Error('Path is outside the library'), { status: 403 });
  return normalized === '.' ? '' : normalized;
}

async function resolveInside(folder, input = '') {
  const relative = cleanRelative(input);
  const root = await fs.realpath(folder), under = root.endsWith(path.sep) ? root : root + path.sep;
  const target = path.resolve(root, relative || '.');
  if (target !== root && !target.startsWith(under)) throw Object.assign(new Error('Path is outside the library'), { status: 403 });
  const real = await fs.realpath(target);
  if (real !== root && !real.startsWith(under)) throw Object.assign(new Error('Symlinks outside the library are not served'), { status: 403 });
  const whole = root === '/';
  if (blockedPath(whole, relative) || blockedPath(whole, path.relative(root, real))) throw Object.assign(new Error('System folders are not shown'), { status: 403 });
  return { root, target: real, relative };
}

export function classify(name, isDirectory) {
  if (isDirectory) return 'folder';
  if (IMAGE_TYPES.has(path.extname(name).toLowerCase())) return 'image';
  const extension = path.extname(name).toLowerCase();
  if (['.md', '.mdx', '.mdoc', '.markdown', '.rst', '.adoc'].includes(extension) || ['README', 'README.md'].includes(name.toUpperCase())) return 'markdown';
  if (isReadableText(name)) return 'code';
  return 'file';
}

const KINDS = {
  async files(folder, { path: at = '', hidden }) {
    const { target, relative } = await resolveInside(folder, at);
    if (!(await fs.stat(target)).isDirectory()) return refuse(400, 'That path is not a folder.');
    const entries = [];
    for (const child of await fs.readdir(target, { withFileTypes: true })) {
      if (hidden !== 'true' && child.name.startsWith('.')) continue;
      if (child.isDirectory() && OMIT_DIRS.has(child.name)) continue;
      if (!child.isDirectory() && !child.isFile()) continue;
      // a folder that cannot be read still gets listed, just without its date
      const stat = await fs.stat(path.join(target, child.name)).catch((e) => { if (child.isDirectory()) return null; throw e; });
      entries.push({ name: child.name, path: path.posix.join(relative, child.name), kind: classify(child.name, child.isDirectory()),
        size: child.isDirectory() ? null : stat.size, modified: stat?.mtime.toISOString() ?? null });
    }
    entries.sort((a, b) => {
      if (a.kind === 'folder' && b.kind !== 'folder') return -1;
      if (b.kind === 'folder' && a.kind !== 'folder') return 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
    return { status: 200, data: { path: at, entries } };
  },

  async read(folder, { path: at = '' }) {
    const { target } = await resolveInside(folder, at);
    const kind = classify(path.basename(target), false);
    if (!['markdown', 'code'].includes(kind)) return refuse(415, 'That file type is not supported in the reader.');
    const stat = await fs.stat(target);
    if (!stat.isFile()) return refuse(400, 'That path is not a file.');
    if (stat.size > MAX_READ) return refuse(413, 'This file is larger than the 2 MB preview limit.');
    const buffer = await fs.readFile(target);
    if (buffer.includes(0)) return refuse(415, 'This looks like a binary file.');
    return { status: 200, data: { path: at, name: path.basename(target), kind, size: stat.size, modified: stat.mtime.toISOString(), content: buffer.toString('utf8') } };
  },

  async search(folder, { q = '' }) {
    const query = q.trim().toLocaleLowerCase();
    if (query.length < 2) return { status: 200, data: { results: [], scanned: 0 } };
    if (query.length > 100) return refuse(400, 'Search is too long.');
    const { root } = await resolveInside(folder, '');
    // over the whole server, your own files come first: the limits below may stop it before the end
    const whole = root === '/';
    const queue = [whole ? { absolute: '/home', relative: 'home' } : { absolute: root, relative: '' }];
    let rest = whole;
    const results = [];
    let scanned = 0;
    const deadline = Date.now() + 6_000;
    while ((queue.length || (rest && (rest = false, queue.push({ absolute: root, relative: '' })))) && scanned < 12_000 && Date.now() < deadline && results.length < 120) {
      const directory = queue.shift();
      let entries;
      try { entries = await fs.readdir(directory.absolute, { withFileTypes: true }); } catch { continue; }
      scanned += 1;
      for (const entry of entries) {
        if (entry.name.startsWith('.') || (entry.isDirectory() && OMIT_DIRS.has(entry.name))) continue;
        if (skipInSearch(whole, directory.relative, entry.name) || (whole && !directory.relative && entry.name === 'home')) continue;
        const relative = path.posix.join(directory.relative, entry.name);
        if (entry.isDirectory()) {
          if (entry.name.toLocaleLowerCase().includes(query)) results.push({ name: entry.name, path: relative, kind: 'folder' });
          queue.push({ absolute: path.join(directory.absolute, entry.name), relative });
        } else if (entry.isFile() && entry.name.toLocaleLowerCase().includes(query)) {
          results.push({ name: entry.name, path: relative, kind: classify(entry.name, false) });
        }
        if (results.length >= 120) break;
      }
    }
    results.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
    return { status: 200, data: { results, scanned, partial: queue.length > 0 } };
  },

  async raw(folder, { path: at = '', range }) {
    const { target } = await resolveInside(folder, at);
    const stat = await fs.stat(target);
    if (!stat.isFile()) return refuse(400, 'That path is not a file.');
    const found = { status: 200, ext: path.extname(target).toLowerCase(), name: path.basename(target), size: stat.size, start: 0, end: stat.size - 1 };
    if (range && stat.size) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) return { status: 416, size: stat.size };
      found.start = match[1] ? Number(match[1]) : Math.max(0, stat.size - Number(match[2]));
      if (match[1] && match[2]) found.end = Math.min(stat.size - 1, Number(match[2]));
      if (found.start > found.end || found.start >= stat.size) return { status: 416, size: stat.size };
      found.status = 206;
    }
    return { ...found, body: stat.size ? { file: target, start: found.start, end: found.end } : Buffer.alloc(0) };
  },

  async asset(folder, { path: at = '' }) {
    const { target } = await resolveInside(folder, at);
    const ext = path.extname(target).toLowerCase();
    if (!IMAGE_TYPES.has(ext)) return refuse(415, 'Unsupported image type.');
    const stat = await fs.stat(target);
    if (!stat.isFile() || stat.size > 12 * 1024 * 1024) return refuse(413, 'Image is unavailable or too large.');
    return { status: 200, ext, size: stat.size, start: 0, end: stat.size - 1, body: stat.size ? { file: target, start: 0, end: stat.size - 1 } : Buffer.alloc(0) };
  },

  async page(folder, { path: at = '', online }) {
    const { target } = await resolveInside(folder, at);
    if (!['.html', '.htm'].includes(path.extname(target).toLowerCase())) return refuse(415, 'That is not a web page.');
    const stat = await fs.stat(target);
    if (!stat.isFile() || stat.size > 5 * 1024 * 1024) return refuse(413, 'This page is too large to show. Download it instead.');
    const html = await selfContained(await fs.readFile(target, 'utf8'), path.dirname(target));
    const body = Buffer.from(online === true ? html : offline(html));
    return { status: 200, size: body.length, start: 0, end: body.length - 1, body };
  },
};
export const LIBRARY = Object.keys(KINDS);

// what was found in `folder`: { status, error | data | ext, name, size, start, end, body }
export async function library(folder, ask = {}) {
  try {
    if (!Object.hasOwn(KINDS, ask.kind)) return refuse(404, 'Not found.');
    return await KINDS[ask.kind](folder, ask);
  } catch (e) {
    if (e.status) return refuse(e.status, e.message);
    return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? refuse(404, 'File not found.') : refuse(500, 'Could not read this.');
  }
}

const JSON_KINDS = ['files', 'read', 'search'];

// writes the answer. The body is a file of this server's, bytes, or a stream from a workspace: never more than was said.
export function reply(res, { kind, download, online }, found) {
  const { status, body, ext = '', size = 0, start = 0, end = -1 } = found;
  const headers = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
  // a stream that is not sent is let go of, or it holds its file or connection for ever
  if (res.destroyed || JSON_KINDS.includes(kind) || (status !== 200 && status !== 206)) body?.destroy?.();
  if (res.destroyed) return;
  const whole = (code, type, text) => { res.writeHead(code, { ...headers, 'content-type': type }); res.end(text); };
  if (JSON_KINDS.includes(kind)) return whole(status, 'application/json', JSON.stringify(status === 200 ? found.data : { error: found.error }));
  if (status === 416) { res.writeHead(416, { ...headers, 'content-range': `bytes */${size}` }); return res.end(); }
  if (status !== 200 && status !== 206) return whole(status, 'text/plain; charset=utf-8', found.error);
  const length = Math.max(0, end - start + 1);
  headers['content-length'] = String(length);
  if (kind === 'page') {
    Object.assign(headers, { 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'no-referrer', 'content-security-policy': pagePolicy(online === '1') });
  } else {
    headers['content-type'] = (kind === 'asset' ? IMAGE_TYPES : TYPES).get(ext) || 'application/octet-stream';
    Object.assign(headers, sandboxHeaders(ext));
    if (kind === 'asset') headers['cache-control'] = 'private, max-age=300';
    else {
      headers['accept-ranges'] = 'bytes';
      if (status === 206) headers['content-range'] = `bytes ${start}-${end}/${size}`;
      if (download !== undefined || !TYPES.has(ext)) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(found.name || 'file')}`;
    }
  }
  res.writeHead(status, headers);
  const stream = Buffer.isBuffer(body) ? null : body?.file ? createReadStream(body.file, { start: body.start, end: body.end }) : body;
  if (!stream) return res.end(body?.subarray(0, length));
  let left = length;
  const done = () => { if (left) res.destroy(); else res.end(); stream.destroy(); };
  stream.on('data', (data) => {
    const part = data.subarray(0, left);
    left -= part.length;
    if (!res.write(part)) stream.pause();
    if (!left) done();
  }).on('error', () => res.destroy()).on('close', done);
  res.on('drain', () => stream.resume()).on('close', () => stream.destroy());
  if (!length) done();
}
