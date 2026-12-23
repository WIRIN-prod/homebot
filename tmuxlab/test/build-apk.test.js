import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The real script in a scratch copy; docker, npx, node and the container's tools are stand-ins.
test('the APK build keeps the keystore and its password private', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-'));
  const at = (...p) => path.join(dir, ...p);
  const stub = (file, body) => fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  for (const d of ['bin', 'scripts', 'android/app/build/outputs/apk/release']) fs.mkdirSync(at(d), { recursive: true });
  fs.copyFileSync(path.resolve(import.meta.dirname, '../scripts/build-apk.sh'), at('scripts/build-apk.sh'));
  fs.writeFileSync(at('android/app/build/outputs/apk/release/app-release.apk'), 'apk');
  fs.writeFileSync(at('package.json'), '{}');
  // docker: record the arguments, then run the container's commands here
  stub(at('bin/docker'), `printf '%s\\n' "$@" > "${at('docker.args')}"\nfor last; do :; done\ncd "${at('android')}" && sh -c "$last"`);
  stub(at('bin/keytool'), `printf '%s\\n' "$@" > "${at('keytool.args')}"\n: > release.jks`);
  for (const name of ['npx', 'node', 'yes', 'sdkmanager', 'chown']) stub(at('bin', name), 'true');
  stub(at('android/gradlew'), 'true');
  const env = { ...process.env, PATH: `${at('bin')}:${process.env.PATH}` };
  const build = () => execFileSync('sh', ['-c', 'umask 022; sh scripts/build-apk.sh'], { cwd: dir, env });
  const mode = (file) => fs.statSync(at(file)).mode & 0o777;

  build();
  const password = fs.readFileSync(at('.env'), 'utf8').match(/^KEYSTORE_PASSWORD=(\w+)/m)[1];
  assert.equal(mode('.env'), 0o600);
  assert.equal(mode('android/release.jks'), 0o600);
  assert.equal(mode('dist/tmuxlab.apk') & 0o044, mode('android/app/build/outputs/apk/release/app-release.apk') & 0o044);
  for (const args of ['docker.args', 'keytool.args']) assert.ok(!fs.readFileSync(at(args), 'utf8').includes(password), args);

  // files an earlier build left readable are closed too
  fs.chmodSync(at('.env'), 0o644);
  fs.chmodSync(at('android/release.jks'), 0o644);
  build();
  assert.equal(mode('.env'), 0o600);
  assert.equal(mode('android/release.jks'), 0o600);
  fs.rmSync(dir, { recursive: true });
});
