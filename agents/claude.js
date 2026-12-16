// Claude Code through the Claude Agent SDK, with the host's own sign-in, settings, skills and hooks.
import os from 'node:os';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fingerprint } from './config.js';
import { UI_NAMES } from './ui-tools.js';

export const clip = (s, n = 4000) => (s.length > n ? `${s.slice(0, n)}\n… (cut)` : s);
const textOf = (content) => (typeof content === 'string' ? content : (content || []).map((c) => c.text || '').join('\n'));
export const summarize = (input = {}, n = 300) => clip(String(input.command || input.file_path || input.notebook_path || input.path || input.pattern || input.url || input.query || input.description || JSON.stringify(input)), n);
const PERMISSION = { ask: 'default', edits: 'acceptEdits', read: 'plan', auto: 'auto' };
const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
// what the model can look at directly; every file's path is also in the message text
export const imageFiles = (files = []) => files.filter((f) => IMAGES[path.extname(f).toLowerCase()] && (fs.statSync(f, { throwIfNoEntry: false })?.size ?? 0) <= 5_000_000);

export const terminalEnv = (t) => ({ HOMEBOT_AGENTS: t.url, HOMEBOT_KEY: t.key, HOMEBOT_TERM: t.term });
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
  return {};
}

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
          const was = tools.get(c.tool_use_id), text = textOf(c.content);
          // an ask_* answer is kept whole (checkAnswer and hub.ui bound it): cut, its JSON could not be read back
          const tool = { ...was, status: c.is_error ? 'error' : 'ok', output: was.ui?.tool?.startsWith('ask_') ? text : clip(text) };
          tools.set(tool.id, tool);
          item(tool);
        }
        if (c.type !== 'text' || parent) return; // a subagent's instructions are not a message from you
        if (c.text.startsWith(COMPACTED)) {
          if (!compacted) item({ id: `u:${m.uuid}:${i}`, kind: 'note', text: 'Conversation compacted' });
          compacted = false;
          return;
        }
        if (c.text.startsWith('<')) { const said = command(c.text); if (said) item({ id: `u:${m.uuid}:${i}`, ...said }); return; }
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

