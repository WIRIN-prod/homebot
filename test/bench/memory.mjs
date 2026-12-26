// What a real idle agent process and a workspace take in memory, and how long a workspace takes to make and to wake.
// Real containers under their own prefix, asked through the manager's own code; removed at the end. No model is asked:
// each agent is started and left waiting for a first message. Run it with: node test/bench/memory.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PREFIX = 'homebot-bench-ws', stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-ws-'));
Object.assign(process.env, { HOMEBOT_WORKSPACE_PREFIX: PREFIX, HOMEBOT_WORKSPACE_NET: '10.217', HOMEBOT_WORKSPACE_IMAGE: 'homebot-bench-workspace:latest' });
process.env.HOMEBOT_WORKSPACE_RUNTIME ||= 'runc';
const { createWorkspaces } = await import('../../agents/workspaces.js');
const workspaces = createWorkspaces({ stateDir });
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const free = () => Number(/MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'))[1]) / 1024;
const ask = (op, params) => workspaces.call(op, params);
const { megabytes } = await import('./report.mjs');
const memory = (id) => megabytes(docker('stats', '--no-stream', '--format', '{{.MemUsage}}', `${PREFIX}-${id}`).split(' ')[0]);
const limits = { memoryMb: 4096, processes: 512, cpus: 2, diskGb: 10 };
const AGENTS = {
  'Claude Code': 'sleep 600 | claude -p --input-format stream-json --output-format stream-json --verbose',
  Codex: 'sleep 600 | codex app-server',
  OpenCode: 'opencode serve --hostname 127.0.0.1 --port 4096',
};

const ids = ['one', ...Object.keys(AGENTS).map((_, n) => `agent${n}`)];
try {
  if (free() < 4096) throw new Error('not enough free memory to measure');
  await ask('make', { id: 'warm', limits }); // builds the image, so that the times below do not
  const made = [], woke = [];
  for (let n = 0; n < 10; n++) {
    const id = ids[n] || `time${n}`;
    let start = performance.now();
    await ask('make', { id, limits });
    await ask('start', { id });
    made.push(performance.now() - start);
    await ask('stop', { id });
    start = performance.now();
    await ask('start', { id });
    woke.push(performance.now() - start);
    if (!ids[n]) await ask('remove', { id, data: true });
  }
  await sleep(10_000);
  const result = { runtime: process.env.HOMEBOT_WORKSPACE_RUNTIME, idleWorkspaceMb: Math.round(memory('one')), agents: {} };
  for (const [n, [name, command]] of Object.entries(Object.keys(AGENTS)).map(([n, k]) => [n, [k, AGENTS[k]]])) {
    const id = `agent${n}`, before = memory(id);
    docker('exec', '-d', '--user', '1000:1000', '-e', 'HOME=/home/homebot', '-e', 'ANTHROPIC_API_KEY=sk-ant-not-a-real-key', `${PREFIX}-${id}`, 'sh', '-c', `${command} > /tmp/agent.log 2>&1`);
    await sleep(20_000);
    const running = docker('exec', `${PREFIX}-${id}`, 'ps', '-eo', 'args').split('\n').some((l) => !l.startsWith('sh -c') && l.includes(command.split(' | ').at(-1).split(' ')[0]));
    result.agents[name] = running ? { addsMb: Math.round(memory(id) - before) } : { addsMb: null, said: docker('exec', `${PREFIX}-${id}`, 'sh', '-c', 'tail -5 /tmp/agent.log') };
  }
  const p95 = (l) => +(l.sort((a, b) => a - b)[Math.floor(l.length * 0.95)] / 1000).toFixed(1);
  Object.assign(result, { firstCreationP95s: p95(made), wakeP95s: p95(woke) });
  console.log(JSON.stringify(result, null, 2));
} finally {
  const list = (...args) => docker(...args, '--filter', `label=homebot.workspace=${PREFIX}`).split('\n').filter(Boolean);
  for (const c of list('ps', '-aq')) docker('rm', '-f', c);
  for (const n of list('network', 'ls', '-q')) docker('network', 'rm', n);
  for (const v of list('volume', 'ls', '-q')) docker('volume', 'rm', v);
  fs.rmSync(stateDir, { recursive: true, force: true });
}
