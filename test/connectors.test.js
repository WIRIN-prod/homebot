import test from 'node:test';
import assert from 'node:assert/strict';
import { connection, matches } from '../lib/connectors.js';

test('search looks at name, address or command and description; the filter at the agent', () => {
  const row = { agent: 'codex', name: 'notes', target: 'npx -y notes-server', description: 'Keeps Lists' };
  for (const [q, agent, found] of [['', '', true], ['NOTES', '', true], ['npx server', '', true], ['lists', 'codex', true], ['lists', 'claude', false], ['github', '', false]]) {
    assert.equal(matches(row, q, agent), found, `${q}/${agent}`);
  }
});
test('the four connection states', () => {
  for (const [status, state] of [[undefined, 'Not checked'], ['disabled', 'Not checked'], ['Pending approval', 'Not checked'], ['Connected', 'Connected'], ['connected', 'Connected'],
    ['Needs authentication', 'Sign-in needed'], ['needs_auth', 'Sign-in needed'], ['Failed to connect', 'Failed']]) {
    assert.equal(connection(status).state, state, String(status));
  }
  assert.equal(connection('failed', 'spawn ENOENT').reason, 'spawn ENOENT');
  assert.equal(connection('needs_client_registration').reason, 'needs client registration');
});
