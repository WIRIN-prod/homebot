import test from 'node:test';
import assert from 'node:assert/strict';
import { homebotCommand, noImages, runHomebotCommand, sessionCommand } from '../lib/chat.js';

const run = (text, provider = 'claude') => homebotCommand(text, provider, '/work');

test('what is not one of Homebot’s commands goes to the agent', () => {
  for (const text of ['hello', '/compact', '/pluginfoo', 'see /mcp', '/review the diff']) assert.equal(run(text), null);
  assert.equal(run('/plugin', 'codex'), null);
});

test('/plugin and /mcp alone open their screens', () => {
  for (const text of ['/plugin', '/plugins', '/plugin list', '/plugin marketplace']) assert.deepEqual(run(text), { open: 'plugins' });
  for (const text of ['/mcp', '/mcp list ']) assert.deepEqual(run(text), { open: 'mcp' });
});

test('plugin commands do what the terminal’s would', () => {
  assert.deepEqual(run('/plugin install charts@market').plugin, { action: 'install', id: 'charts@market' });
  assert.deepEqual(run('/plugins uninstall charts@market').plugin, { action: 'uninstall', id: 'charts@market' });
  assert.deepEqual(run('/plugin marketplace add owner/repo').plugin, { action: 'marketplaceAdd', source: 'owner/repo' });
  assert.deepEqual(run('/plugin marketplace remove market').plugin, { action: 'marketplaceRemove', id: 'market' });
  assert.match(run('/plugin install').error, /name/);
  assert.match(run('/plugin frobnicate x').error, /install/);
});

test('mcp add takes the forms the terminal does', () => {
  assert.deepEqual(run('/mcp add notes -- npx -y notes-server --port 3').mcpAdd,
    { name: 'notes', type: 'stdio', command: 'npx', args: ['-y', 'notes-server', '--port', '3'], url: '', env: {}, headers: {}, agents: ['claude'], scope: 'local', cwd: '/work' });
  const web = run('/mcp add --transport http --scope user -H "Authorization: Bearer abc" docs https://example.com/mcp').mcpAdd;
  assert.deepEqual([web.name, web.type, web.url, web.scope, web.headers], ['docs', 'http', 'https://example.com/mcp', 'user', { Authorization: 'Bearer abc' }]);
  assert.deepEqual(run('/mcp add -e KEY=a=b srv -- run').mcpAdd.env, { KEY: 'a=b' });
  assert.deepEqual(run('/mcp add srv -- run', 'codex').mcpAdd.agents, ['codex']);
  assert.deepEqual(run('claude mcp add srv -- run'), null);
  assert.equal(run('/mcp remove notes').mcpRemove, 'notes');
  assert.match(run('/mcp add onlyname').error, /\/mcp add/);
  assert.match(run('/mcp add --wat x y').error, /--wat/);
});

const fakeApi = (servers) => {
  const calls = [];
  return { calls, api: async (path, body) => { calls.push([path, body]); return body ? {} : { servers }; } };
};

test('plugin and mcp commands go to the settings routes', async () => {
  const { calls, api } = fakeApi([]);
  await runHomebotCommand({ plugin: { action: 'install', id: 'a@b' } }, 'claude', '/p', api);
  await runHomebotCommand({ mcpAdd: { name: 'x' } }, 'claude', '/p', api);
  assert.deepEqual(calls, [['config/plugins', { action: 'install', id: 'a@b' }], ['config/mcp', { name: 'x' }]]);
});

test('/mcp remove takes only this agent’s server that this folder can see', async () => {
  const { calls, api } = fakeApi([
    { agent: 'codex', name: 'x', scope: 'user', cwd: '' },
    { agent: 'claude', name: 'x', scope: 'local', cwd: '/other' },
    { agent: 'claude', name: 'x', scope: 'local', cwd: '/p' },
  ]);
  await runHomebotCommand({ mcpRemove: 'x' }, 'claude', '/p', api);
  assert.deepEqual(calls[1], ['config/mcp/remove', { agent: 'claude', name: 'x', scope: 'local', cwd: '/p' }]);
});

