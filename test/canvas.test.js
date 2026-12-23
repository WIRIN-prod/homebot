import test from 'node:test';
import assert from 'node:assert/strict';
import { CARD, ROW, layout, runState, sayCron, took } from '../lib/canvas.js';

const node = (id, step, more) => ({ id, step, ...more });
const edge = (from, to, label) => ({ from, to, ...(label ? { label } : {}) });
const flow = (name, nodes, edges, triggers = [{ type: 'hand' }]) => ({ type: 'flow', name, nodes, edges, triggers });
const chain = (name, ...steps) => flow(name, steps.map((s, i) => node(`n${i + 1}`, s)), steps.map((_, i) => edge(i ? `n${i}` : 'start', `n${i + 1}`)));
const at = (g, id) => g.nodes.find((n) => n.id === id);
// no card or its name may touch another: each takes a whole cell
const overlaps = (g) => g.nodes.flatMap((a, i) => g.nodes.slice(i + 1).filter((b) => Math.abs(a.x - b.x) < CARD && Math.abs(a.y - b.y) < ROW).map((b) => `${a.id} ${b.id}`));

test('a chain runs left to right on one line, from its trigger', () => {
  const g = layout({ paths: [chain('run', 'a', 'b', 'c')] });
  assert.deepEqual(g.nodes.map((n) => [n.id, n.y]), [['0:t0', 0], ['0:n1', 0], ['0:n2', 0], ['0:n3', 0]]);
  assert.ok(at(g, '0:t0').x < at(g, '0:n1').x && at(g, '0:n1').x < at(g, '0:n2').x);
});

test('branches go under the main line, and a connection that skips a column gets its own room', () => {
  // a, then b only sometimes, then c
  const g = layout({ paths: [flow('run', [node('n1', 'a'), node('n2', 'b'), node('n3', 'c')], [edge('start', 'n1'), edge('n1', 'n2', 'x > 1'), edge('n1', 'n3', 'else'), edge('n2', 'n3')])] });
  assert.equal(at(g, '0:n2').y, 0);
  assert.equal(at(g, '0:n3').y, 0);
  const skip = g.edges.find((e) => e.label === 'else');
  assert.equal(skip.rows.length, 1, 'one column is passed');
  assert.ok(skip.rows[0] >= ROW, 'below the card it passes');
});

test('several triggers are separate lanes, and a flow’s triggers are each a node', () => {
  const g = layout({ paths: [
    { type: 'page', name: 'GET /api/x', nodes: [node('n1', 'a')], edges: [edge('start', 'n1')], triggers: [{ type: 'page', method: 'GET', path: '/api/x' }] },
    flow('run', [node('n1', 'a')], [edge('start', 'n1')], [{ type: 'schedule', cron: '0 7 * * *', timezone: 'UTC' }, { type: 'webhook', on: false }, { type: 'hand' }]),
  ] });
  assert.deepEqual(g.nodes.filter((n) => n.path === 1 && n.trigger).map((n) => [n.name, n.note]), [['Schedule', 'Every day at 07:00'], ['Webhook', 'Off'], ['By hand', 'run']]);
  assert.equal(g.edges.filter((e) => e.target === '1:n1').length, 3);
  assert.ok(Math.min(...g.nodes.filter((n) => n.path === 1).map((n) => n.y)) >= at(g, '0:n1').y + ROW);
  assert.deepEqual(overlaps(g), []);
});

test('a graph with many branches and merges has no overlaps and every connection goes rightwards', () => {
  const nodes = Array.from({ length: 30 }, (_, i) => node(`n${i + 1}`, `s${i + 1}`));
  const edges = [edge('start', 'n1')];
  for (let i = 2; i <= 30; i++) for (const from of new Set([Math.ceil(i / 2), Math.max(1, i - 7)])) edges.push(edge(`n${from}`, `n${i}`));
  const g = layout({ paths: [flow('run', nodes, edges), chain('other', 'a')] });
  assert.deepEqual(overlaps(g), []);
  for (const e of g.edges) assert.ok(at(g, e.source).x < at(g, e.target).x, e.id);
  assert.equal(g.edges.length, edges.length + 1);
});

test('connections going to the same step share the row they pass by on', () => {
  // any of a, b, c may fail, and x handles it
  const g = layout({ paths: [flow('run', [node('n1', 'a'), node('n2', 'b'), node('n3', 'c'), node('n4', 'd'), node('n5', 'x')],
    [edge('start', 'n1'), edge('n1', 'n2'), edge('n2', 'n3'), edge('n3', 'n4'), edge('n1', 'n5', 'on error'), edge('n2', 'n5', 'on error'), edge('n3', 'n5', 'on error')])] });
  assert.equal(g.height, 2 * ROW);
  assert.deepEqual(new Set(g.edges.filter((e) => e.label).flatMap((e) => e.rows)), new Set([ROW]));
  assert.deepEqual(overlaps(g), []);
});

