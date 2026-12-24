import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createConfig, fingerprint, shownCommand, shownUrl } from '../config.js';
import { createHub } from '../hub.js';
import { fakeProvider } from '../fake.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data)); };
function recorder(answers = {}) {
  const calls = [];
  return { calls, run: async (cmd, args, options = {}) => { calls.push([cmd, args, options.cwd]); const a = answers[[cmd, ...args].join(' ')]; if (a instanceof Error) throw a; return a ?? '[]'; } };
}

test('listing servers never carries a secret to the screen', async () => {
  const home = temp(), project = temp();
  write(path.join(home, '.claude.json'), { mcpServers: { web: { type: 'http', url: 'https://user:pw@host.example/mcp/abc123?key=zzz', headers: { Authorization: 'Bearer SECRET1' } } },
    projects: { '/w': { mcpServers: { local: { command: 'run', args: ['--api-key', 'SECRET2', 'TOKEN=SECRET3', 'plain'], env: { PASSWORD: 'SECRET4' } } } } } });
  write(path.join(project, '.mcp.json'), { mcpServers: { shared: { command: 'npx', args: ['pkg'] } } });
  const { run } = recorder({ 'codex mcp list --json': JSON.stringify([{ name: 'c', transport: { type: 'stdio', command: 'x', args: [], env: { K: 'SECRET5' } } }]) });
  const { servers } = await createConfig({ home, run }).mcpList([project]);
  assert.deepEqual(servers.map((s) => [s.agent, s.name, s.scope]), [['claude', 'web', 'user'], ['claude', 'local', 'local'], ['claude', 'shared', 'project'], ['codex', 'c', 'user']]);
  assert.doesNotMatch(JSON.stringify(servers), /SECRET|abc123|zzz|user:pw/);
  assert.deepEqual([servers[0].target, servers[0].vars, servers[1].target], ['https://host.example/…', ['Authorization'], 'run --api-key … TOKEN=… plain']);
  assert.equal(shownCommand('npx', ['-y', '@scope/server@1.2.3']), 'npx -y @scope/server@1.2.3');
  assert.equal(shownUrl('http://localhost:3000/'), 'http://localhost:3000');
});

test('adding and removing go through each agent’s own command, with no value among its arguments', async () => {
  const folder = temp(), home = temp(), claude = path.join(home, '.claude.json'), codex = path.join(home, '.codex/config.toml');
  const { calls, run: record } = recorder();
  // as the CLIs do: what they are given goes into their own file
  const run = (cmd, args, opts) => {
    if (args[1] === 'add-json') write(claude, JSON.stringify({ mcpServers: { [args[2]]: JSON.parse(args[3]) } }));
    if (cmd === 'codex' && args[1] === 'add') write(codex, args.includes('--url') ? `url = "${args.at(-1)}"\n` : `[mcp_servers.notes.env]\nA = ${JSON.stringify(args[4].slice(2))}\n`);
    return record(cmd, args, opts);
  };
  const config = createConfig({ home, run });
  const value = 'MARKED "quoted" \\ value';
  await config.mcpAdd({ name: 'notes', command: 'npx', args: ['-y', 'pkg'], env: { A: value }, agents: ['claude', 'codex'], scope: 'local', cwd: folder });
  assert.deepEqual(calls[0].slice(0, 2), ['claude', ['mcp', 'add-json', 'notes', calls[0][1][3], '-s', 'local']]);
  assert.deepEqual(calls[1][1].slice(0, 4), ['mcp', 'add', 'notes', '--env']);
  assert.ok(!JSON.stringify(calls).includes('MARKED'), 'not on a command line');
  assert.equal(JSON.parse(fs.readFileSync(claude, 'utf8')).mcpServers.notes.env.A, value);
  assert.equal(fs.readFileSync(codex, 'utf8'), `[mcp_servers.notes.env]\nA = ${JSON.stringify(value)}\n`);
  calls.length = 2;
  await config.mcpAdd({ name: 'web', type: 'http', url: 'https://x.y/mcp?key=MARKED', agents: ['claude', 'codex'] });
  assert.ok(!JSON.stringify(calls).includes('MARKED'), 'nor an address');
  assert.equal(JSON.parse(fs.readFileSync(claude, 'utf8')).mcpServers.web.url, 'https://x.y/mcp?key=MARKED');
  assert.equal(fs.readFileSync(codex, 'utf8'), 'url = "https://x.y/mcp?key=MARKED"\n');
  calls.length = 2;
  await config.mcpRemove({ agent: 'claude', name: 'notes', scope: 'user' });
  assert.deepEqual(calls[2], ['claude', ['mcp', 'remove', 'notes', '-s', 'user'], home]);
  for (const bad of [{ name: '-s' }, { name: 'a', command: '--help' }, { name: 'a', type: 'http', url: 'file:///x' }, { name: 'a', command: 'x', env: { 'A B': '1' } }, { name: 'a', command: 'x', agents: [] }, { name: 'a', type: 'http', url: 'https://x.y', headers: { H: 'v' }, agents: ['claude', 'codex'] }]) {
    await assert.rejects(config.mcpAdd({ agents: ['claude'], ...bad }), { status: 400 }, JSON.stringify(bad));
  }
  await assert.rejects(config.mcpRemove({ agent: 'claude', name: '--all' }), { status: 400 });
  assert.equal(calls.length, 3, 'nothing refused was run');
});

