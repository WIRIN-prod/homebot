import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuns, KEPT, KEPT_ALL, SILENT, unfit } from '../app-runs.js';

const T = 1_800_000_000_000;
function setup(secrets = []) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'runs-')), 'runs');
  const clock = { now: T };
  const runs = createRuns({ now: () => clock.now });
  return { dir, clock, save: (r) => runs.save(dir, r, secrets), list: () => runs.list(dir), get: (id) => runs.get(dir, id) };
}
const report = (more = {}) => ({
  run: 'r1', seq: T * 1000, trigger: 'page', name: 'GET /api/items', version: 2, status: 'ok', started: T - 10, ended: T,
  steps: [{ name: 'list_items', status: 'ok', started: T - 9, ended: T - 1, input: { q: 'a' }, output: [1], log: 'one\n' }], ...more,
});

test('a report is kept once, and only a newer one replaces it', () => {
  const s = setup();
  s.save(report({ status: 'running', ended: undefined, steps: [] }));
  s.save(report({ seq: T * 1000 + 2 }));
  s.save(report({ seq: T * 1000 + 2 })); // sent again after a restart
  s.save(report({ seq: T * 1000 + 1, status: 'running' })); // late
  assert.equal(s.list().length, 1);
  assert.equal(fs.readdirSync(s.dir).length, 1);
  assert.deepEqual(s.get('r1'), { ...report({ seq: T * 1000 + 2 }), heard: T });
  assert.deepEqual(s.list()[0], { run: 'r1', trigger: 'page', name: 'GET /api/items', version: 2, status: 'ok', started: T - 10, ended: T, steps: 1, failedSteps: 0 });
  assert.equal(s.get('../app'), null);
});

test('a run that stopped reporting is closed as cut off, and a later report still wins', () => {
  const s = setup();
  s.save(report({ status: 'running', ended: undefined, steps: [{ name: 'slow', status: 'running', started: T }] }));
  s.clock.now = T + SILENT - 1;
  assert.equal(s.get('r1').status, 'running');
  s.clock.now = T + SILENT + 1;
  assert.deepEqual([s.get('r1').status, s.get('r1').steps[0].status, s.list()[0].status], ['cut', 'cut', 'cut']);
  s.save(report({ seq: T * 1000 + 5 }));
  assert.equal(s.get('r1').status, 'ok');
  // one that waited in the app's outbox is as old as it says, and one from the future is not
  s.save(report({ run: 'old', seq: (s.clock.now - SILENT - 1) * 1000, status: 'running' }));
  s.save(report({ run: 'future', seq: (s.clock.now + 10 * SILENT) * 1000, status: 'running' }));
  assert.equal(s.get('old').status, 'cut');
  s.clock.now += SILENT + 1;
  assert.equal(s.get('future').status, 'cut');
});

test('the last runs of each trigger are kept, and no more than so many in all', () => {
  const s = setup();
  const add = (i, name) => s.save(report({ run: `${name}-${i}`, name, started: T + i }));
  for (let i = 0; i < KEPT + 5; i++) add(i, 'a');
  add(0, 'b');
  assert.equal(s.list().filter((r) => r.name === 'a').length, KEPT);
  assert.equal(s.get('a-4'), null);
  assert.ok(s.get('a-5') && s.get('b-0'), 'a busy trigger does not push out another');
  for (let i = 0; i < KEPT_ALL; i++) add(100 + i, `route-${i}`);
  assert.equal(fs.readdirSync(s.dir).length, KEPT_ALL);
});

test('what an app says is checked, cut and has no secrets in it', () => {
  const s = setup(['hunter22', 'a"b c']);
  for (const bad of [null, [], 'x', report({ run: '../x' }), report({ run: 5 }), report({ trigger: 'cron' }), report({ seq: 'now' }), report({ status: 'cut' })]) {
    assert.throws(() => s.save(bad), (e) => e.status === 400, JSON.stringify(bad));
  }
  let deep = 'x';
  for (let i = 0; i < 50; i++) deep = [deep];
  s.save(report({
    name: 'n'.repeat(999), extra: 'dropped', error: 'bad key hunter22 in ?k=a%22b%20c', log: 'x'.repeat(1990) + 'hunter22',
    steps: [{ name: 'hunter22', status: 'weird', input: { hunter22: 'say hunter22', q: JSON.stringify({ k: 'a"b c' }) }, output: deep, html: '<b>' },
      { name: 'big', status: 'ok', output: Array(5000).fill('y'.repeat(5000)) }, ...Array(80).fill({ name: 'more', status: 'ok' })],
  }));
  const kept = s.get('r1'), text = JSON.stringify(kept);
  assert.doesNotMatch(text, /hunter|a%22b|a\\+"b c|dropped|<b>/);
  assert.match(kept.error, /bad key ••• in \?k=•••/);
  assert.equal(kept.name.length, 200);
  assert.equal(kept.steps.length, 50);
  assert.equal(kept.steps[0].status, 'failed');
  assert.ok(text.length < 200_000, String(text.length));
  // a key called __proto__ stays a plain key
  s.save(report({ run: 'p', steps: [{ name: 'p', status: 'ok', input: JSON.parse('{"__proto__": {"a": 1}}') }] }));
  assert.deepEqual(Object.keys(s.get('p').steps[0].input), ['__proto__']);
});

test('steps that repeat or run side by side may come in any order; an unknown step or trigger may not', () => {
  const nodes = [{ id: 'n1', step: 'a', groups: ['loop1'] }, { id: 'n2', step: 'b', groups: ['loop1'] }, { id: 'n3', step: 'c', loose: true }];
  const graph = { paths: [{ name: 'run', nodes, edges: [{ from: 'start', to: 'n1' }, { from: 'n1', to: 'n2' }, { from: 'start', to: 'n3' }] }] };
  const run = (name, ...steps) => unfit(graph, { name, steps: steps.map((s) => ({ name: s })) });
  assert.equal(run('run', 'a', 'b', 'a', 'b'), '');
  assert.equal(run('run', 'c', 'a'), '');
  assert.equal(run('run', 'a', 'c'), '');
  assert.match(run('run', 'z'), /step z/);
  assert.match(run('other', 'a'), /no such trigger/);
});
