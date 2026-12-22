import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createOpencodeConfig, MASK } from '../opencode-config.js';
import { createSettings } from '../opencode-settings.js';
import { createServer } from '../server.js';

const SECRETS = ['hunter2-header', 'hunter2-env', 'hunter2-client', 'hunter2-query', 'hunter2-md', 'hunter2-option'];
const clean = (value) => { const text = JSON.stringify(value); for (const s of SECRETS) assert.ok(!text.includes(s), `${s} got out in ${text}`); };

const CONFIG = `{
  // keep me
  "username": "vic", // unknown to every form
  "model": "a/big",
  "small_model": "a/small",
  "permissions": [
    { "action": "shell", "resource": "git *", "effect": "allow" }, // git
    { "action": "shell", "resource": "rm *", "effect": "deny" }
  ],
  "mcp": { "timeout": { "startup": 5 }, "servers": {
    "files": { "type": "local", "command": ["files", "-v"], "environment": { "A": "hunter2-env", "B": "{env:B}" }, "codemode": false },
    "web": { "type": "remote", "url": "https://example.test/mcp?api_key=hunter2-query", "headers": { "X-Key": "hunter2-header" }, "oauth": { "client_id": "me", "client_secret": "hunter2-client" } }
  } },
  "agents": { "review": { "description": "Reviews", "system": "Look closely", "color": "#ff0000" }, "title": { "steps": 2 } },
  "commands": { "fix": { "template": "Fix $ARGUMENTS", "subagent": true } },
  "instructions": ["CONTRIBUTING.md", "https://example.test/rules.md?token=hunter2-query"],
  "plugins": ["acme-plugin", { "package": "opts-plugin", "options": { "apiKey": "hunter2-option" } }, "-acme.off"]
}
`;

function setup(t, { text = CONFIG, oc = null } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ocs-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const project = path.join(home, 'proj');
  const file = path.join(home, '.config/opencode/opencode.jsonc');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(project);
  if (text !== null) fs.writeFileSync(file, text);
  const config = createOpencodeConfig({ home, env: {} });
  const settings = createSettings({ config, oc });
  const view = (scope = '') => settings.view(scope, [project]);
  const save = (change, scope = '') => settings.save({ project: scope, revision: view(scope).revision, ...change }, [project]);
  return { home, project, file, config, settings, view, save, now: () => fs.readFileSync(file, 'utf8'), values: () => config.values('') };
}
const kept = (s) => { for (const c of ['// keep me', '"username": "vic", // unknown to every form', '"color": "#ff0000"', '"codemode": false', '"startup": 5']) assert.ok(s.now().includes(c), c); };

test('the view shows every section without any secret', async (t) => {
  const s = setup(t);
  const v = s.view();
  clean(v);
  assert.deepEqual([v.problem, v.model, v.smallModel], ['', 'a/big', 'a/small']);
  assert.deepEqual(v.permissions.map((r) => r.effect), ['allow', 'deny']);
  const [files, web] = v.mcp;
  assert.deepEqual([files.command, files.environment], [['files', '-v'], { A: '', B: '{env:B}' }]);
  assert.deepEqual([web.headers, web.url.endsWith(`api_key=${MASK}`)], [{ 'X-Key': '' }, true]);
  assert.deepEqual(v.agents.map((a) => a.name), ['review', 'title']);
  assert.equal(v.commands[0].template, 'Fix $ARGUMENTS');
  assert.deepEqual(v.plugins.map((p) => [p.spec, !!p.off, !!p.options]), [['acme-plugin', false, false], ['opts-plugin', false, true], ['acme.off', true, false]]);
});

test('models: the small one is saved as agents.title.model and the old name goes', (t) => {
  const s = setup(t);
  s.save({ section: 'models', model: 'b/large', smallModel: 'b/tiny' });
  assert.deepEqual([s.values().model, s.values().agents.title, s.values().small_model], ['b/large', { steps: 2, model: 'b/tiny' }, undefined]);
  s.save({ section: 'models', model: '', smallModel: '' });
  assert.deepEqual([s.values().model, s.values().agents.title], [undefined, { steps: 2 }]);
  kept(s);
  assert.throws(() => s.save({ section: 'models', model: 'nope' }), /model/i);
});

