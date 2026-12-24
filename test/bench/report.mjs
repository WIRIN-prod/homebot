// A run's numbers beside the design note's targets, as Markdown. Exits 1 when one is missed.
import fs from 'node:fs';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

// "1.5GiB" -> MB
export const megabytes = (s) => { const [, n, unit] = /^([\d.]+)\s*([KMG]?i?B)$/.exec(s) || []; return Number(n) * ({ B: 1 / 2 ** 20, KiB: 1 / 1024, MiB: 1, GiB: 1024 }[unit] ?? NaN); };
export function peaks(stats) {
  const out = {};
  for (const line of stats.split('\n')) {
    const [name, cpu, memory] = line.split(' ');
    if (!memory) continue;
    const s = (out[name.replace(/^homebot-bench-|-1$/g, '')] ||= { memory: 0, cpu: [] });
    s.memory = Math.max(s.memory, megabytes(memory));
    s.cpu.push(parseFloat(cpu));
  }
  return out;
}

export function judge({ steady, fairness, measures, reads, writes }, probe, used) {
  const rows = [];
  const row = (what, target, got, met) => rows.push({ what, target, got, met: !!met });
  const ms = (m, p) => (m ? `${m[p]} ms` : 'not measured');
  row('Read requests, p95', '≤ 300 ms', ms(reads, 'p95'), reads?.p95 <= 300);
  row('Read requests, p99', '≤ 1000 ms', ms(reads, 'p99'), reads?.p99 <= 1000);
  row('Write requests, p95', '≤ 500 ms', ms(writes, 'p95'), writes?.p95 <= 500);
  row('Sign-in, p95', '≤ 1500 ms', ms(measures['sign-in'], 'p95'), measures['sign-in']?.p95 <= 1500);
  row('Live event, agent to browser, p95', '≤ 500 ms', ms(measures['live event'], 'p95'), measures['live event']?.p95 <= 500);
  row('Chat search, p95', '≤ 2000 ms', ms(measures.search, 'p95'), measures.search?.p95 <= 2000);
  row('Permission and ownership check, p95', '≤ 20 ms', ms(probe, 'p95'), probe?.p95 <= 20);
  const rate = steady.serverErrors / Math.max(1, steady.requests);
  row('Server errors', '< 0.1%', `${(rate * 100).toFixed(3)}% of ${steady.requests}`, rate < 0.001);
  row('50 agents at once; more wait, visibly, and then run', 'all finish', `${steady.mostAgents} at once; ${fairness.startedAtOnce} of ${fairness.asked} started, ${fairness.queued} waited${fairness.allRan ? ', all ran' : ', NOT all ran'}`,
    steady.mostAgents >= 50 && fairness.queued > 0 && fairness.saidToTheWaiting && fairness.allRan);
  const solo = fairness.otherTeamAfterSlotSeconds;
  row('One team asks for 75, another for 1', 'starts within 10 s of a free place', solo === null ? 'never started' : `${solo.toFixed(1)} s`, solo !== null && solo <= 10);
  for (const [name, label] of [['app', 'Agent service memory, peak'], ['db', 'Postgres memory, peak']]) row(label, '≤ 1024 MB', `${Math.round(used[name]?.memory)} MB`, used[name]?.memory <= 1024);
  return rows;
}

function report(dir) {
  const read = (f) => fs.readFileSync(`${dir}/${f}`, 'utf8');
  const results = JSON.parse(read('load.log').split('\n').find((l) => l.startsWith('RESULTS ')).slice(8));
  const probe = JSON.parse(read('probe.json')), used = peaks(read('stats.txt'));
  const rows = judge(results, probe, used);
  const mean = (l) => l.reduce((a, b) => a + b, 0) / l.length;
  const out = [
    `Machine: ${os.cpus().length} × ${os.cpus()[0].model.trim()}, ${Math.round(os.totalmem() / 2 ** 30)} GB memory. Load average at the end: ${os.loadavg().map((n) => n.toFixed(1)).join(', ')}.`,
    `Steady load: ${results.steady.seconds} s, ${results.steady.requests} requests, ${results.steady.turns} stand-in replies.`,
    '', '| Measure | Target | Measured | Met |', '|---|---|---|---|', ...rows.map((r) => `| ${r.what} | ${r.target} | ${r.got} | ${r.met ? 'yes' : '**no**'} |`),
    '', '| Request | count | middle | p95 | p99 |', '|---|---|---|---|---|', ...Object.entries(results.measures).sort().map(([k, m]) => `| ${k} | ${m.n} | ${m.p50} ms | ${m.p95} ms | ${m.p99} ms |`),
    '', '| Container | peak memory | CPU, mean (100% = one core) | CPU, peak |', '|---|---|---|---|', ...Object.entries(used).map(([k, s]) => `| ${k} | ${Math.round(s.memory)} MB | ${Math.round(mean(s.cpu))}% | ${Math.round(Math.max(...s.cpu))}% |`),
    ...(results.errors.length ? ['', 'Errors:', '', ...results.errors.map(([what, n]) => `- ${n} × ${what}`)] : []),
  ].join('\n');
  fs.writeFileSync(`${dir}/report.md`, `${out}\n`);
  console.log(out);
  const missed = rows.filter((r) => !r.met).length;
  console.log(missed ? `${missed} target(s) missed` : 'every target met');
  process.exitCode = missed ? 1 : 0;
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) report(process.argv[2]);
