import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readyAgents } from '../ready.js';

const home = (files = {}) => {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'ready-'));
  for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(at, name)), { recursive: true }); fs.writeFileSync(path.join(at, name), text); }
  return at;
};
const ready = (more = {}) => readyAgents({ env: {}, home: home(), platform: 'linux', ...more });

test('a server with nothing set up has no agent ready', () => {
  assert.deepEqual(ready(), []);
  assert.deepEqual(ready({ opencode: { installed: () => false } }), []);
});

test('a sign-in, a key or an installed OpenCode makes its agent ready', () => {
  assert.deepEqual(ready({ home: home({ '.claude/.credentials.json': '{}' }) }), ['claude']);
  assert.deepEqual(ready({ home: home({ '.claude/settings.json': '{"apiKeyHelper":"x"}' }) }), ['claude']);
  assert.deepEqual(ready({ env: { ANTHROPIC_API_KEY: 'k' } }), ['claude']);
  assert.deepEqual(ready({ home: home({ '.codex/auth.json': '{}' }) }), ['codex']);
  assert.deepEqual(ready({ opencode: { installed: () => true } }), ['opencode']);
  assert.deepEqual(ready({ platform: 'darwin' }), ['claude']); // macOS keeps the sign-in in the keychain, which is not asked
});
