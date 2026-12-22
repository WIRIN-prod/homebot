// Providers through the service's routes, with the real OpenCode and a pretend API. Skipped unless a downloaded OpenCode is named:
// OPENCODE_DIR=~/.local/share/homebot/opencode node --test test/opencode-providers-real.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';
import { createHub } from '../hub.js';
import { opencodeProvider } from '../opencode.js';
import { createOpencodeConfig } from '../opencode-config.js';
import { createOpencode } from '../opencode-server.js';
import { createServer } from '../server.js';
import { createWorkspace } from '../workspace.js';

const GOOD = 'sk-GOODKEY0123456789', BAD = 'sk-BADKEY01234567890', POOR = 'sk-POORKEY0123456789', HEADER = 'HEADERSECRET42';
const pretend = () => http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const key = String(req.headers['x-api-key'] || req.headers.authorization || '').replace('Bearer ', '');
  const json = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (key === BAD) return json(401, { error: { message: `Incorrect API key provided: ${key}` } });
  if (key === POOR) return json(429, { error: { type: 'insufficient_quota', code: 'insufficient_quota', message: 'You exceeded your current quota' } });
  if (req.url === '/v1/models') return json(200, { data: [{ id: 'm1' }, { id: 'm2' }] });
  if (!/^\/v1\/(chat\/completions|messages)$/.test(req.url)) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('<html>not found</html>'); }
  const b = JSON.parse(body);
  if (b.model === 'nomodel') return json(404, { error: { code: 'model_not_found', message: 'The model nomodel does not exist' } });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  if (req.url.endsWith('messages')) {
    const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    event('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'OK' } });
    event('content_block_stop', { index: 0 });
    event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } });
    event('message_stop', {});
    return res.end();
  }
  const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: b.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  send({ content: 'All done.' }); send({}, 'stop'); res.end('data: [DONE]\n\n');
});

const everything = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? everything(path.join(dir, e.name)) : e.isFile() ? [fs.readFileSync(path.join(dir, e.name), 'latin1')] : [])).join('\n');