test('/mcp remove says when there is nothing, or more than one, by that name', async () => {
  const none = fakeApi([]);
  await assert.rejects(runHomebotCommand({ mcpRemove: 'x' }, 'claude', '/p', none.api), /No server called x/);
  const two = fakeApi([{ agent: 'claude', name: 'x', scope: 'user', cwd: '' }, { agent: 'claude', name: 'x', scope: 'local', cwd: '/p' }]);
  await assert.rejects(runHomebotCommand({ mcpRemove: 'x' }, 'claude', '/p', two.api), /more than one/);
  assert.equal(two.calls.length, 1);
});

test('/ticket (New ticket) asks the agent for one ticket through ticket_create, with your extra words', async () => {
  const { TICKET, ticketAsk } = await import('../lib/chat.js');
  assert.ok(TICKET.test('/ticket') && TICKET.test('/ticket make it small') && !TICKET.test('/tickets') && !TICKET.test('a /ticket'));
  assert.match(ticketAsk(''), /one well-formed ticket for this project's board.*ticket_create.*Create or No\.$/s);
  assert.match(ticketAsk('make it small'), /\n\nAlso: make it small$/);
});

test('/clear, /model, /effort and /rename are Homebot\'s own in a Claude chat', () => {
  const models = [{ value: '', label: 'Opus 5.6 (default)', short: 'Opus 5.6', efforts: ['low', 'high'] }, { value: 'haiku', label: 'Haiku 5.5', short: 'Haiku 5.5', efforts: [] }];
  const own = (text, model = '') => sessionCommand(text, 'claude', models, model);
  assert.deepEqual(own('/clear'), { clear: '' });
  assert.deepEqual(own('/new Fresh start'), { clear: 'Fresh start' });
  assert.deepEqual(own('/reset'), { clear: '' });
  assert.deepEqual(own('/model haiku'), { set: { model: 'haiku' } });
  assert.deepEqual(own('/model Haiku 5.5'), { set: { model: 'haiku' } }, 'by the name the picker shows');
  assert.deepEqual(own('/model default'), { set: { model: '' } });
  assert.equal(own('/model opusplan'), null, 'one the picker does not list goes to Claude');
  assert.equal(own('/model'), null, 'no argument: Claude says what is set');
  assert.deepEqual(own('/effort HIGH'), { set: { effort: 'high' } });
  assert.deepEqual(own('/effort default'), { set: { effort: '' } });
  assert.match(own('/effort max').error, /low, high/);
  assert.match(own('/effort low', 'haiku').error, /no effort levels/);
  assert.deepEqual(own('/rename  Login fix '), { set: { name: 'Login fix' } });
  assert.deepEqual(own('/name x'), { set: { name: 'x' } });
  assert.equal(own('/clearly not'), null);
  assert.equal(own('please /clear'), null);
  assert.equal(sessionCommand('/clear', 'codex', models), null, 'Codex keeps its own');
});

test('the same four are Homebot\'s own in an OpenCode chat, where nothing is passed on for the model to answer', () => {
  const models = [{ value: '', label: 'M (default)', short: 'M', efforts: ['high'] }];
  const own = (text) => sessionCommand(text, 'opencode', models, '');
  assert.deepEqual(own('/clear'), { clear: '' });
  assert.deepEqual(own('/rename Fix'), { set: { name: 'Fix' } });
  assert.deepEqual(own('/effort high'), { set: { effort: 'high' } });
  for (const text of ['/model', '/model nope', '/effort', '/rename']) assert.ok(own(text).error, text);
  assert.equal(own('/compact'), null);
});

test('a picture for a model that takes none is said before sending', () => {
  const models = [{ value: '', images: true }, { value: 'a/text', images: false }];
  assert.ok(noImages(models, 'a/text', [{ name: 'shot.PNG' }]));
  assert.ok(!noImages(models, 'a/text', [{ name: 'notes.txt' }]));
  assert.ok(!noImages(models, '', [{ name: 'shot.png' }]));
  assert.ok(!noImages(undefined, '', [{ name: 'shot.png' }]));
});
