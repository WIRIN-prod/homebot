// Homebot's own tools (terminal, apps, tickets, UI elements): their list, and how a call is forwarded to the agent service.
// The MCP server (Claude, Codex) and the OpenCode plugin both use it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS_UI, UI_NAMES } from './ui-tools.js';

const TOOLS = [
  { name: 'terminal_run', description: 'Type a command into the shared terminal and wait for it to finish. The user can see and use this terminal. If the result says it is waiting for the user (a password prompt), tell them and call terminal_read later; never ask them to paste a password into the chat. Set ask to true to have the user approve the command first, for example after a failure that needs their go-ahead.',
    inputSchema: { type: 'object', properties: { command: { type: 'string' }, ask: { type: 'boolean' } }, required: ['command'] } },
  { name: 'terminal_read', description: 'Read the current screen of the shared terminal.', inputSchema: { type: 'object', properties: {} } },
];
const obj = (properties, required = []) => ({ type: 'object', properties, required });
const appFields = { id: { type: 'string', description: 'lowercase letters, digits, dashes' }, name: { type: 'string' }, description: { type: 'string' },
  files: { type: 'object', additionalProperties: { type: 'string' }, description: 'the whole app: file name → text, with main.py or server.js; see app_guide' },
  calls: { type: 'array', items: { type: 'object' }, description: 'app_test: what to try, like {"method", "path", "body", "status", "contains"} or {"flow", "parameters"}' },
  schedules: { type: 'object', description: 'flow name → {"cron", "timezone"}' }, webhook: { type: 'string', description: 'the flow a webhook call starts' },
  settings: { type: 'object', description: 'step or flow name → its arguments’ defaults' }, secrets: { type: 'array', items: { type: 'string' } },
  access: { type: 'array', items: { type: 'string' }, description: 'app_create: what the user must still allow under Access for it to work, in words; shown on the approval card' },
  reason: { type: 'string', description: 'app_create and app_update: one line saying what this version does or changes' } };