test('with the real OpenCode: from an empty home, add a custom address and key, test it, and finish a chat', { skip: !process.env.OPENCODE_DIR && 'set OPENCODE_DIR to a downloaded OpenCode', timeout: 120_000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-prov-real-')), cwd = path.join(home, 'project');
  fs.mkdirSync(cwd);
  const api = pretend();
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const address = `http://127.0.0.1:${api.address().port}/v1`;
  const logged = [];
  for (const name of ['log', 'warn', 'error']) t.mock.method(console, name, (...a) => logged.push(format(...a)));
  const oc = createOpencode({ home, dir: path.resolve(process.env.OPENCODE_DIR), env: { PATH: process.env.PATH, HOME: home } });
  const hub = createHub({ opencode: opencodeProvider(oc) }, { uploads: path.join(home, 'uploads'), cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(home, 'workspace.json') });
  const server = createServer({ hub, workspace, opencode: oc, opencodeConfig: createOpencodeConfig({ home, env: {} }), key: 'test-key-0123456789' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => { hub.close(); await oc.close(); server.close(); server.closeAllConnections(); api.close(); fs.rmSync(home, { recursive: true, force: true }); });

  const answers = [];
  const call = async (route, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/opencode/${route}`, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer test-key-0123456789' }, body: body && JSON.stringify(body) });
    const data = await r.json();
    answers.push(JSON.stringify(data));
    return data;
  };
  const form = (more = {}) => ({ custom: true, name: 'Acme', address, kind: 'openai', key: GOOD, headers: { 'x-team': HEADER }, models: [{ id: 'm1' }], ...more });

  assert.deepEqual((await call('providers')).providers, []);
  assert.ok((await call('providers/known')).providers.length > 300);
  assert.deepEqual((await call('providers/models', form())).models.map((m) => m.id), ['m1', 'm2']);

  // before saving: each wrong part is named, and nothing is stored
  for (const [more, part] of [
    [{}, undefined], [{ kind: 'anthropic' }, undefined],
    [{ key: BAD }, 'key'], [{ kind: 'anthropic', key: BAD }, 'key'], [{ key: POOR }, 'quota'], [{ models: [{ id: 'nomodel' }] }, 'model'],
    [{ address: 'http://127.0.0.1:1/v1' }, 'address'], [{ address: address.replace('/v1', '/elsewhere') }, 'address'],
  ]) {
    const result = await call('providers/test', form(more));
    assert.equal(result.part, part, `${JSON.stringify(more)}: ${result.message}`);
    assert.equal(result.ok, !part, result.message);
  }
  assert.deepEqual((await call('providers')).providers, []);
  // a known provider, pointed here instead of its own address
  createOpencodeConfig({ home, env: {} }).edit('', ['providers', 'groq', 'settings', 'baseURL'], address);
  assert.equal((await call('providers/test', { provider: 'groq', key: BAD })).part, 'key');
  assert.equal((await call('providers/test', { provider: 'groq', key: GOOD })).ok, true);

  assert.equal((await call('providers/save', form())).id, 'acme');
  assert.equal((await call('providers/test', { id: 'acme' })).ok, true, 'what is saved, with the saved key');
  await call('providers/default', { model: 'acme/m1' });
  const listed = await call('providers');
  assert.equal(listed.model, 'acme/m1');
  assert.deepEqual(listed.providers.find((p) => p.id === 'acme').models, [{ id: 'm1', name: 'm1' }]);

  // a browser sign-in up to where the provider would be asked: nothing leaves this machine
  const offered = (await call('providers/known')).providers.find((p) => p.id === 'openai').signins;
  assert.match(offered[0].id, /headless|device/);
  const at = await call('providers/signin/start', { provider: 'openai', method: 'chatgpt-browser' });
  assert.deepEqual([at.paste, at.serverOnly, at.type], [true, false, 'oauth'], at.error);
  const pasted = await call('providers/signin/complete', { provider: 'openai', attemptID: at.attemptID, code: 'http://localhost:1455/auth/callback?code=PASTEDSECRET999&state=wrong' });
  assert.match(pasted.error, /different sign-in/);
  assert.doesNotMatch(pasted.error, /PASTEDSECRET999/);
  assert.equal((await call('providers/signin/status', { provider: 'openai', attemptID: at.attemptID })).status, 'pending');
  await call('providers/signin/cancel', { provider: 'openai', attemptID: at.attemptID });
  assert.equal((await call('providers/signin/status', { provider: 'openai', attemptID: at.attemptID })).status, 'failed');

  const logs = () => everything(path.join(home, '.local/share/opencode/log'));
  const secrets = new RegExp([GOOD, BAD, POOR, HEADER, 'PASTEDSECRET999'].join('|'));
  assert.doesNotMatch(logs(), secrets, 'the tests did not reach OpenCode’s log');
  assert.doesNotMatch(fs.readFileSync(path.join(home, '.config/opencode/opencode.jsonc'), 'utf8'), new RegExp(GOOD));

  const id = await hub.create({ provider: 'opencode', cwd, text: 'hello', mode: 'ask', model: 'acme/m1' });
  let view;
  for (let i = 0; i < 300 && !(view?.state === 'idle' && view.items.some((x) => x.kind === 'assistant')); i++) {
    await new Promise((r) => setTimeout(r, 100));
    (await hub.subscribe(id, (e) => { view = e.type === 'snapshot' ? e : view; }))();
  }
  assert.equal(view.items.findLast((x) => x.kind === 'assistant').text, 'All done.');

  assert.match((await call('providers/uses?id=acme')).uses.join(), /default model.*chat/);
  await call('providers/remove', { id: 'acme' });
  assert.equal((await call('providers')).providers.some((p) => p.id === 'acme'), false);

  assert.doesNotMatch(answers.join('\n'), secrets, 'no response holds a key or a header value');
  assert.doesNotMatch(logged.join('\n'), secrets, 'nor Homebot’s log');
  assert.doesNotMatch(logs(), secrets, 'nor OpenCode’s');
});