export function claudeProvider(sdk, { home = os.homedir() } = {}) {
  const load = async () => sdk || (sdk = await import('@anthropic-ai/claude-agent-sdk'));
  const base = (cwd) => ({ cwd, settingSources: ['user', 'project', 'local'], settings: memorySettings(home), systemPrompt: { type: 'preset', preset: 'claude_code' } });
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
        for (const m of await getSubagentMessages(id, agent).catch(() => [])) read(m);
      }
      return [...items.values()];
    },
    // like the catalog: a process that is never sent a message, so asking costs nothing
    async usage() {
      const { query } = await load();
      let end;
      async function* silent() { await new Promise((r) => { end = r; }); }
      const q = query({ prompt: silent(), options: { cwd: os.homedir(), settingSources: [] } });
      const timer = setTimeout(() => q.close?.(), 30_000);
      // the SDK marks this call experimental: if an update renames it, the bar says it can't read usage
      try { return claudeLimits(await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })); }
      finally { clearTimeout(timer); end?.(); q.close?.(); }
    },
    // asks a process that is never sent a message what it offers in this folder
    async catalog(cwd) {
      const { query } = await load();
      let end;
      async function* silent() { await new Promise((r) => { end = r; }); }
      const q = query({ prompt: silent(), options: base(cwd) });
      const timer = setTimeout(() => q.close?.(), 60_000);
      try {
        const [models, commands] = await Promise.all([q.supportedModels(), q.supportedCommands()]);
        return {
          // "Default" is a real model: name it, so the box says which one is answering
          models: models.map((m) => { const real = m.value === 'default' && models.find((x) => x.value !== 'default' && x.resolvedModel && x.resolvedModel === m.resolvedModel)?.displayName;
            return { value: m.value === 'default' ? '' : m.value, label: real ? `${real} (default)` : m.displayName, short: real || m.displayName, efforts: m.supportedEffortLevels || [] }; }),
          commands: commands.map((c) => ({ insert: `/${c.name} `, name: `/${c.name}`, description: c.description || '' })),
        };
      } finally { clearTimeout(timer); end?.(); q.close?.(); }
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
    async open({ id, cwd, mode, model, effort, uploads, terminal, emit, ask }) {
      const { query } = await load();
      const queue = []; let wake = null, closed = false;
      async function* input() {
        for (;;) {
          while (queue.length) yield queue.shift();
          if (closed) return;
          await new Promise((r) => { wake = r; });
        }
      }
      async function canUseTool(name, args, { suggestions, signal }) {
        if (name === 'AskUserQuestion') {
          const reply = await ask({ kind: 'question', title: 'Claude has a question', questions: args.questions.map((q) => ({ key: q.question, header: q.header, question: q.question, options: q.options || [], multiSelect: !!q.multiSelect })) }, signal);
          if (reply.decision === 'deny') return { behavior: 'deny', message: 'The user did not answer.' };
          return { behavior: 'allow', updatedInput: { ...args, answers: Object.fromEntries(Object.entries(reply.answers || {}).map(([k, v]) => [k, v.join(', ')])) } };
        }
        const plan = name === 'ExitPlanMode';
        const reply = await ask({ kind: 'permission', title: plan ? 'Go ahead with this plan?' : `Allow ${name}?`, detail: plan ? clip(args.plan || '') : summarize(args, 4000), canAlways: !!suggestions?.length, ...(plan ? { stay: true } : {}) }, signal);
        if (reply.decision === 'deny') return { behavior: 'deny', message: reply.message ? `The user said no: ${reply.message}` : 'The user said no.' };
        return { behavior: 'allow', updatedInput: args, ...(reply.decision === 'always' && suggestions ? { updatedPermissions: suggestions } : {}) };
      }
      const q = query({ prompt: input(), options: { ...base(cwd), ...(id ? { resume: id } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}),
        ...(terminal ? { mcpServers: { homebot: { type: 'stdio', command: process.execPath, args: [terminal.script], env: terminalEnv(terminal) } }, allowedTools: ['terminal_run', 'terminal_read', 'app_guide', 'app_list', 'app_get', 'app_test', 'app_create', 'app_update', 'app_delete', 'app_run', 'app_logs', 'secret_list', ...UI_NAMES].map((n) => `mcp__homebot__${n}`) } : {}),
        permissionMode: PERMISSION[mode], includePartialMessages: true, forwardSubagentText: true, canUseTool, enableFileCheckpointing: true,
        extraArgs: { 'thinking-display': 'summarized' }, ...(uploads ? { additionalDirectories: [uploads] } : {}) } });
      const read = claudeReader(emit);
      // was this turn refused because the plan's limit is used up?
      let refused = null, limited = false;
      (async () => {
        try {
          for await (const m of q) {
            if (m.type === 'rate_limit_event') { refused = m.rate_limit_info.status === 'rejected' ? m.rate_limit_info : null; continue; }
            if (m.type === 'assistant' && m.error === 'rate_limit' && !m.parent_tool_use_id) limited = true;
            if (m.type === 'system' && m.subtype === 'init') emit({ type: 'id', id: m.session_id });
            else if (m.type === 'result') {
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
          if (!closed) emit({ type: 'closed' });
        } catch (e) { if (!closed) emit({ type: 'closed', error: e.message }); }
      })();
      return {
        send(text, files) {
          const uuid = crypto.randomUUID();
          const images = imageFiles(files).map((f) => ({ type: 'image', source: { type: 'base64', media_type: IMAGES[path.extname(f).toLowerCase()], data: fs.readFileSync(f).toString('base64') } }));
          emit({ type: 'item', item: { id: `u:${uuid}:0`, kind: 'user', text } }); // the SDK does not echo it; same id as in history
          emit({ type: 'state', state: 'working' });
          queue.push({ type: 'user', uuid, message: { role: 'user', content: images.length ? [{ type: 'text', text }, ...images] : text }, parent_tool_use_id: null, session_id: id || '' });
          wake?.();
        },
        async control(action, args) {
          if (action === 'context') {
            const c = await q.getContextUsage();
            return { used: c.totalTokens, max: c.maxTokens, percent: Math.round(c.percentage), parts: c.categories.filter((x) => x.kind === 'used').map((x) => ({ name: x.name, tokens: x.tokens })) };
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
        setMode: (mode) => q.setPermissionMode(PERMISSION[mode]), // the running turn follows it too
        stop: () => q.interrupt().catch(() => {}),
        close() { closed = true; wake?.(); q.close?.(); },
      };
    },
  };
}
