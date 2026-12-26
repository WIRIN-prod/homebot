// The workspace manager: the one part of Homebot that talks to Docker, a small service of its own. It takes a fixed
// set of requests (app-ops.js, workspaces.js) on a Unix socket that only its own user can open.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { newTrace, parse, span, startTracing, structure, within } from '../lib/trace.js';
import { appOps, run } from './app-ops.js';
import { createMonitor, responds } from './health.js';
import { hide } from './hide.js';
import { notify } from './notify.js';
import { managerSocket } from './manager-client.js';
import { createWorkspaces } from './workspaces.js';

const BODY = 100_000;

// a connection to a workspace's runner: the one request that is a stream
async function attach(workspaces, req, socket, head) {
  socket.on('error', () => {});
  try {
    const child = await workspaces.attach(req.headers['x-homebot-workspace'], req.headers['x-homebot-key']);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: homebot-runner\r\n\r\n');
    child.stdin.on('error', () => {});
    if (head.length) child.stdin.write(head);
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
    child.on('error', () => socket.destroy()).on('close', () => socket.end());
    socket.on('close', () => child.kill());
  } catch (e) {
    if (!e.status) console.error('workspace manager:', e);
    socket.end(`HTTP/1.1 ${e.status || 500} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
}

export function createManager({ apps = appOps(), workspaces = createWorkspaces(), docker = () => run('docker', ['version', '-f', '{{.Server.Version}}'], { timeout: 4000 }) } = {}) {
  const ready = async () => ({ ok: !(await docker()).code });
  const health = async (name) => { if (name !== 'ready') throw fail(400, 'Not a request the manager takes: the operation.'); return ready(); };
  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    try {
      if (req.method === 'GET' && req.url === '/healthz') return reply(200, { ok: true });
      if (req.method === 'GET' && req.url === '/readyz') { const found = await ready(); return reply(found.ok ? 200 : 503, found); }
      if (req.method !== 'POST' || req.url !== '/') return reply(404, { error: 'Not found.' });
      let raw = '';
      for await (const part of req.setEncoding('utf8')) if ((raw += part).length > BODY) return reply(413, { error: 'Too large.' });
      let body;
      try { body = JSON.parse(raw); } catch {}
      if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.op !== 'string') return reply(400, { error: 'A request is {"op": …}.' });
      const { op, ...params } = body;
      const [kind, name, ...more] = op.split('.');
      const call = !more.length && { app: apps, workspace: workspaces.call, health }[kind];
      if (!call) return reply(400, { error: 'Not a request the manager takes: the operation.' });
      // the socket is the service's own user's alone, so its trace id is ours
      reply(200, { result: await within(parse(req.headers.traceparent) || newTrace(), () => span(op, { 'homebot.operation': op }, () => call(name, params), { kind: 'server', service: 'homebot-workspaces' })) });
    } catch (e) {
      if (!e.status) console.error('workspace manager:', e);
      reply(e.status || 500, { error: e.status ? e.message : 'The workspace manager failed; see its log.' });
    }
  });
  return server.on('upgrade', (req, socket, head) => attach(workspaces, req, socket, head));
}

// listens with the socket closed to everyone else from the moment it exists; one that nothing answers on is replaced
export async function listen(server, socketPath) {
  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  const live = await new Promise((resolve) => {
    const probe = net.connect(socketPath, () => { probe.end(); resolve(true); }).on('error', () => resolve(false));
  });
  if (live) throw new Error(`A workspace manager already answers on ${socketPath}.`);
  fs.rmSync(socketPath, { force: true });
  const mask = process.umask(0o177);
  try { await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath, resolve)); }
  finally { process.umask(mask); }
  fs.chmodSync(socketPath, 0o600);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  startTracing({ service: 'homebot-workspaces' });
  structure('homebot-workspaces', { hide });
  const workspaces = createWorkspaces();
  const server = createManager({ workspaces });
  await listen(server, managerSocket());
  console.log(`workspace manager on ${managerSocket()}`);
  // the agent service cannot say that it is down itself: this one does, to the phone. Set in the systemd unit only,
  // so that a stage or a test never sends
  if (process.env.HOMEBOT_WATCH === 'on') {
    const monitor = createMonitor({ send: notify, file: path.join(os.homedir(), '.config', 'homebot', 'alerts-manager.json'),
      checks: { agents: { title: 'The agent service is down', todo: 'Start it with: systemctl --user restart homebot-agents', strikes: 3,
        run: responds(`http://127.0.0.1:${Number(process.env.AGENTS_PORT) || 7690}/healthz`, { any: true }) } } });
    setInterval(() => monitor.tick(), 30_000);
  }
  let sweeping = false; // one that outlasts the minute is not joined by another
  setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    workspaces.sweep().catch((e) => console.error('workspaces:', e.message)).finally(() => { sweeping = false; });
  }, 60_000);
}
