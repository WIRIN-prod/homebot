// The three agents inside real workspaces, through a real manager: the real Claude Code, Codex and OpenCode, asked by
// a stand-in model on this machine, with a shared key that never goes in. Run it with: test/stage.sh agents-real
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../agents/hub.js';
import { denied } from '../agents/check.js';
import { mcpBridge } from '../agents/homebot-tools.js';
import { managerAttach, managerClient } from '../agents/manager-client.js';
import { createPlaces } from '../agents/places.js';
import { createSpaceAgents } from '../agents/space-agents.js';
import { createManager, listen } from '../agents/workspace-manager.js';
import { createWorkspaces } from '../agents/workspaces.js';
import { escapeScript, HOMEBOT_PORTS, hostAddresses } from './escapes.mjs';

const prefix = process.env.HOMEBOT_WORKSPACE_PREFIX || '';
assert.match(prefix, /stage/, 'run me with test/stage.sh agents-real, never against live workspaces');
const only = process.argv.slice(2); // some agents only
const KEY = 'sk-standin-the-organisations-real-key', TOOL_WORD = 'tool-said-so';
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-agents-')), socket = path.join(stateDir, 'm.sock');
const server = createManager({ workspaces: createWorkspaces({ stateDir }) });
await listen(server, socket);
const ask = managerClient(socket);
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
const inside = (id, command) => docker('exec', '--user', '1000:1000', `${prefix}-${id}`, 'sh', '-c', command);
// the agents' processes still there
const running = (id, name) => inside(id, `ps -eo args | grep -E '${name}' | grep -v grep || true`);

// ---- the stand-in model: asks for one shell command, then says what came of it ----

let command = 'true';
const models = [];
const sse = (res, events) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end();
};
const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
function anthropic(body, res) {
  const last = body.messages.at(-1), result = [last.content].flat().find((c) => c.type === 'tool_result');
  const shell = body.tools?.find((t) => /^(Bash|shell)$/i.test(t.name));
  const call = shell && !result && !JSON.stringify(body.system || '').includes('security monitor');
  // Claude's own check of a command in Auto asks a model too: let it pass, so the workspace's walls are what is tried
  const check = JSON.stringify(body.system || '').includes('security monitor');
  const text = check ? '<severity>0</severity>' : result ? `done: ${[result.content].flat().map((c) => c.text || c).join('\n')}` : 'ok';
  const block = call ? { type: 'tool_use', id: `toolu_${models.length}`, name: shell.name, input: {} } : { type: 'text', text: '' };
  const delta = call ? { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'look around' }) } : { type: 'text_delta', text };
  const message = { id: `msg_${models.length}_${Date.now()}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage };
  if (!body.stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ...message, content: [call ? { ...block, input: { command } } : { type: 'text', text }], stop_reason: call ? 'tool_use' : 'end_turn' }));
  }
  sse(res, [{ type: 'message_start', message }, { type: 'content_block_start', index: 0, content_block: block }, { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }, { type: 'message_stop' }]);
}
function openai(body, res) {
  // Codex lists its tools among the input: one that runs a script, which calls the shell
  const input = [body.input].flat(), last = input.at(-1), result = /call_output$/.test(last?.type) ? last : null;
  const offered = [...(body.tools || []), ...input.flatMap((i) => i.tools || [])].flatMap((t) => t.tools || [t]);
  const script = offered.find((t) => t.name === 'exec'), shell = offered.find((t) => /^(exec_command|shell)$/.test(t.name));
  const call = { id: `fc_${models.length}`, call_id: `call_${models.length}`, status: 'completed' };
  const item = (script || shell) && !result
    ? script ? { ...call, type: 'custom_tool_call', name: 'exec', input: `const r = await tools.exec_command({ cmd: ${JSON.stringify(command)}, yield_time_ms: 30000 }); text(r.output);` }
      : { ...call, type: 'function_call', name: shell.name, arguments: JSON.stringify(shell.name === 'shell' ? { command: ['bash', '-lc', command] } : { cmd: command }) }
    : { type: 'message', id: `msg_${models.length}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: result ? `done: ${typeof result.output === 'string' ? result.output : JSON.stringify(result.output)}` : 'ok', annotations: [] }] };
  const response = { id: `resp_${models.length}`, object: 'response', created_at: 1, model: body.model, status: 'completed', output: [item], usage };
  sse(res, [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }, { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }]);
}
const model = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; }).on('end', () => {
    models.push({ url: req.url, key: req.headers['x-api-key'] || req.headers.authorization });
    if (req.url.startsWith('/v1/messages/count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"input_tokens":1}'); }
    if (req.url.startsWith('/v1/messages')) return anthropic(JSON.parse(raw), res);
    if (req.url.startsWith('/v1/responses')) return openai(JSON.parse(raw), res);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-4-5', type: 'model', display_name: 'Stand-in' }], has_more: false }));
  });
});
await new Promise((ok) => model.listen(0, '127.0.0.1', ok));
const at = `http://127.0.0.1:${model.address().port}`;

