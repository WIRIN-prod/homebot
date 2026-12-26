import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = path.resolve(import.meta.dirname, '../scripts/mcp-login.mjs');

// The script against a made-up server, with its own home folder.
function start(meta, { status = 200, body } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-login-test-'));
  const stub = `globalThis.fetch = async (url) => new Response(${JSON.stringify(body ?? null)} ?? JSON.stringify(
    String(url).includes('well-known') ? ${JSON.stringify(meta)} : { client_id: 'c1' }), { status: ${status} });`;
  const run = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(stub)}`, script, 'start', 'https://mcp.example/mcp', 'name'],
    { env: { ...process.env, HOME: home }, encoding: 'utf8' });
  return { ...run, home };
}

test('prints an https sign-in link and keeps the sign-in state private', () => {
  const run = start({ authorization_endpoint: 'https://mcp.example/authorize?a=1', registration_endpoint: 'https://mcp.example/register', token_endpoint: 'https://mcp.example/token' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /\nhttps:\/\/mcp\.example\/authorize\?a=1&response_type=code&client_id=c1&/);
  const dir = path.join(run.home, '.config/homebot/mcp-login');
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, 'name.json')).mode & 0o777, 0o600);
  fs.rmSync(run.home, { recursive: true });
});

test('refuses a sign-in address that is not https', () => {
  const run = start({ authorization_endpoint: 'file:///x', registration_endpoint: 'https://mcp.example/register', token_endpoint: 'https://mcp.example/token' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /not https/);
  assert.equal(run.stdout, '');
  fs.rmSync(run.home, { recursive: true });
});

test('refuses token and registration addresses that are not https', () => {
  const good = { authorization_endpoint: 'https://mcp.example/authorize', registration_endpoint: 'https://mcp.example/register', token_endpoint: 'https://mcp.example/token' };
  for (const key of ['token_endpoint', 'registration_endpoint']) {
    const run = start({ ...good, [key]: 'http://mcp.example/x' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /not https/);
    assert.equal(run.stdout, '');
    fs.rmSync(run.home, { recursive: true });
  }
});

test('control characters from the server never reach the terminal', () => {
  const link = start({ authorization_endpoint: 'https://mcp.example/a\u001b[2J', registration_endpoint: 'https://mcp.example/register', token_endpoint: 'https://mcp.example/token' });
  const failed = start({}, { status: 500, body: 'no\u001b]52;c;x\u0007\u009b\u202e' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /500 no/);
  for (const out of [link.stdout, link.stderr, failed.stderr]) assert.doesNotMatch(out.replace(/\n/g, ''), /[\p{Cc}\p{Cf}]/u);
  for (const run of [link, failed]) fs.rmSync(run.home, { recursive: true });
});
