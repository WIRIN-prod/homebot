// A workspace manager of a test's own, inside it, so the app containers are asked for the way Homebot asks, with the
// test's limits and ask endpoint. It points this process, and any it starts, at its socket.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appOps } from '../agents/app-ops.js';
import { createManager, listen } from '../agents/workspace-manager.js';

export async function testManager(options) {
  const socket = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mgr-')), 'm.sock');
  const server = createManager({ apps: appOps(options) });
  await listen(server, socket);
  server.unref();
  process.on('exit', () => fs.rmSync(path.dirname(socket), { recursive: true, force: true }));
  process.env.HOMEBOT_MANAGER_SOCKET = socket;
}
