// Removes what Homebot's cleared chats and uploads left as files: run here for the host workspace, and by the runner
// in a workspace. OpenCode keeps its chats in one database of its own, which is left alone.
import fs from 'node:fs';
import path from 'node:path';

const ID = /^(claude|codex):([\w-]{8,100})$/;
const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

export function forgetFiles(home, uploads, { chats = [], files = [] } = {}) {
  // one that will not go does not keep the rest
  let failed;
  const gone = (file) => { try { fs.rmSync(file, { recursive: true, force: true }); } catch (e) { failed ||= e; } };
  const ids = (agent) => chats.map((key) => ID.exec(key)).filter((m) => m?.[1] === agent).map((m) => m[2]);
  const claude = ids('claude'), codex = ids('codex');
  const projects = path.join(home, '.claude', 'projects');
  if (claude.length) for (const dir of list(projects).filter((d) => d.isDirectory())) for (const id of claude) for (const name of [`${id}.jsonl`, id]) gone(path.join(projects, dir.name, name));
  const walk = (dir) => {
    for (const e of list(dir)) {
      const at = path.join(dir, e.name);
      if (e.isDirectory()) walk(at);
      else if (codex.some((id) => e.name.endsWith(`-${id}.jsonl`))) gone(at);
    }
  };
  if (codex.length) walk(path.join(home, '.codex', 'sessions'));
  for (const file of files) if (path.basename(file) === file && file !== '.' && file !== '..') gone(path.join(uploads, file));
  if (failed) throw failed;
}
