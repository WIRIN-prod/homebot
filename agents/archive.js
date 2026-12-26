// A workspace's files for an export: the home folder without its dot folders (agent sign-ins, settings and
// credentials), `.env` files and installed packages, as a gzipped tar handed on piece by piece.
import { spawn } from 'node:child_process';

export const LEFT_OUT = 'Files and folders starting with a dot at the top of the home folder (agent sign-ins, settings and credentials), `.env` files and `node_modules` are left out.';

export function archive(home, write, gone = () => false) {
  const tar = spawn('tar', ['-C', home, '--anchored', '--no-wildcards-match-slash', '--exclude=./.*', '--no-anchored', '--exclude=.env', '--exclude=.env.*', '--exclude=node_modules',
    '--warning=no-file-changed', '--warning=no-file-removed', '-czf', '-', '.'], { stdio: ['ignore', 'pipe', 'ignore'] });
  return new Promise((resolve, reject) => {
    let bytes = 0;
    tar.stdout.on('data', (part) => {
      if (gone()) return void tar.kill();
      bytes += part.length;
      const drained = write(part);
      if (drained) { tar.stdout.pause(); drained.then(() => tar.stdout.resume()); }
    });
    // 1: a file changed while it was read
    tar.on('error', reject).on('close', (code) => (code === 0 || code === 1 ? resolve({ bytes }) : reject(new Error('The files could not all be read.'))));
  });
}
