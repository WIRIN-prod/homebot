import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createOpencodeConfig, MASK } from '../opencode-config.js';
import { classify, createProviders } from '../opencode-providers.js';

const COMPATIBLE = '@opencode/ai/providers/openai-compatible';
const KEY = 'sk-SECRETKEY0123456789', HEADER = 'HEADERSECRET42';

// a stand-in for the server: providers come from the config file, keys from its own store, as in 2.6.6
function setup(t, { sessions = [], tasks } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-prov-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const config = createOpencodeConfig({ home, env: {} }), creds = [], removed = [];
  let n = 0;
  const entries = () => config.values('').providers || {};
  const known = [{ id: 'groq', name: 'Groq', methods: [{ type: 'key' }] }, { id: 'copilot', name: 'Copilot', methods: [{ type: 'oauth', id: 'device', label: 'Device code' }] },
    { id: 'linear', name: 'An MCP server', methods: [{ type: 'oauth', id: 'mcp', label: 'MCP' }] },
    { id: 'azure', name: 'Azure', methods: [{ type: 'key', form: [{ key: 'resourceName', title: 'Resource', required: true, type: 'string' }] }] }];
  const client = {
    mcp: { list: async () => ({ data: [{ name: 'linear', integrationID: 'linear' }] }) },
    plugin: { list: async () => ({ data: [{ id: 'opencode.config.policy' }] }) },
    integration: { list: async () => ({ data: [...known, ...Object.keys(entries()).filter((id) => !known.some((k) => k.id === id)).map((id) => ({ id, name: entries()[id].name || id, methods: [{ type: 'key' }] }))] }) },
    provider: { list: async () => ({ data: [...new Set([...Object.keys(entries()), ...creds.map((c) => c.integrationID)])].map((id) => ({ id, name: entries()[id]?.name || known.find((k) => k.id === id)?.name || id, settings: entries()[id]?.settings, headers: entries()[id]?.headers })) }) },
    model: { list: async () => ({ data: Object.entries(entries()).flatMap(([id, p]) => Object.entries(p.models || {}).map(([m, v]) => ({ providerID: id, id: m, name: v.name || m }))) }) },
    credential: {
      list: async () => structuredClone(creds),
      async create({ integrationID, label, value }) { for (const c of creds) if (c.integrationID === integrationID) c.active = false; const c = { id: `cred_${++n}`, integrationID, label: label || 'default', active: true, value }; creds.push(c); return c; },
      async remove({ credentialID }) { removed.push(credentialID); creds.splice(creds.findIndex((c) => c.id === credentialID), 1); },
    },
    session: { list: async () => ({ data: sessions, cursor: {} }) },
  };
  const oc = { home, installed: () => true, client: async () => client };
  const providers = createProviders({ oc, config, tasks, settle: 0 });
  const file = () => fs.readFileSync(path.join(home, '.config/opencode/opencode.jsonc'), 'utf8');
  return { providers, config, creds, removed, file, home, oc };
}
const custom = (more = {}) => ({ custom: true, name: 'My Gateway', address: 'https://gw.example/v1', kind: 'openai', key: KEY, headers: { 'X-Team': HEADER }, models: [{ id: 'm1', name: 'M One' }], ...more });

test('a custom provider goes into the config, its key only into the credential store', async (t) => {
  const s = setup(t);
  const made = await s.providers.save(custom());
  assert.equal(made.id, 'my-gateway');
  const entry = s.config.values('').providers['my-gateway'];
  assert.deepEqual([entry.package, entry.settings.baseURL, entry.headers['X-Team'], entry.models.m1.name], [COMPATIBLE, 'https://gw.example/v1', HEADER, 'M One']);
  assert.doesNotMatch(s.file(), new RegExp(KEY));
  assert.deepEqual(s.creds.map((c) => [c.integrationID, c.value.key, c.active]), [['my-gateway', KEY, true]]);

  const listed = await s.providers.list();
  assert.doesNotMatch(JSON.stringify([made, listed]), new RegExp(`${KEY}|${HEADER}`));
  assert.deepEqual(listed.providers, [{ id: 'my-gateway', name: 'My Gateway', custom: true, kind: 'openai', address: 'https://gw.example/v1', headers: ['X-Team'], hasKey: true,
    models: [{ id: 'm1', name: 'M One' }], credentials: [{ id: 'cred_1', provider: 'my-gateway', label: 'Homebot', active: true, type: 'key' }], editable: true }]);

  const anthropic = await s.providers.save(custom({ name: 'Other', kind: 'anthropic', headers: {} }));
  assert.equal(s.config.values('').providers[anthropic.id].package, '@opencode/ai/providers/anthropic-compatible');
});