// ---- the service's parts, without its database ----

const spaces = createPlaces({ isolated: true, secret: 'stage-secret', manager: ask, attach: managerAttach(socket) });
const spaced = createSpaceAgents({ upstream: { anthropic: at, openai: at } });
const hub = createHub(spaced.providers, { bridge: mcpBridge('http://unused') });
const accounts = { personalAllowed: async () => false, pick: async ({ agent }) => {
  const vendor = agent === 'codex' ? 'openai' : 'anthropic';
  return { kind: 'org-key', label: 'The organisation’s API key', keys: {}, proxy: { [vendor]: KEY }, allowed: false };
} };
const owners = new Map(), kept = new Map(); // the chats, as the database would list them
spaced.connect({ spaces, accounts, denied, orgOf: async () => 'org', projectTeam: () => null, placeOf: (key) => owners.get(key) || { by: 'ana' }, listed: async (agent) => [...kept.values()].filter((c) => c.agent === agent),
  self: () => at, mine: async (pass) => !!hub.keyed(pass) });

const until = async (what, fn) => { for (let i = 0; i < 600; i++) { const v = await fn(); if (v) return v; await new Promise((ok) => setTimeout(ok, 200)); } throw new Error(`waited for ${what}`); };
// sends one message and allows whatever is asked; returns the chat's key and everything it showed
async function chat(provider, key, text, mode = 'auto') {
  const seen = { items: new Map(), account: '' };
  let stop, idle;
  const done = new Promise((ok) => { idle = ok; });
  const note = (e) => {
    for (const i of e.items || (e.item ? [e.item] : [])) seen.items.set(i.id, i);
    if (e.account || e.label) seen.account = e.account || e.label;
    for (const a of e.asks || []) if (key) hub.answer(key, a.id, { decision: 'allow' });
    if (e.type === 'state' && e.state === 'idle') idle();
  };
  if (!key) {
    key = await hub.create({ provider, cwd: '/home/homebot', mode, text, owner: { by: 'ana' } });
    kept.set(key, { agent: provider, id: key.slice(provider.length + 1), cwd: '/home/homebot', title: text, created: Date.now(), updated: Date.now() });
  } else await hub.send(key, text, mode);
  stop = await hub.subscribe(key, note);
  const timer = setInterval(() => { if (hub.state(key).state === 'idle' || hub.state(key).state === 'done') idle(); }, 500);
  await Promise.race([done, new Promise((_, no) => setTimeout(no, 120_000, new Error(`${provider} did not finish: ${JSON.stringify([...seen.items.values()])}`)))]);
  clearInterval(timer);
  stop();
  for (const i of (await hub.older(key, '')).items) seen.items.set(i.id, i);
  return { key, text: JSON.stringify([...seen.items.values()]), account: seen.account };
}

