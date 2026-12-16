// Homebot's own tools (terminal, apps, UI elements), as a stdio MCP server both Claude and Codex can start. It only forwards to the agent service.
import readline from 'node:readline';
import { TOOLS_UI, UI_NAMES } from './ui-tools.js';

const { HOMEBOT_AGENTS: url, HOMEBOT_KEY: key, HOMEBOT_TERM: term } = process.env;
const TOOLS = [
  { name: 'terminal_run', description: 'Type a command into the shared terminal and wait for it to finish. The user can see and use this terminal. If the result says it is waiting for the user (a password prompt), tell them and call terminal_read later; never ask them to paste a password into the chat. Set ask to true to have the user approve the command first, for example after a failure that needs their go-ahead.',
    inputSchema: { type: 'object', properties: { command: { type: 'string' }, ask: { type: 'boolean' } }, required: ['command'] } },
  { name: 'terminal_read', description: 'Read the current screen of the shared terminal.', inputSchema: { type: 'object', properties: {} } },
];
const obj = (properties, required = []) => ({ type: 'object', properties, required });
const appFields = { id: { type: 'string', description: 'lowercase letters, digits, dashes' }, name: { type: 'string' }, description: { type: 'string' }, code: { type: 'string', description: 'the whole main.py' }, requirements: { type: 'string' },
  cron: { type: 'string', description: 'five fields; empty for manual only' }, timezone: { type: 'string' }, parameters: { type: 'object' }, secrets: { type: 'array', items: { type: 'string' } } };
const APP_TOOLS = {
  app_guide: ['How to write an app for Homebot (read this before writing one).', obj({})],
  app_list: ['List the apps with their schedule and last run.', obj({})],
  app_get: ['Show one app: its code, settings and recent runs.', obj({ id: { type: 'string' } }, ['id'])],
  app_test: ['Run an app once in a sandbox without keeping it. Required, with the same code, before app_create or app_update.', obj(appFields, ['code'])],
  app_create: ['Keep a tested program as a new app that runs on its schedule. The user is asked to approve.', obj(appFields, ['id', 'code'])],
  app_update: ['Replace an existing app’s program or schedule (test it first).', obj(appFields, ['id', 'code'])],
  app_delete: ['Delete an app (the user is asked to approve).', obj({ id: { type: 'string' } }, ['id'])],
  app_run: ['Run an app now and return the run id.', obj({ id: { type: 'string' }, parameters: { type: 'object' } }, ['id'])],
  app_logs: ['Steps and log of a run; omit run for the latest.', obj({ id: { type: 'string' }, run: { type: 'string' } }, ['id'])],
  secret_list: ['Names of the secrets the user has stored (values are never shown).', obj({})],
};
for (const [name, [description, inputSchema]] of Object.entries(APP_TOOLS)) TOOLS.push({ name, description, inputSchema });
TOOLS.push(...TOOLS_UI);

async function call(name, args) {
  if (APP_TOOLS[name] || UI_NAMES.has(name)) {
    const response = await fetch(`${url}/api/${UI_NAMES.has(name) ? `ui/${name}` : 'apps/tool'}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ term, tool: name === 'secret_list' ? 'secrets' : name.slice(4), args }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data.text;
  }
  const response = await fetch(`${url}/api/terminal/${name === 'terminal_run' ? 'run' : 'read'}`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ term, ...args }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data.text;
}

const reply = (id, result, error) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) })}\n`);
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return; // notifications need no answer
  if (m.method === 'initialize') return reply(m.id, { protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'homebot', version: '1' } });
  if (m.method === 'tools/list') return reply(m.id, { tools: TOOLS });
  if (m.method === 'tools/call') {
    try { return reply(m.id, { content: [{ type: 'text', text: await call(m.params.name, m.params.arguments || {}) }] }); }
    catch (e) { return reply(m.id, { content: [{ type: 'text', text: e.message }], isError: true }); }
  }
  reply(m.id, null, { code: -32601, message: 'Unknown method' });
});
