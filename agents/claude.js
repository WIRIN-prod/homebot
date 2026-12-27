// Claude Code through the Claude Agent SDK, with the host's own sign-in, settings, skills and hooks.
import os from 'node:os';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { denied, KEEPS } from './check.js';
import { claudeMcp, createConfig, fingerprint } from './config.js';
import { claudeUntrusted } from './opencode-trust.js';
import { claudeCounts, claudeUsage, modelName } from './spend.js';
import { readPlain } from './safe-fs.js';
import { appUi, UI_NAMES } from './ui-tools.js';

export const clip = (s, n = 4000) => (s.length > n ? `${s.slice(0, n)}\n… (cut)` : s);
const textOf = (content) => (typeof content === 'string' ? content : (content || []).map((c) => c.text || '').join('\n'));
export const summarize = (input = {}, n = 300) => clip(String(input.command || input.file_path || input.notebook_path || input.path || input.pattern || input.url || input.query || input.description || JSON.stringify(input)), n);
// what an approval card shows: every argument, nothing cut
const whole = (args = {}) => {
  const all = Object.entries(args);
  return all.length === 1 && typeof all[0][1] === 'string' ? all[0][1] : all.map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}`).join('\n');
};
const PERMISSION = { ask: 'default', edits: 'acceptEdits', read: 'plan', auto: 'auto' };
const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
// what the model can look at directly; every file's path is also in the message text
export const imageFiles = (files = []) => files.filter((f) => IMAGES[path.extname(f).toLowerCase()] && (fs.statSync(f, { throwIfNoEntry: false })?.size ?? 0) <= 5_000_000);

export const terminalEnv = (t) => ({ HOMEBOT_AGENTS: t.url, HOMEBOT_KEY: t.key, HOMEBOT_TERM: t.term, ...(t.kind ? { HOMEBOT_KIND: t.kind } : {}) });
const allowed = (names) => names.map((n) => `mcp__homebot__${n}`);
// the chat beside a workflow on the board: no files, no shell, none of your own settings or hooks; only the workflow's tools
const WORKFLOW_CHAT = {
  settingSources: [], tools: [], strictMcpConfig: true, allowedTools: allowed(['workflow_get', 'workflow_options', 'workflow_propose', ...UI_NAMES]),
  systemPrompt: `You help the user set up one workflow of Homebot's board, a software factory. A started ticket runs through the workflow's steps; each step is its own AI chat with its own agent, model, effort, permissions, skills and instructions, and all steps of a ticket share one git worktree. The user sees the workflow as a graph beside this chat.

Call workflow_get before every change, since the user edits it too, and workflow_options before you name a model, effort, skill, permission or column. Make changes with workflow_propose: it shows them as a draft on the graph, and only the user can save it. Never say something is saved.

How a workflow works: edges say which step waits for which; steps with nothing between them run at the same time. A step's prompt is its instructions; it also gets the ticket, the earlier steps' reports and how to report, so do not repeat those. back names an earlier step that fixes what this step finds; after a fix this step checks again, up to three times, then the ticket waits for the user. each gives every sub-ticket its own chat. questions lets a step ask the user; gate makes it wait for the user's OK. Nobody watches a run, so steps normally use auto permissions. A step can also be set up like a whole chat; workflow_options lists these advanced fields under advanced, with what each may hold: system (extra instructions for its system prompt), allow and block (tool names), mcp (only these MCP servers), agents (subagents it may hand work to), turns (a turn limit) and ownSettings (false leaves out the user's own settings and hooks). Each agent takes only the fields in its setup list there, and has its own tool names. Name only tools, MCP servers and subagent models that workflow_options lists. Leave a field out to keep it as it is; send it empty (or mcp: null) to clear it. Set these only when asked or clearly needed.