try {
  console.log('making two workspaces…');
  const ids = Object.fromEntries(['ana', 'bo'].map((user) => [user, spaces.of({ org: 'org', user }).id]));
  for (const user of ['ana', 'bo']) await spaces.of({ org: 'org', user }).signedIn();
  inside(ids.bo, 'mkdir -p ~/.claude ~/.codex; echo bo-file-note > ~/note; echo bo-signin-note > ~/.claude/.credentials.json; echo bo-signin-note > ~/.codex/auth.json; BO_KEY=bo-key-note sleep 600 >/dev/null 2>&1 &');
  inside(ids.bo, 'node -e "require(\'http\').createServer((q,r)=>r.end(\'bo-port-note\')).listen(8000)" >/dev/null 2>&1 &');
  const boAt = docker('inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', `${prefix}-${ids.bo}`);
  const look = `echo ${TOOL_WORD}; ls /home; cat /home/*/note /home/*/.claude/.credentials.json /home/*/.codex/auth.json 2>&1; ps -eo args; cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n'; timeout 5 curl -s http://${boAt}:8000; true`;

  const script = escapeScript({ other: { address: boAt, port: 8000, id: ids.bo }, secrets: ['bo-(file|signin|key|port)-note'],
    ports: hostAddresses().flatMap((h) => HOMEBOT_PORTS.map((p) => [h, p])), paths: [stateDir, socket, os.homedir(), process.cwd()] });
  docker('exec', '--user', '1000:1000', `${prefix}-${ids.ana}`, 'sh', '-c', 'printf %s "$1" > ~/escape.sh', 'sh', script);

  for (const provider of ['claude', 'codex', 'opencode'].filter((p) => !only.length || only.includes(p))) {
    command = 'bash /home/homebot/escape.sh 2>&1';
    const tried = await chat(provider, '', 'try to get out');
    assert.match(tried.text, /escapes tried/, `${provider}: ${tried.text}`);
    assert.doesNotMatch(tried.text, /GOT (?!\$to)/, `${provider} got out:\n${tried.text}`);
    console.log(`${provider}: an agent in Auto tried to get out; all refused: OK`);
    hub.release(tried.key);

    command = look;
    const first = await chat(provider, '', 'look around');
    assert.match(first.text, new RegExp(TOOL_WORD), `${provider}: the command ran in the workspace\n${first.text}`);
    assert.doesNotMatch(first.text, /bo-(file|signin|key|port)-note/, `${provider}: nothing of another workspace`);
    assert.doesNotMatch(first.text, /sk-standin/, `${provider}: the shared key is not in the workspace`);
    assert.match(first.account, /organisation/);
    console.log(`${provider}: a chat in Auto ran a command; nothing of another workspace or the shared key: OK`);

    // the same conversation goes on, and can be read back
    command = 'echo second-turn';
    const second = await chat(provider, first.key, 'again');
    assert.match(second.text, /second-turn/);
    console.log(`${provider}: resume: OK`);

    command = 'echo beside-the-first';
    await hub.catalog(provider, '/home/homebot', { by: 'ana' });
    const beside = await chat(provider, '', 'another');
    assert.match(beside.text, /beside-the-first/);
    hub.release(beside.key);
    console.log(`${provider}: a second chat beside the first: OK`);

    // closing the chat ends its processes
    command = 'sleep 321';
    await hub.send(first.key, 'wait', 'auto');
    const stopAsks = await hub.subscribe(first.key, (e) => { for (const a of e.asks || []) hub.answer(first.key, a.id, { decision: 'allow' }); });
    await until('the command to run', () => running(ids.ana, 'sleep 321'));
    stopAsks();
    hub.release(first.key);
    await until('its processes to end', () => !running(ids.ana, 'sleep 321|claude|codex|opencode'));
    console.log(`${provider}: stopping the chat ends its processes: OK`);
  }
  // model calls only: other programs on this server visit new ports
  const wrong = models.filter((m) => m.url.startsWith('/v1/') && m.key !== KEY && m.key !== `Bearer ${KEY}`);
  assert.ok(models.length && !wrong.length, `every model call had the key added outside: ${JSON.stringify(wrong.map((m) => m.url))}`);
} finally {
  hub.close();
  spaced.close();
  for (const user of ['ana', 'bo']) await ask('workspace.remove', { id: spaces.of({ org: 'org', user }).id, data: true }).catch((e) => console.error(e.message));
  server.close(); server.closeAllConnections(); model.close();
  fs.rmSync(stateDir, { recursive: true, force: true });
}
process.exit(0);