test('a failing command does not repeat the secret it was given', async () => {
  const config = createConfig({ home: temp(), run: async () => { throw new Error('bad config {"Authorization":"Bearer hunter22"}'); } });
  await assert.rejects(config.mcpAdd({ name: 'a', type: 'http', url: 'https://x.y/z', headers: { Authorization: 'Bearer hunter22' }, agents: ['claude'] }), (e) => !e.message.includes('hunter22'));
});

test('connections, plugins and skills are read from the commands and folders', async () => {
  const home = temp();
  write(path.join(home, '.claude/skills/draw/SKILL.md'), '---\nname: draw\ndescription: >\n  Draws things\n  well\n---\nbody');
  const { calls, run } = recorder({
    'claude mcp list': 'Checking…\n\nweb: https://x/mcp (HTTP) - ✔ Connected\nplugin:eng:slack: https://s (HTTP) - ! Needs authentication\n',
    'claude plugin list --json --available': JSON.stringify({ installed: [], available: [{ pluginId: 'a@m', description: 'Draw charts', installCount: 1 }, { pluginId: 'b@m', description: 'charts more', installCount: 9 }] }),
  });
  const config = createConfig({ home, run });
  assert.deepEqual(await config.mcpCheck(), [{ name: 'web', status: 'Connected' }, { name: 'plugin:eng:slack', status: 'Needs authentication' }]);
  assert.deepEqual((await config.pluginSearch('chart')).map((p) => p.id), ['b@m', 'a@m']);
  assert.deepEqual(config.skills().map((s) => [s.name, s.description]), [['draw', 'Draws things well']]);
  await config.pluginDo({ action: 'disable', id: 'a@m' });
  assert.deepEqual(calls.at(-1).slice(0, 2), ['claude', ['plugin', 'disable', 'a@m']]);
  for (const bad of [{ action: 'install', id: '--yes' }, { action: 'marketplaceAdd', source: '-x' }, { action: 'eval', id: 'a@m' }]) await assert.rejects(config.pluginDo(bad), { status: 400 });
});

test('the fingerprint changes with MCP and plugin settings only', () => {
  const home = temp(), cwd = temp(), file = path.join(home, '.claude.json');
  write(file, { numStartups: 1, mcpServers: {} });
  const before = fingerprint(home, 'claude', cwd);
  write(file, { numStartups: 2, mcpServers: {} });
  assert.equal(fingerprint(home, 'claude', cwd), before, 'Claude rewrites that file all the time');
  write(file, { mcpServers: { a: { command: 'x' } } });
  const added = fingerprint(home, 'claude', cwd);
  assert.notEqual(added, before);
  write(path.join(home, '.claude/settings.json'), { enabledPlugins: { 'p@m': true } });
  assert.notEqual(fingerprint(home, 'claude', cwd), added);
  const toml = path.join(home, '.codex/config.toml');
  write(toml, '[projects."/a"]\ntrust_level = "trusted"\n');
  const none = fingerprint(home, 'codex', cwd);
  write(toml, '[projects."/b"]\ntrust_level = "trusted"\n');
  assert.equal(fingerprint(home, 'codex', cwd), none);
  write(toml, '[mcp_servers.a]\ncommand = "x"\n');
  assert.notEqual(fingerprint(home, 'codex', cwd), none);
});

const settle = () => new Promise((r) => setTimeout(r, 150));
function chats(t) {
  let version = 1;
  const fake = fakeProvider('claude'), opened = [];
  const provider = { ...fake, fingerprint: () => String(version), async open(o) { opened.push(o); return fake.open(o); } };
  const hub = createHub({ claude: provider }, { cacheMs: 0 });
  t.after(() => hub.close());
  const items = async (key) => { let first; (await hub.subscribe(key, (e) => { first ||= e; }))(); return first.items; };
  return { hub, opened, items, change: () => version++ };
}

test('an open chat picks up new MCP servers and plugins at its next message', async (t) => {
  const { hub, opened, items, change } = chats(t);
  const key = await hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'one', mode: 'ask' });
  hub.use(() => ({ cwd: os.tmpdir(), mode: 'ask' }));
  await settle();
  await hub.send(key, 'two');
  await settle();
  assert.equal(opened.length, 1);
  change();
  await hub.send(key, 'three');
  await settle();
  assert.equal(opened.length, 2);
  assert.ok((await items(key)).some((i) => i.kind === 'note' && /MCP servers or plugins changed/.test(i.text)));
});

test('but not while a background task is still running', async (t) => {
  const { hub, opened, change } = chats(t);
  const key = await hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'think', mode: 'ask' }); // leaves a task running
  hub.use(() => ({ cwd: os.tmpdir(), mode: 'ask' }));
  await settle();
  change();
  await hub.send(key, 'two');
  await settle();
  assert.equal(opened.length, 1);
});
