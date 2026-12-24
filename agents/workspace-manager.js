// The workspace manager: the one part of Homebot that talks to Docker, a small service of its own. It takes a fixed
// set of requests (app-ops.js, workspaces.js) on a Unix socket that only its own user can open.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appOps } from './app-ops.js';
import { managerSocket } from './manager-client.js';
import { createWorkspaces } from './workspaces.js';

const BODY = 100_000;

export function createManager({ apps = appOps(), workspaces = createWorkspaces() } = {}) {
  return http.createServer(async (req, res) => {
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    try {
      if (req.method !== 'POST' || req.url !== '/') return reply(404, { error: 'Not found.' });
      let raw = '';
      for await (const part of req.setEncoding('utf8')) if ((raw += part).length > BODY) return reply(413, { error: 'Too large.' });
      let body;
      try { body = JSON.parse(raw); } catch {}
      if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.op !== 'string') return reply(400, { error: 'A request is {"op": …}.' });
      const { op, ...params } = body;
      const [kind, name, ...more] = op.split('.');
      const call = !more.length && { app: apps, workspace: workspaces.call }[kind];
      if (!call) return reply(400, { error: 'Not a request the manager takes: the operation.' });
      reply(200, { result: await call(name, params) });
    } catch (e) {
      if (!e.status) console.error('workspace manager:', e);
      reply(e.status || 500, { error: e.status ? e.message : 'The workspace manager failed; see its log.' });
    }
  });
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
  const workspaces = createWorkspaces();
  const server = createManager({ workspaces });
  await listen(server, managerSocket());
  console.log(`workspace manager on ${managerSocket()}`);
  let sweeping = false; // one that outlasts the minute is not joined by another
  setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    workspaces.sweep().catch((e) => console.error('workspaces:', e.message)).finally(() => { sweeping = false; });
  }, 60_000);
}
