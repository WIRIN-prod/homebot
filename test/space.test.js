import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseSpace, inSpace, space } from '../lib/space.js';

test('an address names the workspace chosen, unless it names one already', () => {
  assert.equal(inSpace('/api/files?path=a'), '/api/files?path=a', 'your own needs no name');
  chooseSpace('red app');
  assert.equal(space(), 'red app');
  assert.equal(inSpace('/api/files?path=a'), '/api/files?path=a&space=red%20app');
  assert.equal(inSpace('config/skills'), 'config/skills?space=red%20app');
  assert.equal(inSpace('config/mcp?space='), 'config/mcp?space=');
  assert.equal(inSpace('/api/raw?path=a', ''), '/api/raw?path=a');
});