test('permissions: add, edit, move and remove, one rule at a time', (t) => {
  const s = setup(t);
  s.save({ section: 'permissions', op: 'add', rule: { action: 'edit', resource: '*', effect: 'ask' } });
  s.save({ section: 'permissions', op: 'edit', index: 0, rule: { action: 'shell', resource: 'git status', effect: 'allow' } });
  assert.match(s.now(), /"git status", "effect": "allow" }, \/\/ git/);
  s.save({ section: 'permissions', op: 'move', index: 2, to: 0 });
  assert.deepEqual(s.values().permissions.map((r) => r.resource), ['*', 'git status', 'rm *']);
  s.save({ section: 'permissions', op: 'remove', index: 1 });
  assert.deepEqual(s.values().permissions.map((r) => r.resource), ['*', 'rm *']);
  kept(s);
  assert.throws(() => s.save({ section: 'permissions', op: 'add', rule: { action: 'edit', resource: '*', effect: 'maybe' } }), /allow, ask or deny/i);
  assert.throws(() => s.save({ section: 'permissions', op: 'remove', index: 9 }), /no such/i);
});

test('a save against a file that changed meanwhile is refused', (t) => {
  const s = setup(t);
  const { revision } = s.view();
  fs.writeFileSync(s.file, s.now().replace('a/big', 'a/other'));
  assert.throws(() => s.settings.save({ project: '', revision, section: 'permissions', op: 'remove', index: 0 }, []), (e) => e.status === 409);
});

test('MCP: add, edit, switch off and remove; secrets are kept unless typed again', (t) => {
  const s = setup(t);
  const web = () => s.values().mcp.servers.web;
  const form = (more) => ({ section: 'mcp', op: 'edit', name: 'web', entry: { type: 'remote', url: s.view().mcp[1].url, headers: { 'X-Key': '' }, ...more } });
  s.save(form({ disabled: true }));
  assert.deepEqual([web().disabled, web().headers['X-Key'], web().url.endsWith('hunter2-query'), web().oauth.client_secret], [true, 'hunter2-header', true, 'hunter2-client']);
  s.save(form({ headers: { 'X-Key': '', 'X-More': 'two' } }));
  assert.deepEqual([web().headers, web().disabled], [{ 'X-Key': 'hunter2-header', 'X-More': 'two' }, undefined]);
  // a saved secret never goes to another address or program
  assert.throws(() => s.save(form({ url: 'https://elsewhere.test/mcp' })), /type X-Key again/i);
  assert.throws(() => s.save(form({ url: 'https://elsewhere.test/mcp', headers: {} })), /client secret/i);
  assert.throws(() => s.save({ section: 'mcp', op: 'edit', name: 'files', entry: { type: 'local', command: ['other'], environment: { A: '' } } }), /type A again/i);
  assert.throws(() => s.save(form({ url: `https://elsewhere.test/?api_key=${MASK}` })), /again/i);
  s.save({ section: 'mcp', op: 'add', name: 'new', entry: { type: 'local', command: ['npx', 'x'], environment: { T: 'v' } } });
  assert.deepEqual(s.values().mcp.servers.new, { type: 'local', command: ['npx', 'x'], environment: { T: 'v' } });
  assert.throws(() => s.save({ section: 'mcp', op: 'add', name: 'new', entry: { type: 'local', command: ['x'] } }), /already/i);
  s.save({ section: 'mcp', op: 'toggle', name: 'new', disabled: true });
  assert.equal(s.values().mcp.servers.new.disabled, true);
  s.save({ section: 'mcp', op: 'remove', name: 'new' });
  s.save({ section: 'mcp', op: 'remove', name: 'files' });
  assert.deepEqual(Object.keys(s.values().mcp.servers), ['web']);
  assert.ok(s.now().includes('"username": "vic", // unknown to every form'));
});

test('agents and commands in the config: add, edit and remove', (t) => {
  const s = setup(t);
  s.save({ section: 'agents', op: 'edit', name: 'review', entry: { description: 'Reviews code', system: 'Look closely', mode: 'subagent', steps: '5' } });
  assert.deepEqual(s.values().agents.review, { description: 'Reviews code', system: 'Look closely', color: '#ff0000', mode: 'subagent', steps: 5 });
  s.save({ section: 'agents', op: 'add', name: 'docs', entry: { description: 'Writes', model: '' } });
  assert.deepEqual(s.values().agents.docs, { description: 'Writes' });
  s.save({ section: 'agents', op: 'remove', name: 'docs' });
  s.save({ section: 'commands', op: 'edit', name: 'fix', entry: { template: 'Mend $ARGUMENTS' } });
  assert.deepEqual(s.values().commands.fix, { template: 'Mend $ARGUMENTS', subagent: true });
  s.save({ section: 'commands', op: 'add', name: 'go', entry: { template: 'Go', description: 'g' } });
  s.save({ section: 'commands', op: 'remove', name: 'go' });
  assert.deepEqual(Object.keys(s.values().commands), ['fix']);
  assert.throws(() => s.save({ section: 'commands', op: 'add', name: 'x', entry: { template: '' } }), /template|prompt/i);
  kept(s);
});

