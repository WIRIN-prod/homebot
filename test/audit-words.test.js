import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { actionWords } from '../lib/audit.js';

test('every recorded action of the agent service has plain words', () => {
  const routes = readFileSync(new URL('../agents/audit.js', import.meta.url), 'utf8').split('\n').filter((l) => /(GET|POST) \//.test(l)).join('\n');
  const names = [...routes.matchAll(/(?::|\?|&&) '([a-z][a-z.-]+)'/g)].map((m) => m[1]);
  assert.ok(names.length > 80);
  assert.deepEqual(names.filter((n) => actionWords(n) === n), []);
  assert.equal(actionWords('something.new'), 'something.new');
});