If a request can be read in ways that lead to different workflows, ask first, briefly. Otherwise make the change and say in a sentence or two what is different. Change only what was asked. Write plainly, for someone who does not write code.`,
};
// a board step's own setup (tasks.js checkSetup) as SDK options; `servers` gives the MCP servers configured for its folder, by name.
// Homebot's own server and tools are added by open() and stay, whatever the step blocks or picks.
export function stepOptions(setup, servers = () => ({})) {
  if (!setup) return {};
  const o = {};
  if (setup.system) o.systemPrompt = { type: 'preset', preset: 'claude_code', append: setup.system };
  if (setup.allow?.length) o.allowedTools = setup.allow;
  if (setup.block?.length) o.disallowedTools = setup.block.filter((t) => !KEEPS(t));
  if (Array.isArray(setup.mcp)) { // only the ones picked, by name from what is configured here; nothing from the UI runs as given
    const known = servers();
    o.strictMcpConfig = true;
    o.mcpServers = Object.fromEntries(setup.mcp.filter((n) => n !== 'homebot' && Object.hasOwn(known, n)).map((n) => [n, known[n]]));
  }
  if (setup.agents?.length) o.agents = Object.fromEntries(setup.agents.map((a) => [a.name, { description: a.description, prompt: a.prompt, ...(a.tools?.length ? { tools: a.tools } : {}), ...(a.model ? { model: a.model } : {}) }]));
  if (setup.turns) o.maxTurns = setup.turns;
  if (setup.ownSettings === false) o.settingSources = ['project', 'local']; // the project's settings and CLAUDE.md, not yours
  return o;
}

// the deny rules for Bash that reach a chat, from your settings, the folder's and a board step's blocked tools
export function bashDenies(home, cwd, setup) {
  const files = [...(setup?.ownSettings === false ? [] : [path.join(home, '.claude/settings.json')]),
    path.join(cwd, '.claude/settings.json'), path.join(cwd, '.claude/settings.local.json'), '/etc/claude-code/managed-settings.json'];
  const written = files.flatMap((f) => { try { return JSON.parse(readPlain(f)).permissions?.deny || []; } catch { return []; } });
  return [...written, ...(setup?.block || [])].flatMap((t) => {
    const m = String(t).match(/^Bash(?:\((.*)\))?$/s);
    return m ? [{ action: 'shell', resource: (m[1] || '*').replace(/:\*$/, ' *'), effect: 'deny' }] : [];
  });
}

// the project's own commands and skills, by reading their files: asking Claude for them would load the folder's hooks and MCP servers
function projectCommands(home, cwd) {
  const dir = path.join(cwd, '.claude/commands');
  let files = [];
  try { files = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.md')); } catch {}
  return [...files.map((f) => ({ name: f.slice(0, -3).split(path.sep).join(':'), description: head(path.join(dir, f)) })),
    ...createConfig({ home }).skills([cwd]).filter((s) => s.where === cwd)]
    .map(({ name, description }) => ({ insert: `/${name} `, name: `/${name}`, description }));
}
const head = (file) => { try { return readPlain(file).match(/^---\n[\s\S]*?^description:[ \t]*(.*)$/m)?.[1].trim().slice(0, 300) || ''; } catch { return ''; } };

// the chat beside the board's New ticket form. It may read the project to understand the ask, and must change nothing. Safest setup:
// only the read tools exist (`tools`), so there is no Bash, Edit, Write or web to switch on; dontAsk refuses anything not listed in
// allowedTools without asking; none of your own settings, hooks or MCP servers. Read is allowed by name rather than by a path rule, so
// it can also read outside the folder; with nothing that writes or sends anything, what it reads only reaches you.
const READ = ['Read', 'Grep', 'Glob'];
const TICKET_CHAT = {
  settingSources: [], tools: READ, strictMcpConfig: true, permissionMode: 'dontAsk', allowedTools: [...READ, ...allowed(['ticket_draft', 'ticket_propose', ...UI_NAMES])],
  systemPrompt: `You help the user write one ticket for Homebot's board, a software factory: a started ticket is planned, built and reviewed by AI steps that open a pull request. The user sees the New ticket form beside this chat. You work in the project's folder and may read its code to understand the request, but you cannot change anything.

