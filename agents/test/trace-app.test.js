// An app answers an error with the id of the trace Homebot sent it (apps-runtime/node/runner.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('a JavaScript app’s error carries the request id', async (t) => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'app-'));
  fs.writeFileSync(path.join(app, 'server.js'), '');
  const port = await new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => ok(p)); }); });
  const child = spawn(process.execPath, [fileURLToPath(new URL('../../apps-runtime/node/runner.js', import.meta.url))], { env: { ...process.env, HOMEBOT_APP: app, HOMEBOT_PORT: String(port), HOMEBOT_CONFIG: app }, stdio: 'ignore' });
  t.after(() => child.kill());
  let answer;
  for (let i = 0; !answer && i < 100; i++) {
    try { answer = await fetch(`http://127.0.0.1:${port}/nothing`, { headers: { traceparent: `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01` } }); } catch { await new Promise((ok) => setTimeout(ok, 100)); }
  }
  assert.equal(answer.status, 404);
  assert.equal((await answer.json()).request, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
});