test('no paths draws nothing', () => assert.deepEqual(layout({ paths: [] }), { nodes: [], edges: [], width: 0, height: 0 }));

const ran = (status, steps, more) => ({ run: 'r', name: 'run', trigger: 'hand', status, started: 1000, ...(status === 'running' ? {} : { ended: 4000 }), steps, ...more });
const s = (name, status = 'ok', ms = 1000) => ({ name, status, ms });
const states = (graph, run) => Object.fromEntries(Object.entries(runState(graph, run)).map(([id, v]) => [id, v.state]));

test('a run colours the steps of its own lane: done, running, and nothing yet for the rest', () => {
  const graph = { paths: [chain('run', 'a', 'b', 'c'), chain('other', 'a')] };
  assert.deepEqual(states(graph, ran('running', [s('a'), s('b', 'running')])), { '0:t0': 'running', '0:n1': 'ok', '0:n2': 'running' });
});

test('after a run, a step that did not run is skipped, and a failed one says so', () => {
  const graph = { paths: [chain('run', 'a', 'b', 'c')] };
  const got = runState(graph, ran('failed', [s('a'), { name: 'b', status: 'failed', ms: 20, error: 'boom' }]));
  assert.deepEqual(Object.values(got).map((v) => v.state), ['failed', 'ok', 'failed', 'skipped']);
  assert.equal(got['0:n2'].error, 'boom');
  assert.equal(got['0:n1'].ms, 1000);
  assert.equal(got['0:t0'].ms, 3000);
});

test('a run cut off counts as failed; with steps left out of the record nothing is called skipped', () => {
  const graph = { paths: [chain('run', 'a', 'b')] };
  assert.deepEqual(states(graph, ran('cut', [s('a', 'cut')])), { '0:t0': 'failed', '0:n1': 'failed', '0:n2': 'skipped' });
  assert.deepEqual(states(graph, ran('ok', [s('a')], { dropped: 3 })), { '0:t0': 'ok', '0:n1': 'ok' });
});

test('a step used twice is told apart by what ran before it; in a loop it counts its runs', () => {
  const graph = { paths: [flow('run', [node('n1', 'a'), node('n2', 'send'), node('n3', 'b', { repeats: true }), node('n4', 'send')],
    [edge('start', 'n1'), edge('n1', 'n2'), edge('n2', 'n3'), edge('n3', 'n4')])] };
  const got = runState(graph, ran('ok', [s('a'), s('send'), s('b'), s('b', 'failed'), s('b'), s('send')]));
  assert.deepEqual(['0:n2', '0:n3', '0:n4'].map((id) => [got[id].state, got[id].count, got[id].ms]), [['ok', 1, 1000], ['failed', 3, 3000], ['ok', 1, 1000]]);
  assert.deepEqual(['0:n2', '0:n3', '0:n4'].map((id) => got[id].at), [[1], [2, 3, 4], [5]]); // which of the run's steps the panel shows
});

test('the branch not taken is skipped', () => {
  const graph = { paths: [flow('run', [node('n1', 'a'), node('n2', 'b'), node('n3', 'c'), node('n4', 'd')],
    [edge('start', 'n1'), edge('n1', 'n2', 'x'), edge('n1', 'n3', 'else'), edge('n2', 'n4'), edge('n3', 'n4')])] };
  assert.deepEqual(states(graph, ran('ok', [s('a'), s('c'), s('d')])), { '0:t0': 'ok', '0:n1': 'ok', '0:n2': 'skipped', '0:n3': 'ok', '0:n4': 'ok' });
});

test('only the trigger that started the run is marked', () => {
  const graph = { paths: [flow('run', [node('n1', 'a')], [edge('start', 'n1')], [{ type: 'schedule', cron: '0 7 * * *' }, { type: 'webhook', on: true }, { type: 'hand' }])] };
  assert.deepEqual(Object.keys(runState(graph, ran('ok', [s('a')], { trigger: 'webhook' }))), ['0:t1', '0:n1']);
  // a job a page started has no kind of its own in the record: the first trigger stands for it
  assert.deepEqual(Object.keys(runState(graph, ran('ok', [s('a')], { trigger: 'page' }))), ['0:t0', '0:n1']);
});

test('no run, or a run of a trigger this graph does not have, colours nothing', () => {
  const graph = { paths: [chain('run', 'a')] };
  assert.deepEqual(runState(graph, null), {});
  assert.deepEqual(runState(graph, ran('ok', [], { name: 'gone' })), {});
});

test('how long it took, and a schedule in words', () => {
  assert.deepEqual([4, 850, 1200, 59_400, 125_000].map(took), ['4 ms', '850 ms', '1.2 s', '59 s', '2 min']);
  assert.equal(sayCron('0 9 * * 1-5'), 'Weekdays at 09:00');
});
