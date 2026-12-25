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
