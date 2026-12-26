// Files in a folder that a container can write: no link is followed, and nothing outside `root` is read or written.
// The parent folder is held open and checked, then used through /proc, so it cannot be swapped in between (Linux).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
const refused = (file) => Object.assign(new Error(`${path.basename(file)} is a link, or not a plain file in its own folder.`), { code: 'ELOOP' });

function inFolder(root, file, use) {
  const fd = fs.openSync(path.dirname(file), O_RDONLY | O_DIRECTORY);
  try {
    const real = fs.readlinkSync(`/proc/self/fd/${fd}`), top = path.join(fs.realpathSync(path.dirname(root)), path.basename(root));
    if (real !== top && !real.startsWith(top + path.sep)) throw refused(file);
    return use(`/proc/self/fd/${fd}/${path.basename(file)}`);
  } finally {
    fs.closeSync(fd);
  }
}

export const readOwn = (root, file, max = Infinity) => inFolder(root, file, (at) => {
  const fd = fs.openSync(at, O_RDONLY | O_NOFOLLOW | O_NONBLOCK); // non-blocking: a pipe must not hang the service
  try {
    const found = fs.fstatSync(fd);
    if (!found.isFile() || found.size > max) throw refused(file);
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
});

// A file a repository may control, links followed: only a plain one, read up to `max`, so a link to a device or a pipe
// cannot hold the service up.
export function readPlain(file, max = 16 << 20) {
  const fd = fs.openSync(file, O_RDONLY | O_NONBLOCK);
  try {
    const found = fs.fstatSync(fd);
    if (found.isDirectory()) throw Object.assign(new Error(`${path.basename(file)} is a folder.`), { code: 'EISDIR' });
    if (!found.isFile() || found.size > max) throw Object.assign(new Error(`${path.basename(file)} is not a plain file of a size that can be read.`), { code: 'EFBIG' });
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

// written beside it and renamed over it, so a link in its place is replaced, not followed
export const writeOwn = (root, file, text) => inFolder(root, file, (at) => {
  const part = `${at}.${crypto.randomBytes(8).toString('hex')}`;
  fs.writeFileSync(part, text, { flag: 'wx' });
  try { fs.renameSync(part, at); } catch (e) { fs.rmSync(part, { force: true }); throw e; }
});

// the folder removed apps are put in, never a link to somewhere else
export function trashIn(dir) {
  const trash = path.join(dir, '.trash');
  fs.mkdirSync(trash, { recursive: true });
  if (fs.lstatSync(trash).isSymbolicLink()) throw refused(trash);
  return trash;
}

// A copy of a folder a container may be writing this moment: each entry is opened from its folder's own handle without
// following links, so nothing outside `from` is read. A link is copied as a link. `write(fd)` takes a file's pieces,
// `left` is told what could not be read.
export async function copyOwn(from, to, { skip = () => false, write = (fd) => (part) => fs.writeSync(fd, part), left = () => {} } = {}) {
  const walk = async (at, dest, rel) => {
    let held;
    try { held = await fs.promises.open(at, O_RDONLY | O_NOFOLLOW | O_NONBLOCK); } catch (e) {
      if (e.code === 'ELOOP') { try { fs.symlinkSync(fs.readlinkSync(at), dest); } catch { left(rel); } } else if (e.code !== 'ENXIO') left(rel); // ENXIO: a socket
      return;
    }
    try {
      const found = await held.stat(), inside = `/proc/self/fd/${held.fd}`;
      if (found.isDirectory()) {
        fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
        for (const name of await fs.promises.readdir(inside)) {
          const next = rel ? `${rel}/${name}` : name;
          if (!skip(next, name)) await walk(`${inside}/${name}`, path.join(dest, name), next);
        }
      } else if (found.isFile()) {
        const out = fs.openSync(dest, 'wx', 0o600);
        try {
          const put = write(out), buffer = Buffer.alloc(1 << 20);
          for (let n; (n = (await held.read(buffer, 0, buffer.length, null)).bytesRead);) put(buffer.subarray(0, n));
        } finally { fs.closeSync(out); }
      }
    } finally { await held.close(); }
  };
  await walk(from, to, '');
}

// Removes a folder an app wrote, also where it took away its owner's permissions. Only for one nothing runs in any more.
export function removeTree(at) {
  const open = (p) => {
    const found = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!found?.isDirectory()) return;
    fs.chmodSync(p, found.mode | 0o700);
    for (const name of fs.readdirSync(p)) open(path.join(p, name));
  };
  open(at);
  fs.rmSync(at, { recursive: true, force: true });
}
