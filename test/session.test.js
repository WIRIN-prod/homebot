import test from 'node:test';
import assert from 'node:assert/strict';
import { agentStats, changeCounts, insideOf, pairs, planOf, splitCommand, tasksOf, transcript } from '../lib/chat.js';

const agent = (id, status = 'ok', more = {}) => ({ id, kind: 'tool', name: 'Agent', status, agent: {}, ...more });
const tool = (id, more = {}) => ({ id, kind: 'tool', name: 'Bash', status: 'ok', ...more });

test('a subagent stays in view and its steps are kept with it', () => {
  const items = [{ id: 'u', kind: 'user', text: 'go' }, tool('a'), agent('G'), tool('i1', { parent: 'G' }), { id: 'i2', kind: 'assistant', text: 'in', parent: 'G' }, tool('b'), tool('c')];
  assert.deepEqual(transcript(items, true).map((r) => r.steps ? r.steps.map((i) => i.id).join() : r.id), ['u', 'a', 'G', 'b,c']);
  assert.deepEqual(insideOf(items).get('G').map((i) => i.id), ['i1', 'i2']);
  assert.equal(agentStats(items[2], insideOf(items).get('G')), '1 tool');
  assert.equal(agentStats(agent('x', 'ok', { agent: { tools: 3, ms: 95_000 } })), '3 tools · 1m 35s');
});

test('tasks list running ones first', () => {
  assert.deepEqual(tasksOf([agent('1'), { id: 't', kind: 'task', status: 'running' }, agent('2'), tool('x')]).map((t) => t.id), ['t', '2', '1']);
});

test('the plan comes from either kind of to-do tool, or an approved plan', () => {
  assert.deepEqual(planOf([tool('1', { todos: [{ text: 'a', status: 'completed' }] })]).steps, [{ text: 'a', status: 'completed' }]);
  const built = [tool('1', { todo: { subject: 'one' }, output: 'Task #4 created' }), tool('2', { todo: { subject: 'two' }, output: 'Task #5 created' }), tool('3', { todo: { id: '4', status: 'completed' } }), tool('4', { todo: { id: '5', status: 'deleted' } })];
  assert.deepEqual(planOf(built).steps, [{ text: 'one', status: 'completed' }]);
  assert.deepEqual(planOf([tool('1', { plan: 'do it' })]), { steps: [], text: 'do it' });
});

test('changes are counted; commands and variables are read as typed', () => {
  assert.deepEqual(changeCounts({ status: '## main\n M a\n?? b\n', diff: '--- a\n+++ b\n+one\n-two\n+three\n' }), { files: 2, added: 2, removed: 1 });
  assert.deepEqual(splitCommand(`npx -y pkg --name "two words" --x='a b'`), ['npx', '-y', 'pkg', '--name', 'two words', '--x=a b']);
  assert.deepEqual(pairs('A=1\n\n B = x=y \n', '='), { A: '1', B: 'x=y' });
  assert.deepEqual(pairs('Authorization: Bearer a:b', ':'), { Authorization: 'Bearer a:b' });
});
