import test from 'node:test';
import assert from 'node:assert/strict';
import { agentStats, applyEvent, bashBlock, homebotCommand, libraryPath, linkTarget, METERED, modelGroups, modesFor, hasOpencodeAuto, needsAutoOk, PROVIDERS, splitBash, startAgent, switchSteps } from '../lib/chat.js';

test('live events build up the conversation', () => {
  let v = applyEvent(null, { type: 'snapshot', items: [{ id: 'a', kind: 'user', text: 'hi' }], asks: [], state: 'idle', mode: 'ask' });
  v = applyEvent(v, { type: 'state', state: 'working' });
  v = applyEvent(v, { type: 'item', item: { id: 'b', kind: 'assistant', text: '' } });
  v = applyEvent(v, { type: 'delta', id: 'b', text: 'Hel' });
  v = applyEvent(v, { type: 'delta', id: 'b', text: 'lo' });
  v = applyEvent(v, { type: 'delta', id: 'gone', text: 'x' });
  v = applyEvent(v, { type: 'item', item: { id: 'a', kind: 'user', text: 'hi there' } });
  v = applyEvent(v, { type: 'asks', asks: [{ id: 'q' }] });
  assert.deepEqual(v.items.map((i) => i.text), ['hi there', 'Hello']);
  assert.equal(v.state, 'working');
  assert.equal(v.asks.length, 1);
});

test('files inside the library open there; others do not', () => {
  assert.equal(libraryPath('/home/w1', '/home/w1/app/a.js'), 'app/a.js');
  assert.equal(libraryPath('/home/w1/', 'app/a.js', '/home/w1/x'), 'x/app/a.js');
  assert.equal(libraryPath('/home/w1', '/home/w10/a.js'), null);
  assert.equal(libraryPath('/home/w1', '/home/w1/../etc/passwd'), null);
  assert.equal(libraryPath('/home/w1', '/etc/passwd'), null);
});

test('links: web ones open outside, file ones open in the library, anything else is not a link', () => {
  assert.deepEqual(linkTarget('/home/w1', 'https://example.com/a'), { url: 'https://example.com/a' });
  assert.deepEqual(linkTarget('/home/w1', '/home/w1/app/a%20b.js:12', ''), { file: 'app/a b.js' });
  assert.deepEqual(linkTarget('/home/w1', 'src/a.js#L3', '/home/w1/app'), { file: 'app/src/a.js' });
  assert.deepEqual(linkTarget('/home/w1', '/etc/passwd', ''), {});
  assert.deepEqual(linkTarget('/home/w1', '', '/home/w1'), {});
  assert.deepEqual(linkTarget('/home/w1', '//evil.example/x', '/home/w1'), {});
});

test('what a subagent did is merged in when its card is opened, and the count survives updates', () => {
  const card = { id: 'A', kind: 'tool', agent: {}, status: 'running', inside: { steps: 2, tools: 2 } };
  let view = applyEvent(null, { type: 'snapshot', items: [card], asks: [], state: 'working', mode: 'ask' });
  view = applyEvent(view, { type: 'item', item: { id: 'c3', kind: 'tool', parent: 'A' } }); // arrives live, before opening
  view = applyEvent(view, { type: 'inside', parent: 'A', items: [{ id: 'c1', kind: 'tool', parent: 'A' }, { id: 'c2', kind: 'tool', parent: 'A' }] });
  assert.deepEqual(view.items.map((i) => i.id), ['A', 'c1', 'c2', 'c3']);
  assert.equal(view.items[0].inside.loaded, true);
  view = applyEvent(view, { type: 'item', item: { id: 'A', kind: 'tool', agent: {}, status: 'ok' } });
  assert.equal(view.items[0].inside.steps, 2);
  assert.equal(agentStats(view.items[0], []), '2 tools');
});

test('older messages go in front, and stay through a reconnect', () => {
  const snap = (ids, older) => ({ type: 'snapshot', items: ids.map((id) => ({ id })), older, asks: [], state: 'idle', mode: 'ask' });
  let view = applyEvent(null, snap(['c', 'd'], 'c'));
  assert.equal(view.older, 'c');
  view = applyEvent(view, { type: 'older', items: [{ id: 'a' }, { id: 'b' }], older: '' });
  assert.deepEqual([view.items.map((i) => i.id), view.older], [['a', 'b', 'c', 'd'], '']);
  view = applyEvent(view, snap(['c', 'd', 'e'], 'c'));
  assert.deepEqual([view.items.map((i) => i.id), view.older], [['a', 'b', 'c', 'd', 'e'], '']);
});

