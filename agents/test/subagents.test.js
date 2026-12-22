import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeProvider, claudeReader } from '../claude.js';
import { createHub } from '../hub.js';

const collect = () => { const items = new Map(); return [items, claudeReader((e) => { if (e.type === 'item') items.set(e.item.id, e.item); })]; };
const call = (id, input = { description: 'Read two files', subagent_type: 'general-purpose', prompt: 'read a and b' }) => ({ type: 'assistant', uuid: `m-${id}`, message: { id: `msg-${id}`, content: [{ type: 'tool_use', id, name: 'Agent', input }] } });
const child = (parent, uuid, content, type = 'assistant') => ({ type, uuid, parent_tool_use_id: parent, message: { id: uuid, content } });
const system = (subtype, fields) => ({ type: 'system', subtype, ...fields });
const result = (id, text) => ({ type: 'user', uuid: `r-${id}`, message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });

test('a subagent keeps its own steps, progress and answer under the call that started it', () => {
  const [items, read] = collect();
  read(call('A'));
  read(system('task_started', { task_id: 'k1', tool_use_id: 'A', description: 'Read two files', subagent_type: 'general-purpose' }));
  read(child('A', 'p', 'read a and b', 'user')); // its instructions are not a message from you
  read(system('task_progress', { task_id: 'k1', tool_use_id: 'A', description: 'Reading a.txt', usage: { total_tokens: 10, tool_uses: 1, duration_ms: 1200 } }));
  read(child('A', 'c1', [{ type: 'tool_use', id: 'R', name: 'Read', input: { file_path: '/w/a.txt' } }]));
  read(child('A', 'c2', [{ type: 'tool_result', tool_use_id: 'R', content: 'alpha' }], 'user'));
  read(child('A', 'c3', [{ type: 'text', text: 'alpha it is' }]));
  assert.deepEqual([items.get('A').status, items.get('A').agent.activity, items.get('A').agent.type, items.get('A').agent.task], ['running', 'Reading a.txt', 'general-purpose', 'k1']);
  read(system('task_notification', { task_id: 'k1', tool_use_id: 'A', status: 'completed', usage: { total_tokens: 20, tool_uses: 2, duration_ms: 2800 } }));
  read(result('A', 'alpha it is'));
  const agent = items.get('A');
  assert.deepEqual([agent.status, agent.agent.tools, agent.agent.ms, agent.agent.prompt, agent.summary], ['ok', 2, 2800, 'read a and b', 'Read two files']);
  assert.deepEqual([...items.values()].filter((i) => i.parent === 'A').map((i) => [i.kind, i.name || i.text, i.status || '']), [['tool', 'Read', 'ok'], ['assistant', 'alpha it is', '']]);
  assert.equal([...items.values()].some((i) => i.kind === 'task' || i.kind === 'user'), false);
});

test('a background subagent stays running after its call returns', () => {
  const [items, read] = collect();
  read(call('A'));
  read(system('task_started', { task_id: 'k', tool_use_id: 'A', description: 'x', subagent_type: 'general-purpose', is_backgrounded: true }));
  read(result('A', 'Async agent launched'));
  assert.equal(items.get('A').status, 'running');
  read(system('task_notification', { task_id: 'k', tool_use_id: 'A', status: 'failed', summary: 'gave up' }));
  assert.deepEqual([items.get('A').status, items.get('A').output], ['error', 'gave up']);
});

test('only commands in the background get a task line', () => {
  const [items, read] = collect();
  read(system('task_started', { task_id: 'f', description: 'npm test', is_backgrounded: false }));
  read(system('task_notification', { task_id: 'f', status: 'completed' }));
  assert.equal(items.size, 0);
  read(system('task_started', { task_id: 'b', description: 'npm run dev', is_backgrounded: false }));
  read(system('task_updated', { task_id: 'b', patch: { is_backgrounded: true } }));
  assert.deepEqual([items.get('task:b').text, items.get('task:b').status], ['npm run dev', 'running']);
});

test('the plan is read from the to-do tools', () => {
  const [items, read] = collect();
  const use = (id, name, input) => ({ type: 'assistant', uuid: id, message: { id, content: [{ type: 'tool_use', id, name, input }] } });
  read(use('1', 'TodoWrite', { todos: [{ content: 'one', status: 'completed' }] }));
  read(use('2', 'TaskCreate', { subject: 'two' }));
  read(use('3', 'TaskUpdate', { taskId: '1', status: 'in_progress' }));
  read(use('4', 'ExitPlanMode', { plan: '# do it' }));
  assert.deepEqual(items.get('1').todos, [{ text: 'one', status: 'completed' }]);
  assert.equal(items.get('2').todo.subject, 'two');
  assert.deepEqual(items.get('3').todo, { id: '1', status: 'in_progress', subject: undefined });
  assert.equal(items.get('4').plan, '# do it');
});

