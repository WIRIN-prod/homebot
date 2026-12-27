// agent-tests.sh with a stand-in Docker and test run: the database is removed however the run ends.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('the throwaway database is removed after a passing, a failing and a stopped run', { timeout: 30_000 }, async () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'bin-'));
  const log = path.join(bin, 'log');
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('docker', `echo "$*" >> '${log}'; case $1 in run) cat >/dev/null;; port) echo 127.0.0.1:1;; esac`);
  for (const [body, stop, want] of [['exit 0', false, 0], ['exit 3', false, 3], [`echo up >> '${log}'; exec sleep 20`, true, 130]]) {
    fs.writeFileSync(log, '');
    stub('node', body);
    const child = spawn(path.join(__dirname, 'agent-tests.sh'), { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' });
    const ended = new Promise((ok) => child.on('exit', ok));
    while (stop && !fs.readFileSync(log, 'utf8').includes('up\n')) await new Promise((ok) => setTimeout(ok, 50));
    if (stop) child.kill('SIGTERM');
    assert.equal(await ended, want);
    assert.match(fs.readFileSync(log, 'utf8'), new RegExp(`^rm -f homebot-test-db-${child.pid}$`, 'm'));
  }
});
