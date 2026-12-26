// Where an app's secrets file is. The secret store keeps the values; the copy an app reads is on memory-backed
// storage, written again at each start. A file still in the app's own folder (no database, or not moved yet) wins.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// one folder for each apps' folder, so a test or a second Homebot never meets the first one's
export function memoryDir(dir, env = process.env) {
  const base = env.HOMEBOT_SECRETS_RUN || env.XDG_RUNTIME_DIR || '/dev/shm';
  return path.join(base, `homebot-secrets-${process.getuid()}-${crypto.createHash('sha256').update(path.resolve(dir)).digest('hex').slice(0, 12)}`);
}
// made, and refused if it is a link or someone else's (/dev/shm is everyone's)
export function ownDir(at) {
  fs.mkdirSync(at, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(at);
  if (!stat.isDirectory() || stat.uid !== process.getuid()) throw new Error(`${at} is not this user's own folder.`);
  fs.chmodSync(at, 0o700);
  return at;
}
export const diskFile = (dir, id) => path.join(dir, id, 'secrets.json');
export const memoryFile = (dir, id) => path.join(memoryDir(dir), id, 'secrets.json');
export function secretsFileOf(dir, id) {
  const disk = diskFile(dir, id), memory = memoryFile(dir, id);
  if (fs.existsSync(disk) || !fs.existsSync(memory)) return disk;
  // read and written only where it is this user's own, as when it was made
  for (const at of [memoryDir(dir), path.dirname(memory), memory]) {
    const stat = fs.lstatSync(at);
    if (stat.uid !== process.getuid() || !(at === memory ? stat.isFile() : stat.isDirectory())) throw new Error(`${at} is not this user's own.`);
  }
  return memory;
}