test('instructions and plugins: add, edit, remove, off and on', (t) => {
  const s = setup(t);
  s.save({ section: 'instructions', op: 'add', value: '~/rules.md' });
  s.save({ section: 'instructions', op: 'edit', index: 0, value: 'docs/*.md' });
  s.save({ section: 'instructions', op: 'remove', index: 2 });
  assert.deepEqual(s.values().instructions, ['docs/*.md', 'https://example.test/rules.md?token=hunter2-query']);

  s.save({ section: 'plugins', op: 'add', value: 'more-plugin@1.0.0' });
  s.save({ section: 'plugins', op: 'remove', index: 0 });
  s.save({ section: 'plugins', op: 'off', id: 'more.id' });
  assert.deepEqual(s.values().plugins, [{ package: 'opts-plugin', options: { apiKey: 'hunter2-option' } }, '-acme.off', 'more-plugin@1.0.0', '-more.id']);
  s.save({ section: 'plugins', op: 'remove', index: 1 }); // switching "-acme.off" on again
  assert.equal(s.values().plugins[1], 'more-plugin@1.0.0');
  assert.throws(() => s.save({ section: 'plugins', op: 'add', value: '-x' }), /plugin/i);
  kept(s);
});

test('settings written in the old way point to the editor', (t) => {
  const s = setup(t, { text: '{ "permission": "allow", "mcp": { "old": { "type": "local", "command": ["x"] } }, "skills": { "paths": ["a"] } }' });
  const { old } = s.view();
  assert.deepEqual(old, ['permission', 'mcp.old', 'skills']);
});

test('a broken file is not offered to the forms', (t) => {
  const s = setup(t, { text: '{ "model": ' });
  const v = s.view();
  assert.match(v.problem, /Line 1/);
  assert.throws(() => s.save({ section: 'models', model: 'a/b' }), /editor/i);
});

test('a project has its own settings', (t) => {
  const s = setup(t);
  s.save({ section: 'models', model: 'p/m' }, s.project);
  assert.equal(s.view(s.project).model, 'p/m');
  assert.equal(s.values().model, 'a/big');
  assert.throws(() => s.view('/etc'), (e) => e.status === 404);
});

test('Markdown agents, commands and skills: listed, added, edited and removed where they live', (t) => {
  const s = setup(t);
  const root = path.dirname(s.file);
  fs.mkdirSync(path.join(root, 'agent'), { recursive: true });
  fs.writeFileSync(path.join(root, 'agent/old.md'), '---\ndescription: Old one\nrequest:\n  headers:\n    X-Thing: hunter2-md\n---\nBody\n');
  s.save({ section: 'files', op: 'save', kind: 'agents', name: 'team/reviewer', text: '---\ndescription: R\n---\nReview\n' });
  s.save({ section: 'files', op: 'save', kind: 'commands', name: 'hi', text: 'Hi' });
  s.save({ section: 'files', op: 'save', kind: 'skills', name: 'rel', text: '---\nname: rel\ndescription: S\n---\nb\n' });
  assert.ok(fs.existsSync(path.join(root, 'agents/team/reviewer.md')));
  assert.ok(fs.existsSync(path.join(root, 'skills/rel/SKILL.md')));
  const { files } = s.view();
  clean(files);
  assert.deepEqual(files.map((f) => [f.kind, f.name, f.description]), [['agents', 'old', 'Old one'], ['agents', 'team/reviewer', 'R'], ['commands', 'hi', ''], ['skills', 'rel', 'S']]);

  const old = files[0];
  s.save({ section: 'files', op: 'save', kind: 'agents', id: old.id, text: old.text.replace('Body', 'New body') });
  assert.equal(fs.readFileSync(path.join(root, 'agent/old.md'), 'utf8'), '---\ndescription: Old one\nrequest:\n  headers:\n    X-Thing: hunter2-md\n---\nNew body\n');
  assert.throws(() => s.save({ section: 'files', op: 'save', kind: 'agents', name: 'team/reviewer', text: 'x' }), /already/i);
  for (const f of s.view().files) s.save({ section: 'files', op: 'remove', kind: f.kind, id: f.id });
  assert.deepEqual(s.view().files, []);
  assert.equal(fs.existsSync(path.join(root, 'skills/rel')), false);

  s.save({ section: 'files', op: 'save', kind: 'commands', name: 'p', text: 'x' }, s.project);
  assert.ok(fs.existsSync(path.join(s.project, '.opencode/commands/p.md')));
});