test('editing keeps the saved key and headers, and asks for them again when the address changes', async (t) => {
  const s = setup(t);
  await s.providers.save(custom());
  // a setting the form does not know about, and a comment, stay
  const file = path.join(s.home, '.config/opencode/opencode.jsonc');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"name": "My Gateway",', '"name": "My Gateway", // mine\n"settings_note": 1,').replace('"settings_note": 1,', '"body": { "keep": true },'));
  await s.providers.save(custom({ id: 'my-gateway', key: '', headers: { 'X-Team': '' }, models: [{ id: 'm2' }] }));
  let entry = s.config.values('').providers['my-gateway'];
  assert.deepEqual([entry.headers['X-Team'], entry.body, Object.keys(entry.models)], [HEADER, { keep: true }, ['m2']]);
  assert.match(s.file(), /\/\/ mine/);
  assert.equal(s.creds.length, 1);

  const moved = custom({ id: 'my-gateway', address: 'https://elsewhere.example/v1', key: '', headers: {} });
  await assert.rejects(s.providers.save(moved), /address changed.*key again/i);
  await assert.rejects(s.providers.save({ ...moved, key: 'sk-NEWKEY000000000000', headers: { 'X-Team': '' } }), /address changed.*X-Team/i);
  await assert.rejects(s.providers.readModels(moved), /address changed/i);
  await assert.rejects(s.providers.test(moved), /address changed/i);
  assert.equal(s.config.values('').providers['my-gateway'].settings.baseURL, 'https://gw.example/v1');

  await s.providers.save({ ...moved, key: 'sk-NEWKEY000000000000' });
  entry = s.config.values('').providers['my-gateway'];
  assert.deepEqual([entry.settings.baseURL, entry.headers], ['https://elsewhere.example/v1', undefined]);
  assert.deepEqual(s.creds.map((c) => c.value.key), ['sk-NEWKEY000000000000'], 'no old key is left to be sent to the new address');
});

test('a key written in the config is not sent to a new address either', async (t) => {
  const s = setup(t);
  s.config.edit('', ['providers', 'mine'], { name: 'Mine', package: COMPATIBLE, settings: { baseURL: 'https://a.example/v1', apiKey: KEY }, models: { m1: {} } });
  assert.equal((await s.providers.list()).providers[0].hasKey, true);
  const form = custom({ id: 'mine', address: 'https://b.example/v1', key: '', headers: {} });
  await assert.rejects(s.providers.save(form), /key again/i);
  await s.providers.save({ ...form, key: 'sk-NEWKEY000000000000' });
  assert.doesNotMatch(s.file(), new RegExp(`${KEY}|${MASK}`));
});

test('bad input is refused', async (t) => {
  const s = setup(t);
  for (const [bad, why] of [
    [{ address: 'ftp://x' }, /address/i], [{ address: 'https://me:pw@x.example/v1' }, /address/i], [{ models: [] }, /model/i], [{ name: '  ' }, /name/i],
    [{ name: 'Groq' }, /already/i], [{ headers: { 'bad name': 'x' } }, /header/i], [{ headers: { 'x-a': 'a\nb' } }, /header/i], [{ key: 'a\nb' }, /key/i],
  ]) await assert.rejects(s.providers.save(custom(bad)), why);
  await assert.rejects(s.providers.save({ provider: 'nope', key: KEY }), /provider/i);
  await assert.rejects(s.providers.save({ provider: 'groq' }), /key/i);
  await assert.rejects(s.providers.save({ provider: 'azure', key: KEY }), /Resource/);
  await s.providers.save(custom());
  await assert.rejects(s.providers.save(custom()), /already/i);
  assert.equal(s.creds.length, 1);
});

test('a known provider needs a key, with any extra fields it asks for, and only those with a key or a sign-in are offered', async (t) => {
  const s = setup(t);
  assert.deepEqual((await s.providers.known()).providers.map((p) => [p.id, p.key, p.fields.map((f) => f.key), p.signins.map((m) => m.id)]),
    [['azure', true, ['resourceName'], []], ['copilot', false, [], ['device']], ['groq', true, [], []]]);
  await s.providers.save({ provider: 'azure', key: KEY, fields: { resourceName: 'res', other: 'dropped' } });
  assert.deepEqual(s.creds[0].value, { type: 'key', key: KEY, metadata: { resourceName: 'res' } });
  await s.providers.save({ id: 'azure', provider: 'azure', key: 'sk-SECOND00000000000000' });
  assert.deepEqual(s.creds.map((c) => c.value), [{ type: 'key', key: 'sk-SECOND00000000000000', metadata: { resourceName: 'res' } }]);
});