First understand what the user wants and why. Ask about what is unclear, briefly, one or two questions at a time; the ask_choice, ask_confirm and ask_form tools show questions with buttons. Read the code when it helps you write a better ticket. Then call ticket_draft (the form as it is now, the ticket types, points, workflows and the project's tickets) and ticket_propose with the whole ticket: a short title, a description that says what it is, why, and what done looks like (Markdown), the type, story points if the type uses them, priority, labels, a parent ticket if it belongs inside one, and a workflow only if the user wants one other than the type's.

Your proposal fills the form as a draft. You can never create the ticket: the user checks it and presses Add or Add and start. Never say it is created. Change the draft again whenever they ask. Write plainly, for someone who may not write code.`,
};
// the same words for OpenCode, where these two chats run when Claude is not set up
export const CHAT_PROMPTS = { workflow: WORKFLOW_CHAT.systemPrompt, ticket: TICKET_CHAT.systemPrompt };
const lines = (sign, text) => (text ? String(text).split('\n').map((l) => `${sign} ${l}`) : []);
function diffOf(name, input = {}) {
  const edits = name === 'MultiEdit' ? input.edits || [] : name === 'Edit' ? [input] : name === 'Write' ? [{ new_string: input.content }] : [];
  return clip(edits.flatMap((e) => [...lines('-', e.old_string), ...lines('+', e.new_string)]).join('\n'), 8000);
}

// what a call adds to the plan or starts
function extras(name, input = {}) {
  if (name === 'Agent' || name === 'Task') return { agent: { type: input.subagent_type || 'agent', prompt: clip(String(input.prompt || '')) }, summary: clip(String(input.description || ''), 300) };
  if (name === 'TodoWrite') return { todos: (input.todos || []).map((t) => ({ text: String(t.content), status: t.status })) };
  if (name === 'TaskCreate') return { todo: { subject: input.subject } };
  if (name === 'TaskUpdate') return { todo: { id: String(input.taskId), status: input.status, subject: input.subject } };
  if (name === 'ExitPlanMode') return { plan: clip(String(input.plan || '')) };
  const ui = name.startsWith('mcp__homebot__') && name.slice(14);
  if (UI_NAMES.has(ui)) return { ui: { tool: ui, data: input } }; // the page draws it
  return appUi(ui, input);
}

// the tags the SDK stores its own messages under; other text that starts with < is what you typed
const SDK_TAG = /^<(command-(name|message|args)|local-command-(stdout|stderr|caveat)|bash-(input|stdout|stderr)|task-notification|system-reminder|user-memory-input|ide_(opened_file|selection))[\s>]/;
const COMPACTED = 'This session is being continued from a previous conversation';
// slash commands and their output are stored as tagged text
function command(text) {
  const name = text.match(/<command-name>([^<]*)<\/command-name>/)?.[1];
  if (name) return { kind: 'user', text: `${name} ${text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] || ''}`.trim() };
  const out = text.match(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/)?.[1]?.replace(/\x1b\[[\d;]*m/g, '').trim();
  return out && out !== 'Compacted' ? { kind: 'note', text: clip(out) } : null;
}

// turns SDK messages (live or from history) into chat events
export function claudeReader(emit) {
  const tools = new Map(), streamed = new Map(), blocks = new Map(); // tool id -> item; message id -> text item ids awaiting their final form
  let current = '';
  const item = (it) => emit({ type: 'item', item: it });
  const runs = new Map(); // task id -> the subagent call it belongs to, or its own line
  const patch = (id, fields, agent = {}) => { const t = { ...tools.get(id), ...fields }; t.agent = { ...t.agent, ...agent }; tools.set(id, t); item(t); };
  const used = (u) => (u ? { tools: u.tool_uses, tokens: u.total_tokens, ms: u.duration_ms } : {});
  function task(m) {
    if (m.subtype === 'task_started') {
      if (m.ambient || m.skip_transcript) return;
      if (tools.get(m.tool_use_id)?.agent) { runs.set(m.task_id, { agent: m.tool_use_id, background: !!m.is_backgrounded }); patch(m.tool_use_id, {}, { task: m.task_id }); return; }
      const line = { id: `task:${m.task_id}`, kind: 'task', task: m.task_id, text: m.description, status: 'running', output: '' };
      // a command you are waiting for already has its own row
      runs.set(m.task_id, { line, shown: m.is_backgrounded !== false });
      if (m.is_backgrounded !== false) item(line);
      return;
    }
    const run = runs.get(m.task_id);
    if (!run) return;
    if (m.subtype === 'task_progress' && run.agent) patch(run.agent, {}, { activity: m.description, ...used(m.usage) });
    if (m.subtype === 'task_updated' && m.patch?.is_backgrounded) {
      run.background = true;
      if (run.line && !run.shown) { run.shown = true; item(run.line); }
    }
    if (m.subtype === 'task_notification') {
      run.done = true;
      const status = m.status === 'failed' ? 'error' : 'ok';
      if (run.agent) patch(run.agent, { status, ...(run.background && m.summary ? { output: clip(m.summary) } : {}) }, { activity: '', ...used(m.usage) });
      else if (run.shown) { run.line = { ...run.line, status, output: clip(m.summary || m.status) }; item(run.line); }
    }
  }
  let compacted = false; // live, a boundary is followed by the summary message: one note for both
  return (m) => {
    const parent = m.parent_tool_use_id || ''; // set for what a subagent did
    const own = (it) => item(parent ? { ...it, parent } : it);
    if (m.type === 'system') {
      if (m.subtype?.startsWith('task_')) task(m);
      if (m.subtype === 'compact_boundary') { compacted = true; item({ id: `c:${m.uuid}`, kind: 'note', text: 'Conversation compacted' }); }
      if (m.subtype === 'local_command_output') item({ id: `o:${m.uuid}`, kind: 'note', text: clip(m.content) });
      return;
    }
    if (m.type === 'stream_event') {
      if (parent) return; // its text arrives whole
      const e = m.event;
      if (e.type === 'message_start') { current = e.message.id; blocks.clear(); }
      if (e.type === 'content_block_start' && e.content_block.type === 'text') {
        const id = `t:${current}:${e.index}`;
        blocks.set(e.index, id);
        streamed.set(current, [...(streamed.get(current) || []), id]);
        item({ id, kind: 'assistant', text: '' });
      }
      if (e.type === 'content_block_delta' && e.delta.type === 'text_delta' && blocks.has(e.index)) emit({ type: 'delta', id: blocks.get(e.index), text: e.delta.text });
      return;
    }
    const content = m.message?.content;
    if (m.type === 'assistant') {
      (content || []).forEach((c, i) => {
        if (c.type === 'thinking' && c.thinking?.trim()) own({ id: `th:${m.uuid}:${i}`, kind: 'thinking', text: clip(c.thinking) });
        if (c.type === 'text' && c.text.trim()) own({ id: streamed.get(m.message.id)?.shift() || `t:${m.uuid}:${i}`, kind: 'assistant', text: c.text });
        if (c.type === 'tool_use') {
          const tool = { id: c.id, kind: 'tool', name: c.name, summary: summarize(c.input), files: [c.input?.file_path || c.input?.notebook_path].filter(Boolean), status: 'running', output: '' };
          const diff = diffOf(c.name, c.input);
          if (diff) tool.diff = diff;
          Object.assign(tool, extras(c.name, c.input), parent ? { parent } : {});
          tools.set(c.id, tool);
          item(tool);
        }
      });
    }
    if (m.type === 'user') {
      const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content || [];
      parts.forEach((c, i) => {
        if (c.type === 'tool_result' && tools.has(c.tool_use_id)) {
          const run = [...runs.values()].find((r) => r.agent === c.tool_use_id);
          if (run?.background && !run.done) return; // only launched: its notification says how it ended
          const tool = { ...tools.get(c.tool_use_id), status: c.is_error ? 'error' : 'ok', output: clip(textOf(c.content)) };
          tools.set(tool.id, tool);
          item(tool);
        }
        if (c.type !== 'text' || parent || m.isSidechain) return; // a subagent's instructions are not a message from you
        if (c.text.startsWith(COMPACTED)) {
          if (!compacted) item({ id: `u:${m.uuid}:${i}`, kind: 'note', text: 'Conversation compacted' });
          compacted = false;
          return;
        }
        if (SDK_TAG.test(c.text)) { const said = command(c.text); if (said) item({ id: `u:${m.uuid}:${i}`, ...said }); return; }
        if (m.isMeta || m.isSynthetic) return;
        item(c.text.startsWith('[Request interrupted') ? { id: `u:${m.uuid}:${i}`, kind: 'note', text: 'Stopped' } : { id: `u:${m.uuid}:${i}`, kind: 'user', text: c.text });
      });
    }
  };
}

// the plan's limits as Homebot shows them: percent used, and when each starts again
export function claudeLimits(answer) {
  const limits = answer?.rate_limits_available && answer.rate_limits;
  if (!limits) return [];
  const window = (label, w) => (w && w.utilization != null ? [{ label, used: Math.round(w.utilization), resets: Date.parse(w.resets_at) || null }] : []);
  return [...window('5 hours', limits.five_hour), ...window('Week', limits.seven_day),
    ...(limits.model_scoped || []).flatMap((m) => window(`Week · ${m.display_name}`, m))];
}

// Auto memory on, unless the user's own settings already say yes or no. Read at each chat start, not cached.
export function memorySettings(home) {
  try { if (JSON.parse(fs.readFileSync(path.join(home, '.claude/settings.json'), 'utf8')).autoMemoryEnabled !== undefined) return {}; } catch {}
  return { autoMemoryEnabled: true };
}

// commands that say they do not work through the SDK, were removed or renamed, are for server-launched sessions only, or change what only the terminal shows
const HIDDEN_COMMANDS = new Set(['focus', 'fast', 'agents', 'extra-usage', '__remote-workflow', 'workflow-launch-exec', 'color', 'heapdump']);

// shared defaults as the Agent SDK takes MCP servers
const claudeServers = (mcp) => Object.fromEntries(Object.entries(mcp).map(([name, s]) => [name, s.url ? { type: 'http', url: s.url, headers: s.headers } : { type: 'stdio', ...s }]));

// what a chat started in `cwd` takes from files: the Bash deny rules, the MCP servers to pick from, memory and commands
export const claudeSetup = (home, cwd, setup) => {
  const untrusted = claudeUntrusted(cwd, home)[0] || '';
  return { untrusted, denies: bashDenies(home, cwd, setup), mcp: setup && Array.isArray(setup.mcp) ? claudeMcp(home, untrusted ? home : cwd) : {}, memory: memorySettings(home), commands: projectCommands(home, cwd) };
};

// `machine(cwd, setup, owner, noChat)`: where Claude runs when that is not this server (space-agents.js): the SDK options that
// start it there, how it starts Homebot's tools, what its files there say, and `done` for when it is closed
export function claudeProvider(sdk, { home = os.homedir(), machine = null } = {}) {
  const load = async () => sdk || (sdk = await import('@anthropic-ai/claude-agent-sdk'));
  const here = (cwd, setup) => ({
    options: {}, done() {},
    tools: (terminal, kind) => ({ type: 'stdio', command: process.execPath, args: [terminal.script], env: terminalEnv({ ...terminal, kind }) }),
    denies: (command) => denied(bashDenies(home, cwd, setup), command),
    mcp: () => claudeMcp(home, cwd), memory: memorySettings(home), commands: () => projectCommands(home, cwd),
  });
  const on = async (cwd, setup, owner, noChat) => (machine ? machine(cwd, setup, owner, noChat) : here(cwd, setup));
  const base = (cwd, at) => ({ cwd, settingSources: ['user', 'project', 'local'], settings: at.memory, systemPrompt: { type: 'preset', preset: 'claude_code' }, ...at.options });
  // the history id of the message before `itemId`'s, '' when there is none
  const uuidOf = (itemId) => String(itemId).split(':')[1] || '';
  return {
    fingerprint: (cwd) => fingerprint(home, 'claude', cwd),
    async list() {
      const { listSessions } = await load();
      return (await listSessions({ limit: 60 })).filter((s) => s.cwd)
        .map((s) => ({ id: s.sessionId, title: s.customTitle || s.summary || s.firstPrompt || 'Conversation', cwd: s.cwd, created: s.createdAt || s.lastModified, updated: s.lastModified }));
    },
    // every conversation, not only the newest, for copying into the database
    async all() {
      const { listSessions } = await load();
      return (await listSessions()).filter((s) => s.cwd)
        .map((s) => ({ id: s.sessionId, title: s.customTitle || s.summary || s.firstPrompt || 'Conversation', cwd: s.cwd, created: s.createdAt || s.lastModified, updated: s.lastModified }));
    },
    // size and time of the transcript and its subagents' files; null once deleted. Raise the 1 when claudeReader changes
    async version(id) {
      const root = path.join(home, '.claude/projects');
      for (const dir of await fs.promises.readdir(root)) {
        let main;
        try { main = await fs.promises.stat(path.join(root, dir, `${id}.jsonl`)); }
        catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue; throw e; }
        let { size, mtimeMs: at } = main;
        const inside = path.join(root, dir, id);
        for (const file of await fs.promises.readdir(inside, { recursive: true }).catch(() => [])) {
          if (!file.endsWith('.jsonl')) continue;
          const s = await fs.promises.stat(path.join(inside, file));
          size += s.size; at = Math.max(at, s.mtimeMs);
        }
        return `1:${size}:${Math.round(at)}`;
      }
      return null;
    },
    async history(id) {
      const { getSessionMessages, listSubagents, getSubagentMessages } = await load();
      const items = new Map();
      const read = claudeReader((e) => { if (e.type === 'item') items.set(e.item.id, e.item); });
      for (const m of await getSessionMessages(id)) read(m);
      for (const agent of await Promise.resolve(listSubagents?.(id)).catch(() => []) || []) {
        // a forked skill's helper has no parent call, so mark its prompts as not yours (they would show as your messages)
        for (const m of await getSubagentMessages(id, agent).catch(() => [])) read(m.type === 'user' && !m.parent_tool_use_id ? { ...m, isSidechain: true } : m);
      }
      return [...items.values()];
    },
    // like the catalog: a process that is never sent a message, so asking costs nothing
    async usage(owner) {
      const { query } = await load();
      const at = await on(home, null, owner, true);
      let end;
      async function* silent() { await new Promise((r) => { end = r; }); }
      const q = query({ prompt: silent(), options: { cwd: home, settingSources: [], ...at.options } });
      const timer = setTimeout(() => q.close?.(), 30_000);
      // the SDK marks this call experimental: if an update renames it, the bar says it can't read usage
      try { return claudeLimits(await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })); }
      finally { clearTimeout(timer); end?.(); q.close?.(); at.done(); }
    },
    // asks a process that is never sent a message what it offers in this folder
    async catalog(cwd, owner) {
      const { query } = await load();
      const at = await on(cwd, null, owner);
      let end;
      async function* silent() { await new Promise((r) => { end = r; }); }
      // your settings only: nothing of the folder runs before a message is sent to it
      const q = query({ prompt: silent(), options: { ...base(cwd, at), settingSources: ['user'] } });
      const timer = setTimeout(() => q.close?.(), 60_000);
      try {
        const [models, commands] = await Promise.all([q.supportedModels(), q.supportedCommands()]);
        const listed = commands.filter((c) => !HIDDEN_COMMANDS.has(c.name)).map((c) => ({ insert: `/${c.name} `, name: `/${c.name}`, description: c.description || '',
          ...(c.argumentHint ? { hint: c.argumentHint } : {}), ...(c.aliases?.length ? { aliases: c.aliases } : {}) }));
        return {
          // "Default" is a real model: name it, so the box says which one is answering
          models: models.map((m) => { const real = m.value === 'default' && models.find((x) => x.value !== 'default' && x.resolvedModel && x.resolvedModel === m.resolvedModel)?.displayName;
            return { value: m.value === 'default' ? '' : m.value, label: real ? `${real} (default)` : m.displayName, short: real || m.displayName, efforts: m.supportedEffortLevels || [] }; }),
          commands: [...listed, ...at.commands().filter((p) => !listed.some((c) => c.name === p.name))],
        };
      } finally { clearTimeout(timer); end?.(); q.close?.(); at.done(); }
    },
    async fork(id, before, cwd) {
      const { forkSession, getSessionMessages } = await load();
      let upTo;
      if (before) {
        const messages = await getSessionMessages(id);
        const at = messages.findIndex((m) => m.uuid === uuidOf(before));
        if (at < 0) throw Object.assign(new Error('That message is no longer in the conversation.'), { status: 404 });
        if (at === 0) return '';
        upTo = messages[at - 1].uuid;
      }
      return (await forkSession(id, { dir: cwd, ...(upTo ? { upToMessageId: upTo } : {}) })).sessionId;
    },
    async open({ id, cwd, mode, model, effort, kind, setup, uploads, terminal, owner, emit, ask }) {
      const { query } = await load();
      const at = await on(cwd, setup, owner);
      if (at.account) emit({ type: 'account', label: at.account, ...at.paid });
      const queue = []; let wake = null, closed = false;
      async function* input() {
        for (;;) {
          while (queue.length) yield queue.shift();
          if (closed) return;
          await new Promise((r) => { wake = r; });
        }
      }
      async function canUseTool(name, args, { suggestions, signal }) {
        // the service asks about it itself, as the chat's mode says. Not in allowedTools, so your rules and Auto's check see it first
        if (name === 'mcp__homebot__terminal_run') return { behavior: 'allow', updatedInput: args };
        if (name === 'AskUserQuestion') {
          const reply = await ask({ kind: 'question', title: 'Claude has a question', questions: args.questions.map((q) => ({ key: q.question, header: q.header, question: q.question, options: q.options || [], multiSelect: !!q.multiSelect })) }, signal);
          if (reply.decision === 'deny') return { behavior: 'deny', message: reply.message || 'The user did not answer.' };
          return { behavior: 'allow', updatedInput: { ...args, answers: Object.fromEntries(Object.entries(reply.answers || {}).map(([k, v]) => [k, v.join(', ')])) } };
        }
        const plan = name === 'ExitPlanMode';
        const reply = await ask({ kind: 'permission', title: plan ? 'Go ahead with this plan?' : `Allow ${name}?`, detail: plan ? String(args.plan || '') : whole(args), canAlways: !!suggestions?.length, ...(plan ? { stay: true } : {}) }, signal);
        if (reply.decision === 'deny') return { behavior: 'deny', message: reply.message ? `The user said no: ${reply.message}` : 'The user said no.' };
        return { behavior: 'allow', updatedInput: args, ...(reply.decision === 'always' && suggestions ? { updatedPermissions: suggestions } : {}) };
      }
      const own = stepOptions(setup, at.mcp);
      const options = { ...base(cwd, at), ...own };
      if (at.untrusted) { // nothing of the folder is read as settings; the deny rules above still hold
        options.settingSources = options.settingSources.filter((s) => s === 'user');
        emit({ type: 'item', item: { id: 'trust', kind: 'note', text: `${at.untrusted} has its own Claude settings, hooks, MCP servers or skills, so they and its CLAUDE.md are left out. Check them, then trust the folder in Settings → OpenCode settings.` } });
      }
      const shared = at.given || { rules: '', mcp: {} }; // the organisation's and the team's, in a workspace
      const q = query({ prompt: input(), options: { ...options, ...(id ? { resume: id } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}),
        ...(Object.keys(shared.mcp).length ? { mcpServers: { ...own.mcpServers, ...claudeServers(shared.mcp) } } : {}),
        ...(shared.rules ? { systemPrompt: { ...options.systemPrompt, append: [options.systemPrompt.append, shared.rules].filter(Boolean).join('\n\n') } } : {}),
        ...(terminal ? { mcpServers: { ...own.mcpServers, ...claudeServers(shared.mcp), homebot: at.tools(terminal, kind) }, allowedTools: [...(own.allowedTools || []), ...allowed(['terminal_read', 'app_guide', 'app_list', 'app_get', 'app_test', 'app_create', 'app_update', 'app_delete', 'app_run', 'app_logs', 'secret_list', 'ticket_list', 'ticket_create', 'ticket_update', 'ticket_report', 'ticket_ask', ...UI_NAMES])] } : {}),
        permissionMode: PERMISSION[mode], includePartialMessages: true, forwardSubagentText: true, canUseTool, enableFileCheckpointing: true,
        extraArgs: { 'thinking-display': 'summarized' }, ...(uploads ? { additionalDirectories: [uploads] } : {}), ...(kind === 'workflow' ? WORKFLOW_CHAT : kind === 'ticket' ? TICKET_CHAT : {}) } });
      const read = claudeReader(emit);
      // what each turn used, for spend.js: the SDK's totals at its result, and what the replies said in case none comes
      let session = id || '', first = true;
      const seen = new Map(); // by reply id: a reply is told more than once
      function used(result, uuid = [...seen.keys()].pop()) {
        const by = {};
        for (const { model, counts } of seen.values()) by[model] = by[model] ? Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v + by[model][k]])) : counts;
        const cumulative = claudeCounts(result?.modelUsage), main = [...seen.values()].findLast((x) => x.main)?.model;
        seen.clear();
        if (!Object.keys(cumulative).length && !Object.keys(by).length) return;
        emit({ type: 'usage', session, claude: { id: uuid, cumulative, turn: main ? { [main]: claudeUsage(result?.usage) } : by, seen: by, first, resumed: !!id } });
        if (Object.values(cumulative).some((c) => Object.values(c).some(Boolean))) first = false;
      }
      // was this turn refused because the plan's limit is used up?
      let refused = null, limited = false;
      (async () => {
        try {
          for await (const m of q) {
            if (m.type === 'rate_limit_event') { refused = m.rate_limit_info.status === 'rejected' ? m.rate_limit_info : null; continue; }
            if (m.type === 'assistant' && m.error === 'rate_limit' && !m.parent_tool_use_id) limited = true;
            if (m.type === 'assistant' && m.message?.usage) seen.set(m.message.id, { model: modelName(m.message.model), counts: claudeUsage(m.message.usage), main: !m.parent_tool_use_id });
            if (m.type === 'system' && m.subtype === 'init') { session = m.session_id; emit({ type: 'id', id: m.session_id }); }
            else if (m.type === 'result') {
              used(m, m.uuid); // before `idle`: the turn's row is written as it ends
              if (m.is_error && m.subtype !== 'error_during_execution') emit({ type: 'item', item: { id: `r:${m.uuid}`, kind: 'note', text: clip(m.result || m.subtype, 500) } });
              if (m.is_error && (refused || limited || /hit your .{0,30}limit|usage limit reached/i.test(m.result || ''))) {
                const at = refused?.resetsAt;
                emit({ type: 'limit', resets: at ? (at < 1e12 ? at * 1000 : at) : null });
              }
              refused = null; limited = false;
              emit({ type: 'state', state: 'idle' });
            } else {
              // it can start replying by itself, when a background task finishes
              if (m.type === 'stream_event' && m.event.type === 'message_start' && !m.parent_tool_use_id) emit({ type: 'state', state: 'working' });
              read(m);
            }
          }
          used();
          if (!closed) emit({ type: 'closed' });
        } catch (e) { used(); if (!closed) emit({ type: 'closed', error: e.message }); }
      })();
      let after = Promise.resolve(); // messages with pictures still being read go out in the order they were sent
      return {
        denies: at.denies,
        send(text, files) {
          const uuid = crypto.randomUUID();
          const image = (f, data) => ({ type: 'image', source: { type: 'base64', media_type: IMAGES[path.extname(f).toLowerCase()], data } });
          emit({ type: 'item', item: { id: `u:${uuid}:0`, kind: 'user', text } }); // the SDK does not echo it; same id as in history
          emit({ type: 'state', state: 'working' });
          const push = (images) => {
            queue.push({ type: 'user', uuid, message: { role: 'user', content: images.length ? [{ type: 'text', text }, ...images] : text }, parent_tool_use_id: null, session_id: id || '' });
            wake?.();
          };
          // in a workspace the pictures are there, and reading them takes a moment
          if (!at.picture) push(imageFiles(files).map((f) => image(f, fs.readFileSync(f).toString('base64'))));
          else after = after.then(() => Promise.all(imageFiles(files).map((f) => at.picture(f).then((d) => d && image(f, d), () => null)))).then((found) => push(found.filter(Boolean)));
        },
        async control(action, args) {
          if (action === 'context') {
            const c = await q.getContextUsage();
            return { used: c.totalTokens, max: c.maxTokens, percent: Math.round(c.percentage), parts: c.categories.filter((x) => x.kind === 'used').map((x) => ({ id: x.id || x.name, name: x.name, tokens: x.tokens })) };
          }
          if (action === 'mcp') return (await q.mcpServerStatus()).map((s) => ({ name: s.name, status: s.status, tools: s.tools?.length || 0, error: s.error || '', canControl: true }));
          if (action === 'mcpReconnect') return q.reconnectMcpServer(String(args.name));
          if (action === 'mcpToggle') return q.toggleMcpServer(String(args.name), !!args.enabled);
          if (action === 'compact') return this.send('/compact');
          if (action === 'reload') { await q.reloadPlugins?.(); await q.reloadSkills(); return null; }
          if (action === 'rewind') return q.rewindFiles(uuidOf(args.item), { dryRun: !!args.dryRun });
          if (action === 'stopTask') return q.stopTask(String(args.task));
          throw Object.assign(new Error('That is not supported by Claude.'), { status: 400 });
        },
        setMode: (mode) => (kind === 'ticket' ? Promise.resolve() : q.setPermissionMode(PERMISSION[mode])), // the running turn follows it too; the ticket chat stays read-only
        stop: () => q.interrupt().catch(() => {}),
        close() { used(); closed = true; wake?.(); q.close?.(); at.done(); },
      };
    },
  };
}
