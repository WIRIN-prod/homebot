import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { memorySettings } from '../claude.js';

function homeWith(x) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-'));
  if (x !== null) {
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(path.join(home, '.claude/settings.json'), typeof x === 'string' ? x : JSON.stringify(x));
  }
  return home;
}

test('memorySettings turns auto memory on only when the user has not chosen', () => {
  assert.deepEqual(memorySettings(homeWith(null)), { autoMemoryEnabled: true });
  assert.deepEqual(memorySettings(homeWith({})), { autoMemoryEnabled: true });
  assert.deepEqual(memorySettings(homeWith({ autoMemoryEnabled: false })), {});
  assert.deepEqual(memorySettings(homeWith({ autoMemoryEnabled: true })), {});
  assert.deepEqual(memorySettings(homeWith('not json')), { autoMemoryEnabled: true });
});
