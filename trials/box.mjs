// Throwaway containers for the trials: fenced as a worker would be, and gone when the script ends.
import { execFile, execFileSync, spawn } from 'node:child_process';

const run = (args, { input = '', ms = 30_000 } = {}) => new Promise((ok) => {
  const p = execFile('docker', args, { timeout: ms, maxBuffer: 100e6 }, (e, out, err) => ok({ code: e ? (Number.isInteger(e.code) ? e.code : -1) : 0, out, err }));
  p.stdin.on('error', () => {}).end(input);
});
const must = async (args, options) => { const r = await run(args, options); if (r.code) throw new Error(`docker ${args[0]}: ${r.err.slice(-600)}`); return r.out; };

const made = new Set();
let failed = false;

export function check(name, ok, detail = '') {
  failed ||= !ok;
  const d = String(detail);
  console.log(JSON.stringify({ check: name, ok: !!ok, detail: d.length > 800 ? `${d.slice(0, 400)} … ${d.slice(-400)}` : d }));
}

// `mounts`: { from, to, readOnly? }. `args`: more for `docker run`. `exec` runs as the user, never as root
export async function box({ name, image = 'homebot-stage-workspace', runtime = process.env.TRIAL_RUNTIME || 'runsc', memoryMb = 1024, mounts = [], args = [], user = '1000:1000', network = 'none', cmd = ['sleep', 'infinity'] }) {
  const id = `hbtrial-${name}`;
  made.add(id);
  await must(['run', '-d', '--init', '--name', id, '--runtime', runtime, '--network', network, '--user', user, '--memory', `${memoryMb}m`, '--memory-swap', `${memoryMb}m`,
    '--pids-limit', '2048', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '-e', 'HOME=/home/homebot', ...mounts.flatMap((m) => ['-v', `${m.from}:${m.to}${m.readOnly ? ':ro' : ''}`]),
    ...args, '--entrypoint', '', image, ...cmd], { ms: 180_000 });
  return {
    name: id,
    exec: (command, options) => run(['exec', '-i', id, ...command], options),
    // a program in the box whose input and output stay open, as Homebot's line into a worker
    open: (command) => spawn('docker', ['exec', '-i', id, ...command], { stdio: ['pipe', 'pipe', 'pipe'] }),
    stop: () => must(['stop', '-t', '2', id]),
    start: () => must(['start', id]),
    logs: async () => { const r = await run(['logs', id]); return r.out + r.err; },
    remove: async () => { await run(['rm', '-fv', id]); made.delete(id); },
  };
}

export async function cleanUp() {
  if (made.size) await run(['rm', '-fv', ...made]);
  made.clear();
  if (failed) process.exitCode = 1;
}
process.on('exit', () => { if (made.size) execFileSync('docker', ['rm', '-fv', ...made], { stdio: 'ignore' }); });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130));
