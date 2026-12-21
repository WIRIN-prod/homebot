const test = require('node:test');
const assert = require('node:assert/strict');

const pane = (id, state, extra = {}) => ({ id, index: 0, active: true, agent: state ? { agent: 'claude', state, since: 1000 } : null, prompt: null, status: null, ...extra });
const session = (name, ...windows) => ({ name, activity: 0, views: {}, windows: windows.map((panes, index) => ({ index, name: `w${index}`, active: index === 0, panes })) });

test('agents are listed in a fixed order by session, window and pane, never by activity or state', async () => {
  const { listAgents } = await import('../lib/terminal/agents.js');
  const list = listAgents([
    { ...session('web10', [pane('%1', 'blocked', { prompt: { question: 'Proceed?' } })]), activity: 99 },
    session('web2', [pane('%2', 'working', { status: { last: 'Reading files' } })], [pane('%3', null)], [pane('%4', 'idle')]),
  ]);
  assert.deepEqual(list.map((a) => [a.session, a.window, a.state, a.line]), [
    ['web2', 0, 'working', 'Reading files'], ['web2', 2, 'idle', ''], ['web10', 0, 'blocked', 'Proceed?'],
  ]);
});

test('notifies when an agent starts needing you or finishes, not for what was already so', async () => {
  const { listAgents, agentNews } = await import('../lib/terminal/agents.js');
  const at = (a, b) => listAgents([session('x', [pane('%1', a)]), session('y', [pane('%2', b)])]);
  let step = agentNews(null, at('blocked', 'working'));
  assert.deepEqual(step.news, []); // first read: not news
  step = agentNews(step.seen, at('blocked', 'working'));
  assert.deepEqual(step.news, []);
  step = agentNews(step.seen, at('working', 'done'));
  assert.deepEqual(step.news.map((n) => [n.session, n.kind]), [['y', 'done']]);
  step = agentNews(step.seen, at('blocked', 'done'));
  assert.deepEqual(step.news.map((n) => [n.session, n.kind]), [['x', 'blocked']]);
  step = agentNews(step.seen, at('idle', 'idle')); // answered, then idle: only work finishing is news
  assert.deepEqual(step.news, []);
});

test('renaming a session does not repeat its notification', async () => {
  const { listAgents, agentNews } = await import('../lib/terminal/agents.js');
  const first = agentNews(null, listAgents([session('a', [pane('%1', 'blocked')])]));
  assert.deepEqual(agentNews(first.seen, listAgents([session('b', [pane('%1', 'blocked')])])).news, []);
});