const APP_TOOLS = {
  app_guide: ['How to write an app for Homebot (read this before writing one).', obj({})],
  app_list: ['List the apps with their schedule and last run.', obj({})],
  app_get: ['Show one app: its files, settings, links and recent runs.', obj({ id: { type: 'string' } }, ['id'])],
  app_test: ['Build an app and start it in a sandbox, without keeping it. Required, with the same files, before app_create or app_update.', obj(appFields, ['id', 'files'])],
  app_create: ['Keep a tested app and start it. The user is asked to approve. The answer has its link.', obj(appFields, ['id', 'files'])],
  app_update: ['Replace an existing app’s files or schedules (test them first).', obj(appFields, ['id', 'files'])],
  app_delete: ['Delete an app (the user is asked to approve).', obj({ id: { type: 'string' } }, ['id'])],
  app_run: ['Run one of an app’s flows now ("run" unless named) and return the run id.', obj({ id: { type: 'string' }, flow: { type: 'string' }, parameters: { type: 'object' } }, ['id'])],
  app_logs: ['A run’s steps and log, and what the app’s container printed; omit run for the latest.', obj({ id: { type: 'string' }, run: { type: 'string' } }, ['id'])],
  secret_list: ['Per app, the names of the secrets that are set and missing (values are never shown).', obj({})],
};
for (const [name, [description, inputSchema]] of Object.entries(APP_TOOLS)) TOOLS.push({ name, description, inputSchema });
const ticketFields = { title: { type: 'string' }, text: { type: 'string', description: 'what it is and what done looks like (Markdown)' }, points: { type: 'number' }, priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] }, labels: { type: 'array', items: { type: 'string' } } };
const after = { type: 'array', items: { type: 'string' }, description: 'numbers of the tickets it must wait for, inside the same outermost ticket; [] for none' };
const TICKET_TOOLS = {
  ticket_list: ['List the tickets on this project’s board: number, type, column, title, points, parent, what it waits for.', obj({})],
  ticket_create: ['Add a ticket to this project’s board. From a step of a ticket’s workflow it goes inside that ticket and the run works through it, without asking. From any other chat the user is first shown the whole ticket and answers Create or No (in Auto mode it is created at once); if they say no, ask what to change rather than trying again unchanged. It then lands in the Backlog, or starts at once with start: true. type is one of the board’s types (epic, feature, story, bug, task by default); parent is a ticket number such as 12 (a step’s own ticket by default); workflow is the id of a saved workflow to run instead of the type’s (not for steps).',
    obj({ ...ticketFields, after, type: { type: 'string' }, parent: { type: 'string' }, workflow: { type: 'string' }, start: { type: 'boolean', description: 'start its workflow once created (not for steps)' } }, ['title'])],
  ticket_update: ['Change a ticket on this project’s board, by number. done: true marks a ticket inside yours as finished.', obj({ id: { type: 'string', description: 'ticket number, e.g. 12' }, ...ticketFields, after, done: { type: 'boolean' } }, ['id'])],
  ticket_report: ['When you are a step of a ticket’s workflow: your report on the ticket (Markdown), which the user and the next steps read. changes: true if your step checks the work and it needs changes: notes then say exactly what, for the step that fixes it. failed: true if the step could not be done.', obj({ notes: { type: 'string' }, changes: { type: 'boolean' }, failed: { type: 'boolean' } }, ['notes'])],
  ticket_ask: ['When you are the planning step of a ticket’s workflow: ask the user everything you need decided, in one call. Give options where you can, the one you would pick first. End your turn after it; the answers arrive as the next message.',
    obj({ questions: { type: 'array', items: obj({ question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, ['question']) } }, ['questions'])],
};
for (const [name, [description, inputSchema]] of Object.entries(TICKET_TOOLS)) TOOLS.push({ name, description, inputSchema });
// the chat beside a workflow on the board has these, and nothing that works on files or apps
const str = { type: 'string' }, bool = { type: 'boolean' };
const WORKFLOW_TOOLS = {
  workflow_get: ['The workflow as the user sees it now, with changes not saved yet, and its rev.', obj({})],
  workflow_options: ['What steps can be set to here: agents with their models, effort levels and skills, permissions, and the board’s working columns.', obj({})],
  workflow_propose: ['Show the user a changed workflow as a draft. Send all of it: steps you leave out are removed; fields you leave out of a step that exists stay as they are. Call workflow_get first and pass its rev.',
    obj({ rev: { type: 'number' }, workflow: obj({ name: str, worktree: { ...bool, description: 'each ticket gets its own worktree and branch' },
      nodes: { type: 'array', items: obj({ id: { ...str, description: 'lowercase letters, digits and dashes; keep the id of a step that exists' }, name: str, provider: str, model: { ...str, description: 'empty for the default' }, effort: { ...str, description: 'empty for the default' },
        mode: { ...str, description: 'permissions' }, skills: { type: 'array', items: str }, prompt: { ...str, description: 'what this step does' }, column: { ...str, description: 'id of the column its card sits in' }, gate: bool, each: bool, questions: bool, back: { ...str, description: 'id of the earlier step that fixes what this one finds; empty for none' } }, ['id', 'name', 'prompt']) },
      edges: { type: 'array', items: obj({ from: str, to: str }, ['from', 'to']) } }, ['nodes', 'edges']) }, ['rev', 'workflow'])],
};
// the chat beside the New ticket form has these: it proposes, the user creates
const DRAFT_TOOLS = {
  ticket_draft: ['The New ticket form as the user sees it now, with the board’s ticket types (and which types each may go inside), story points, priorities, saved workflows and this project’s tickets.', obj({})],
  ticket_propose: ['Fill the New ticket form beside this chat with your proposal, as a draft the user checks and edits. Fields you leave out stay as the form has them. It never creates the ticket: only the user does, with Add.',
    obj({ ...ticketFields, type: str, parent: { ...str, description: 'number of the ticket it goes inside; empty for none' }, workflow: { ...str, description: 'id of a saved workflow; empty for the type’s' } })],
};
const listed = (tools) => Object.entries(tools).map(([name, [description, inputSchema]]) => ({ name, description, inputSchema }));
export const toolsFor = (kind) => [...(kind === 'ticket' ? listed(DRAFT_TOOLS) : kind === 'workflow' ? listed(WORKFLOW_TOOLS) : TOOLS), ...TOOLS_UI];

// a call that waits for the person comes back as "still waiting" every minute; ask again (without the arguments) until it is answered
async function post({ url, key, signal }, term, route, payload) {
  for (let askId; ;) {
    const response = await fetch(`${url}/api/${route}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(askId ? { term, askId } : payload), signal });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (!data.waiting) return data.text;
    askId = data.askId;
  }
}
// to: { url, key, signal? }; term: how the service knows which chat is calling
export function callTool(to, term, name, args) {
  const send = (route, payload) => post(to, term, route, payload);
  if (UI_NAMES.has(name)) return send(`ui/${name}`, { term, args });
  if (DRAFT_TOOLS[name]) return send('ticket-draft/tool', { term, tool: name, args });
  if (WORKFLOW_TOOLS[name]) return send('workflows/tool', { term, tool: name, args });
  if (TICKET_TOOLS[name]) return send('tickets/tool', { term, tool: name, args });
  if (APP_TOOLS[name]) return send('apps/tool', { term, tool: name === 'secret_list' ? 'secrets' : name.slice(4), args });
  // only what these take: the model's arguments must not say which chat is calling
  if (name === 'terminal_run') return send('terminal/run', { term, command: args.command, ask: args.ask });
  return send('terminal/read', { term });
}

// Each running chat has its own key (hub.js), which opens the tool routes and nothing else. Claude's and Codex's tool
// server is started with it; OpenCode has one server for every chat, so its plugin reads each chat's from a file.
export const mcpBridge = (url) => ({ script: fileURLToPath(new URL('./terminal-mcp.js', import.meta.url)), url });
const keys = (bridge) => path.join(path.dirname(bridge), 'chats');
export const keyFile = (bridge, session) => {
  if (!/^[\w-]+$/.test(session)) throw new Error('Bad session id.');
  return path.join(keys(bridge), session);
};
export function writeBridge(dir, { url }) {
  const file = path.join(dir, 'tools.json');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.rmSync(file, { force: true }); // so the mode below is the file's, whatever was there
  fs.rmSync(keys(file), { recursive: true, force: true }); // no key outlives the service that made it
  fs.writeFileSync(file, JSON.stringify({ url }), { mode: 0o600 });
  return file;
}
export function writeKey(bridge, session, key) {
  const file = keyFile(bridge, session);
  fs.mkdirSync(keys(bridge), { recursive: true, mode: 0o700 });
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, key, { mode: 0o600 });
}