test('accounts are listed without their tokens, and saving a key leaves the sign-ins alone', async (t) => {
  const s = setup(t), TOKEN = 'ACCESSTOKEN0123456789';
  s.creds.push({ id: 'cred_o', integrationID: 'copilot', label: 'Work', active: true, value: { type: 'oauth', access: TOKEN, refresh: TOKEN } });
  const [p] = (await s.providers.list()).providers;
  assert.deepEqual([p.id, p.hasKey, p.editable, p.credentials.map((c) => [c.label, c.type])], ['copilot', false, true, [['Work', 'oauth']]]);
  assert.doesNotMatch(JSON.stringify(p), new RegExp(TOKEN));
  s.creds.push({ id: 'cred_g', integrationID: 'groq', label: 'Mine', active: true, value: { type: 'oauth', access: TOKEN } });
  await s.providers.save({ provider: 'groq', key: KEY });
  assert.deepEqual(s.removed, [], 'a sign-in is another account, not the key it replaces');
});

test('removing says what still uses it, and takes the key and the entry with it', async (t) => {
  const s = setup(t, {
    sessions: [{ id: 'ses_1', title: 'Fix the bug', model: { providerID: 'my-gateway', id: 'm1' } }, { id: 'ses_2', title: 'Other', model: { providerID: 'groq', id: 'x' } }],
    tasks: { view: () => ({ workflows: [{ name: 'Ship', nodes: [{ name: 'Review', provider: 'opencode', model: 'my-gateway/m1' }, { name: 'Plan', provider: 'claude', model: 'opus' }] }] }) },
  });
  await s.providers.save(custom());
  await s.providers.setDefault('my-gateway/m1');
  assert.equal((await s.providers.list()).model, 'my-gateway/m1');
  assert.deepEqual((await s.providers.uses('my-gateway')).uses, ['the default model (m1)', 'chat “Fix the bug”', 'step “Review” of workflow “Ship”']);
  await s.providers.remove('my-gateway');
  assert.equal(s.creds.length, 0);
  assert.deepEqual(s.config.values('').providers, {});
  await assert.rejects(s.providers.remove('../x'), /provider/i);
});

test('a failed test names the wrong part', () => {
  const part = (error) => classify(error);
  assert.equal(part({ type: 'provider.auth', status: 401 }), 'key');
  assert.equal(part({ type: 'provider.unknown', status: 403 }), 'key');
  assert.equal(part({ type: 'provider.quota', status: 429 }), 'quota');
  assert.equal(part({ type: 'provider.rate-limit', status: 429 }), 'quota');
  assert.equal(part({ type: 'provider.no-route' }), 'model');
  assert.equal(part({ type: 'provider.invalid-request', status: 404, response: { body: '{"error":{"code":"model_not_found"}}' } }), 'model');
  assert.equal(part({ type: 'provider.invalid-request', status: 404, response: { body: '<html>not found</html>' } }), 'address');
  assert.equal(part({ type: 'provider.transport' }), 'address');
  assert.equal(part({ type: 'provider.invalid-output', status: 200 }), 'address');
  assert.equal(part({ type: 'provider.internal', status: 500 }), 'other');
});

test('models are read from the address with the key, never following it elsewhere', async (t) => {
  const s = setup(t), seen = [];
  t.mock.method(globalThis, 'fetch', async (url, o) => {
    seen.push([url, o.headers, o.redirect]);
    if (url.includes('bad')) return new Response(`no ${KEY}`, { status: 401 });
    if (url.includes('html')) return new Response('<html>');
    return Response.json({ data: [{ id: 'b' }, { id: 'a', display_name: 'A' }] });
  });
  assert.deepEqual((await s.providers.readModels(custom({ address: 'https://gw.example/v1/' }))).models, [{ id: 'a', name: 'A' }, { id: 'b', name: '' }]);
  assert.deepEqual(seen[0], ['https://gw.example/v1/models', { 'X-Team': HEADER, authorization: `Bearer ${KEY}` }, 'error']);
  await s.providers.readModels(custom({ kind: 'anthropic', headers: {} }));
  assert.deepEqual(seen[1][1], { 'x-api-key': KEY, 'anthropic-version': '2023-06-01' });
  await assert.rejects(s.providers.readModels(custom({ address: 'https://bad.example' })), (e) => /key/i.test(e.message) && !e.message.includes(KEY));
  await assert.rejects(s.providers.readModels(custom({ address: 'https://html.example' })), /address/i);
});

test('a provider is tried out in a private folder under your own, never the shared temporary one', async (t) => {
  const s = setup(t);
  let at, mode;
  s.oc.sandbox = (home) => { at = home; mode = fs.statSync(path.dirname(home)).mode & 0o777; throw new Error('far enough'); };
  await assert.rejects(s.providers.test(custom()), /far enough/);
  assert.equal(path.dirname(at), path.join(s.home, '.local/share/homebot/provider-tests'));
  assert.equal(mode, 0o700);
  assert.ok(!fs.existsSync(at), 'and it is removed afterwards');
});