test('history brings the subagents back, and asks for their messages to be forwarded live', async () => {
  let options;
  const sdk = {
    getSessionMessages: async () => [call('A'), result('A', 'done')],
    listSubagents: async () => ['agent1'],
    getSubagentMessages: async (s, a) => [child('A', `${a}-1`, [{ type: 'text', text: 'inside' }])],
    query: ({ options: o }) => { options = o; return { async *[Symbol.asyncIterator]() {}, close() {} }; },
  };
  const provider = claudeProvider(sdk);
  assert.deepEqual((await provider.history('s')).map((i) => [i.id, i.parent || '', i.status || '']), [['A', '', 'ok'], ['t:agent1-1:0', 'A', '']]);
  await provider.open({ cwd: '/tmp', mode: 'ask', emit() {}, ask() {} });
  assert.equal(options.forwardSubagentText, true);
});

test('a forked skill helper\'s prompts never show as your messages', async () => {
  const sdk = {
    getSessionMessages: async () => [{ type: 'user', uuid: 'u1', message: { content: 'Do a code review' } }],
    listSubagents: async () => ['fork1'],
    // a forked skill's helper: its prompts carry no parent call
    getSubagentMessages: async () => [{ type: 'user', uuid: 'f1', message: { content: 'Review target: main' } },
      { type: 'user', uuid: 'f2', message: { content: [{ type: 'text', text: 'The first list is in' }] } },
      { type: 'assistant', uuid: 'f3', message: { id: 'f3', content: [{ type: 'text', text: 'findings' }] } }],
  };
  const users = (await claudeProvider(sdk).history('s')).filter((i) => i.kind === 'user').map((i) => i.text);
  assert.deepEqual(users, ['Do a code review']);
});

test('a screen gets the newest messages without what subagents did inside, and asks for that by card', async () => {
  const history = [{ id: 'A', kind: 'tool', name: 'Agent', agent: {} },
    ...Array.from({ length: 900 }, (_, n) => ({ id: `c${n}`, kind: n % 2 ? 'tool' : 'assistant', text: 'inner', parent: 'A' })),
    { id: 'B', kind: 'tool', name: 'Agent', agent: {}, parent: 'A' }, { id: 'b1', kind: 'assistant', text: 'deeper', parent: 'B' },
    { id: 'm', kind: 'assistant', text: 'outer' }];
  let reads = 0;
  const provider = { list: async () => [{ id: 'x', cwd: '/tmp', title: 't', created: 1 }], history: async () => { reads++; return history; } };
  const hub = createHub({ claude: provider }, { cacheMs: 0 });
  let first;
  (await hub.subscribe('claude:x', (e) => { first ||= e; }))();
  assert.deepEqual(first.items.map((i) => i.id), ['A', 'B', 'm'], 'cards stay, so the session panel can list them');
  assert.deepEqual(first.items[0].inside, { steps: 901, tools: 451 });
  const inner = await hub.inside('claude:x', 'A');
  assert.equal(inner.length, 200, 'the latest of a long run');
  assert.deepEqual([inner.at(-1).id, inner.at(-1).inside], ['B', { steps: 1, tools: 0 }]);
  assert.deepEqual((await hub.inside('claude:x', 'B')).map((i) => i.id), ['b1']);
  assert.equal(reads, 1, 'opening a card does not read the transcript again');
  hub.close();
});

test('the / list leaves out commands that do nothing here, and keeps aliases and hints', async () => {
  let end;
  const sdk = { query: () => ({ supportedModels: async () => [], close() { end?.(); },
    supportedCommands: async () => [{ name: 'usage', description: 'Show usage', argumentHint: '', aliases: ['cost', 'stats'] },
      { name: 'model', description: 'Set the model', argumentHint: '<model>' }, { name: 'fast', description: 'Toggle fast mode' },
      { name: 'focus', description: 'Focus view' }, { name: '__remote-workflow', description: 'server only' }] }) };
  const { commands } = await claudeProvider(sdk).catalog('/tmp');
  assert.deepEqual(commands, [{ insert: '/usage ', name: '/usage', description: 'Show usage', aliases: ['cost', 'stats'] },
    { insert: '/model ', name: '/model', description: 'Set the model', hint: '<model>' }]);
});
