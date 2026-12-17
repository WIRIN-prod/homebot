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
const ticketFields = { title: { type: 'string' }, text: { type: 'string', description: 'what it is and what done looks like (Markdown)' }, points: { type: 'number' }, priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] }, labels: { type: 'array', items: { type: 'string' } } };
const TICKET_TOOLS = {
  ticket_list: ['List the tickets on this project’s board: number, type, column, title, points, parent.', obj({})],
  ticket_create: ['Add a ticket to this project’s board. From a step of a ticket’s workflow it goes inside that ticket and the run works through it; from any other chat it lands in the Backlog for the user to sort. type is one of the board’s types (epic, feature, story, bug, task by default); parent is a ticket number such as 12 (a step’s own ticket by default).',
    obj({ ...ticketFields, type: { type: 'string' }, parent: { type: 'string' } }, ['title'])],
  ticket_update: ['Change a ticket on this project’s board, by number. done: true marks a ticket inside yours as finished.', obj({ id: { type: 'string', description: 'ticket number, e.g. 12' }, ...ticketFields, done: { type: 'boolean' } }, ['id'])],
  ticket_report: ['When you are a step of a ticket’s workflow: your report on the ticket (Markdown), which the user and the next steps read. failed: true if the step could not be done.', obj({ notes: { type: 'string' }, failed: { type: 'boolean' } }, ['notes'])],
  ticket_ask: ['When you are the planning step of a ticket’s workflow: ask the user everything you need decided, in one call. Give options where you can, the one you would pick first. End your turn after it; the answers arrive as the next message.',
    obj({ questions: { type: 'array', items: obj({ question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, ['question']) } }, ['questions'])],
};
for (const [name, [description, inputSchema]] of Object.entries(TICKET_TOOLS)) TOOLS.push({ name, description, inputSchema });
TOOLS.push(...TOOLS_UI);

// a call that waits for the person comes back as "still waiting" every minute; ask again (without the arguments) until it is answered
async function post(route, payload) {
  for (let askId; ;) {
    const response = await fetch(`${url}/api/${route}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(askId ? { term, askId } : payload) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (!data.waiting) return data.text;
    askId = data.askId;
  }
}
function call(name, args) {
  if (UI_NAMES.has(name)) return post(`ui/${name}`, { term, args });
  if (TICKET_TOOLS[name]) return post('tickets/tool', { term, tool: name, args });
  if (APP_TOOLS[name]) return post('apps/tool', { term, tool: name === 'secret_list' ? 'secrets' : name.slice(4), args });
  return post(`terminal/${name === 'terminal_run' ? 'run' : 'read'}`, { term, ...args });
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