test('! output travels as Claude Code bash tags and is split back out for the screen', () => {
  const sent = `${bashBlock({ command: 'ls', output: 'a\nb', exit: 0 })}\n${bashBlock({ command: 'false', output: '', exit: 1 })}\n\nwhat now`;
  assert.match(sent, /^<bash-input>ls<\/bash-input>\n<bash-stdout>a\nb<\/bash-stdout>/);
  const { runs, text } = splitBash(sent);
  assert.deepEqual(runs, [{ command: 'ls', output: 'a\nb' }, { command: 'false', output: '\n[exit 1]' }]);
  assert.equal(text, 'what now');
  assert.deepEqual(splitBash('plain <bash-input>x</bash-input>'), { runs: [], text: 'plain <bash-input>x</bash-input>' }, 'only at the start');
  assert.deepEqual(splitBash('<bash-input>pwd</bash-input>\n<bash-stdout>/x</bash-stdout><bash-stderr>warn</bash-stderr>').runs, [{ command: 'pwd', output: '/x\nwarn' }], 'as Claude Code itself writes them');
});

test('OpenCode is a third agent, whose Auto says that nothing checks the commands', () => {
  assert.equal(PROVIDERS.opencode, 'OpenCode');
  const auto = (provider) => modesFor(provider).find(([value]) => value === 'auto')?.[1];
  assert.equal(auto('claude'), 'Auto');
  assert.equal(auto('opencode'), 'Auto (no safety check)');
  assert.equal(auto('codex'), undefined);
  assert.ok(!METERED.includes('opencode'), 'no subscription, no meters');
});

test('only choosing OpenCode’s Auto for the first time asks to be sure', () => {
  assert.equal(needsAutoOk('opencode', 'auto', false), true);
  assert.equal(needsAutoOk('opencode', 'auto', true), false);
  assert.equal(needsAutoOk('opencode', 'edits', false), false);
  assert.equal(needsAutoOk('claude', 'auto', false), false);
});

test('a new chat starts with an agent that is set up', () => {
  assert.equal(startAgent('', ['opencode']), 'opencode');
  assert.equal(startAgent('claude', ['codex', 'opencode']), 'codex'); // the one you used last is not set up any more
  assert.equal(startAgent('codex', ['claude', 'codex']), 'codex');
  assert.equal(startAgent('codex', []), 'codex'); // nobody knows yet what is set up
  assert.equal(startAgent('gone', []), 'claude');
});

test('models are grouped by their provider, in the order they come', () => {
  const models = [{ value: '' }, { value: 'a/1', group: 'Acme' }, { value: 'b/1', group: 'Bolt' }, { value: 'a/2', group: 'Acme' }];
  assert.deepEqual(modelGroups(models).map(([name, list]) => [name, list.map((m) => m.value)]), [['', ['']], ['Acme', ['a/1', 'a/2']], ['Bolt', ['b/1']]]);
});

test('/mcp is not offered to OpenCode, which Homebot cannot give servers yet', () => {
  assert.equal(homebotCommand('/mcp list', 'opencode', '/tmp'), null);
  assert.deepEqual(homebotCommand('/mcp list', 'codex', '/tmp'), { open: 'mcp' });
});

test('a workflow’s Claude steps move to OpenCode in one go', () => {
  const node = (more) => ({ id: 'a', provider: 'claude', model: 'opus', effort: 'high', skills: ['x'], mode: 'edits', system: 'Be brief.', allow: ['Bash'], turns: 5, prompt: 'p', ...more });
  const wf = { id: 'w', nodes: [node(), node({ id: 'b', mode: 'read' }), node({ id: 'c', provider: 'codex' })] };
  const [a, b, c] = switchSteps(wf, 'claude', 'opencode').nodes;
  assert.deepEqual(a, { id: 'a', provider: 'opencode', model: '', effort: '', skills: [], mode: 'auto', system: 'Be brief.', prompt: 'p' });
  assert.equal(b.mode, 'read');
  assert.deepEqual(c, wf.nodes[2]);
  assert.equal(wf.nodes[0].provider, 'claude', 'the workflow given is not changed');
});

test('a workflow with an OpenCode step in Auto is one to confirm when saved', () => {
  assert.equal(hasOpencodeAuto({ nodes: [{ provider: 'claude', mode: 'auto' }, { provider: 'opencode', mode: 'auto' }] }), true);
  assert.equal(hasOpencodeAuto({ nodes: [{ provider: 'claude', mode: 'auto' }, { provider: 'opencode', mode: 'read' }] }), false);
});