test('file names from the browser stay inside their folders', (t) => {
  const s = setup(t);
  const outside = path.join(s.home, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'mine.md'), 'mine');
  const root = path.dirname(s.file);
  fs.mkdirSync(path.join(root, 'agents'), { recursive: true });
  fs.symlinkSync(outside, path.join(root, 'agents/link'));
  fs.symlinkSync(path.join(outside, 'mine.md'), path.join(root, 'agents/linked.md'));
  for (const name of ['../x', '..', 'a/../../x', '/etc/x', '.hidden', 'a//b', 'a\\b', '', 'link/mine', 'linked'])
    assert.throws(() => s.save({ section: 'files', op: 'save', kind: 'agents', name, text: 'x' }), undefined, name);
  for (const id of ['agents/../../../outside/mine.md', 'agents/linked.md', 'agents/link/mine.md', '../outside/mine.md', path.join(outside, 'mine.md')]) {
    assert.throws(() => s.save({ section: 'files', op: 'remove', kind: 'agents', id }), /no such/i, id);
    assert.throws(() => s.save({ section: 'files', op: 'save', kind: 'agents', id, text: 'x' }), /no such/i, id);
  }
  assert.throws(() => s.save({ section: 'files', op: 'save', kind: '../x', name: 'a', text: 'x' }), /bad request/i);
  assert.equal(fs.readFileSync(path.join(outside, 'mine.md'), 'utf8'), 'mine');
});

test('plugins that are loaded can be switched off by their id; Homebot’s own is left out', async (t) => {
  const oc = { home: '/h', installed: () => true, client: async () => ({ plugin: { list: async () => ({ data: [
    { id: 'opencode.config.policy', source: { type: 'builtin' } }, { id: 'homebot', source: { type: 'local', path: '/x' } },
    { id: 'acme.id', source: { type: 'package', target: 'acme-plugin' } }, { id: 'auto.id', source: { type: 'local', path: '/somewhere/auto.js' } }] }) } }) };
  const s = setup(t, { oc });
  assert.deepEqual((await s.settings.loaded('', [])).plugins, [{ id: 'acme.id', spec: 'acme-plugin' }, { id: 'auto.id', spec: '/somewhere/auto.js' }]);
});

test('over HTTP, the settings answer without secrets and the MCP list includes OpenCode', async (t) => {
  const s = setup(t);
  const server = createServer({ hub: { reload: async () => 0 }, workspace: { view: () => ({ projects: [{ cwd: s.project }], sessions: [] }) }, key: 'k'.repeat(32), home: s.home,
    config: { mcpList: async () => ({ servers: [], error: '' }), mcpAdd: async () => {}, mcpRemove: async () => {} }, opencodeConfig: s.config, opencodeSettings: s.settings });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const call = async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/config/${route}`, { headers: { authorization: `Bearer ${'k'.repeat(32)}` }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    return { status: res.status, data: await res.json() };
  };
  const got = await call('opencode/settings');
  clean(got.data);
  assert.equal(got.data.model, 'a/big');
  const list = await call('mcp');
  clean(list.data);
  assert.deepEqual(list.data.servers.map((r) => [r.agent, r.name, r.scope, r.disabled]), [['opencode', 'files', 'user', false], ['opencode', 'web', 'user', false]]);
  assert.equal((await call('mcp', { name: 'added', type: 'http', url: 'https://a.test/mcp', agents: ['opencode'] })).status, 200);
  assert.deepEqual(s.values().mcp.servers.added, { type: 'remote', url: 'https://a.test/mcp' });
  assert.equal((await call('mcp', { name: 'added', type: 'http', url: 'https://a.test/mcp', agents: ['claude', 'opencode'] })).status, 409);
  assert.equal((await call('mcp/remove', { agent: 'opencode', name: 'added', scope: 'user' })).status, 200);
  assert.equal(s.values().mcp.servers.added, undefined);
});
