// Does one chat's greed stop only that chat? A watcher in the box goes over its process groups. node trials/limits.mjs [greedy] [build] [cost]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname, ROOT = path.resolve(HERE, '..'), OVER = '/tmp/over.jsonl', TICKS = '/tmp/ticks';
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// in the box: the watcher, as the worker's program would run it
if (process.argv[2] === 'watcher') {
  const { watch } = await import('./host.mjs');
  watch({ limitMb: +process.argv[3], processes: +process.argv[4], onOver: (group, why) => {
    fs.appendFileSync(OVER, `${JSON.stringify({ group, why })}\n`);
    try { process.kill(-group, 'SIGKILL'); } catch { /* it has just ended */ }
  } });
  let before = process.cpuUsage(), at = performance.now();
  setInterval(() => { // its own cost, over the last 5 s
    const u = process.cpuUsage(before), now = performance.now();
    fs.writeFileSync('/tmp/cost', String((u.user + u.system) / 10 / (now - at)));
    before = process.cpuUsage(); at = now;
  }, 5000);
} else {
  const { box, check, cleanUp } = await import('./box.mjs');
  const only = process.argv.slice(2), wanted = (n) => !only.length || only.includes(n);
  const made = (name, memoryMb, limitMb, processes, more = {}) => box({ name, memoryMb, cmd: ['node', '/opt/trial/limits.mjs', 'watcher', String(limitMb), String(processes)], ...more,
    mounts: [{ from: HERE, to: '/opt/trial', readOnly: true }, ...(more.mounts || [])], args: ['--tmpfs', `/tmp:exec,size=${Math.min(1024, memoryMb >> 1)}m`, '--ulimit', 'nproc=512:512', '--cpus', '2'] });
  // another chat's program: holds 100 MB and says every 50 ms that it is there
  const neighbour = async (b) => {
    b.open(['setsid', 'node', '-e', `const b=Buffer.alloc(100e6,1),fs=require('fs');setInterval(()=>fs.appendFileSync('${TICKS}',process.pid+' '+Date.now()+' '+b[5]+'\\n'),50)`]);
    for (let i = 0; i < 100 && (await b.exec(['test', '-s', TICKS])).code; i++) await sleep(100);
  };
  const lines = async (b, file) => (await b.exec(['cat', file])).out.split('\n').filter(Boolean);
  // its longest silence, or that it is another process now
  const silence = async (b) => {
    const t = (await lines(b, TICKS)).map((l) => l.split(' ').map(Number));
    return { same: t.length > 0 && new Set(t.map((x) => x[0])).size === 1, last: Date.now() - (t.at(-1)?.[1] ?? 0), gap: t.slice(1).reduce((most, x, i) => Math.max(most, x[1] - t[i][1]), 0) };
  };

  async function greedy() {
    const tries = {
      'one big program': 'exec node -e "const a=[];for(;;)a.push(Buffer.alloc(20e6,1))"',
      'many small: 60 programs of 30 MB started within a second': 'for i in $(seq 60); do python3 -c "x=b\'x\'*30000000; import time; time.sleep(20)" & done; wait',
      'files in /tmp: 900 MB written': 'head -c 900000000 /dev/zero > /tmp/big; s=$?; sleep 1; rm -f /tmp/big; exit $s',
      'fork bomb': 'exec python3 -c "\nimport os\nwhile 1:\n  try: os.fork()\n  except OSError: pass"',
    };
    // each kind in its own box, one after another: boxes that die together hold up all of Docker
    const one = async ([name, script], i) => {
      const b = await made(`greedy-${i}`, 2048, 700, 100), runs = [];
      try {
        await neighbour(b);
        for (let n = 0; n < 5; n++) {
          const before = (await lines(b, OVER)).length, s = Date.now();
          const r = await b.exec(['setsid', '-w', 'bash', '-c', `ulimit -u 256; ${script}`], { ms: 40_000 }) /* the chats’ programs share 256, so the worker itself can always start one */;
          let left = 99;
          for (let i = 0; left > 0 && i < 10; i++) { await sleep(300); const ps = await b.exec(['ps', '-eo', 'stat=,args=']); if (!ps.code) left = ps.out.split('\n').filter((l) => /python3|head|alloc/.test(l) && !/^Z/.test(l) && !l.includes('setInterval')).length; }
          const over = (await lines(b, OVER)).slice(before).map((l) => JSON.parse(l)), alive = await silence(b);
          runs.push({ over: over[0]?.why || `not stopped (exit ${r.code})`, s: ((Date.now() - s) / 1000).toFixed(1), ok: alive.same && alive.last < 2000 && left === 0, left, gap: alive.gap, stopped: over.length > 0 });
          if (!runs.at(-1).ok) break;
        }
      } catch (e) { runs.push({ over: e.message, ok: false }); }
      const files = name.startsWith('files');
      check(name, runs.length === 5 && runs.every((r) => r.ok && r.stopped !== files), `${runs.map((r) => `${r.over}, ${r.s} s${r.ok ? '' : ' NEIGHBOUR HURT or ' + r.left + ' left'}`).join('; ')}; the neighbour’s longest silence ${runs.at(-1)?.gap} ms`);
      await b.remove();
    };
    const all = Object.entries(tries);
    for (const [i, a] of all.entries()) await one(a, i);
  }

  async function build() {
    const copy = fs.mkdtempSync('/tmp/hbtrial-build-');
    execFileSync('sh', ['-c', `git archive HEAD | tar x -C '${copy}'`], { cwd: ROOT });
    const b = await made('build', 4096, 2560, 100, { network: 'bridge', mounts: [{ from: copy, to: copy }] });
    try {
      if (!process.getuid()) execFileSync('chown', ['-R', '1000:1000', copy]);
      const s = Date.now(), r = await b.exec(['setsid', '-w', 'sh', '-c', `cd '${copy}' && npm ci --no-audit --no-fund 2>&1 | tail -3 && npm run build 2>&1 | tail -5 && test -d .next`], { ms: 500_000 });
      const over = await lines(b, OVER);
      check('a real build is left alone: npm ci and npm run build, limit 2.5 GB in 4 GB', r.code === 0 && !over.length, `${Math.round((Date.now() - s) / 1000)} s, exit ${r.code}; ${over.join(' ') || 'never over'}; ${r.out.slice(-200)}`);
    } finally { await b.remove(); fs.rmSync(copy, { recursive: true, force: true }); }
  }

  async function cost() {
    const b = await made('cost', 1024, 700, 100);
    try {
      for (let i = 0; i < 4; i++) b.open(['setsid', 'sh', '-c', 'for i in $(seq 50); do sleep 60 & done; wait']);
      await sleep(14_000);
      const n = +(await b.exec(['sh', '-c', 'ps -e | grep -c sleep'])).out, c = +(await b.exec(['cat', '/tmp/cost'])).out;
      check('cost: under 3% of a core with 200 processes', n >= 200 && c < 3, `${c.toFixed(1)}% with ${n} processes`);
    } finally { await b.remove(); }
  }

  const done = await Promise.allSettled([wanted('greedy') && greedy(), wanted('build') && build()]);
  if (wanted('cost')) done.push(...await Promise.allSettled([cost()])); // alone, so that only it is measured
  for (const d of done) if (d.status === 'rejected') check('the trial itself', false, d.reason.stack);
  await cleanUp();
}
