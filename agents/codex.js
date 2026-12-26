// Codex through `codex app-server` (JSON-RPC over stdio), with the host's own `codex login`.
import { spawn } from 'node:child_process';
import os from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import { fingerprint } from './config.js';
import { clip, imageFiles, terminalEnv } from './claude.js';
import { tokens } from './spend.js';
import { appUi, UI_NAMES } from './ui-tools.js';

const POLICY = { ask: { approvalPolicy: 'untrusted', sandbox: 'workspace-write' }, edits: { approvalPolicy: 'on-request', sandbox: 'workspace-write' }, read: { approvalPolicy: 'on-request', sandbox: 'read-only' } };
const LINE = 64_000_000; // of one message: a long chat's history is one
const STATUS = { inProgress: 'running', completed: 'ok', failed: 'error', declined: 'error' };

export function codexItem(i) {
  if (i.type === 'userMessage') return { id: i.id, kind: 'user', text: i.content.map((c) => c.text || '').join('\n') };
  if (i.type === 'agentMessage' || i.type === 'plan') return { id: i.id, kind: 'assistant', text: i.text };
  if (i.type === 'reasoning') { const text = (i.summary || []).join('\n\n'); return text.trim() ? { id: i.id, kind: 'thinking', text: clip(text) } : null; }
  if (i.type === 'contextCompaction') return { id: i.id, kind: 'note', text: 'Conversation compacted' };
  const tool = (name, summary, files = [], output = '', failed = false, diff = '') => ({ id: i.id, kind: 'tool', name, summary: clip(summary, 300), files, status: failed ? 'error' : STATUS[i.status] || 'ok', output: clip(output), ...(diff ? { diff: clip(diff, 8000) } : {}) });
  if (i.type === 'commandExecution') return tool('Run', i.command, [], i.aggregatedOutput || '', !!i.exitCode);
  if (i.type === 'fileChange') return tool('Edit files', i.changes.map((c) => c.path).join(', '), i.changes.map((c) => c.path), '', false, i.changes.map((c) => c.diff).join('\n'));
  if (i.type === 'mcpToolCall') {
    // the result is MCP content blocks; a call the service refused (isError) is a failed step, so the page draws no element for it
    const text = i.error?.message || (i.result?.content || []).map((c) => c?.text || '').join('\n');
    return { ...tool(`${i.server}: ${i.tool}`, JSON.stringify(i.arguments ?? {}), [], text, !!i.error || i.result?.isError === true), ...(i.server === 'homebot' && UI_NAMES.has(i.tool) ? { ui: { tool: i.tool, data: i.arguments ?? {} } } : i.server === 'homebot' ? appUi(i.tool, i.arguments) : {}) };
  }
  if (i.type === 'webSearch') return tool('Web search', i.query || '');
  return null;
}

// what an approval card says of one file: what is done to it, where it moves to, and the whole difference
const wholeChange = (c) => {
  const to = c.kind?.move_path ?? c.kind?.movePath;
  return `${c.kind?.type || 'change'} ${c.path}${to ? ` → moved to ${to}` : ''}${c.diff ? `\n${c.diff}` : ''}`;
};

// each line a process writes; one longer than any message may be ends the process, which may be a workspace's
export function lines(child, each, most = LINE) {
  const text = new StringDecoder();
  let held = [], size = 0;
  const read = (data) => {
    const [first, ...rest] = text.write(data).split('\n');
    held.push(first);
    size += first.length;
    for (const next of rest) {
      const line = held.join('');
      held = [next];
      size = next.length;
      each(line);
    }
    if (size > most) { child.stdout.off('data', read); held = []; child.stdout.resume(); child.kill('SIGKILL'); }
  };
  child.stdout.on('data', read);
}

// one app-server process serves every Codex chat; it is started on first use and again if it dies
// `launch()`: starts it, here or in a workspace. `ended` is told when it stops
export function rpc(launch = () => spawn('codex', ['app-server'], { stdio: ['pipe', 'pipe', 'inherit'] })) {
  let child = null, ready = null, id = 0, closed = false;
  const waiting = new Map(), threads = new Map(); // threadId -> { event, request }
  const parents = new Map(); // a subagent's thread -> the one that started it
  const write = (o) => child?.stdin.write(`${JSON.stringify(o)}\n`);
  const raw = (method, params) => new Promise((ok, no) => { waiting.set(++id, { ok, no }); write({ id, method, params }); });
  async function start() {
    const made = await launch();
    if (closed) { made.kill('SIGTERM'); throw new Error('Codex was stopped.'); }
    child = made;
    const gone = (why) => {
      ready = null; child = null;
      for (const w of waiting.values()) w.no(new Error(why));
      waiting.clear();
      for (const t of threads.values()) t.closed(why);
      threads.clear();
    };
    child.on('error', (e) => gone(e.message));
    child.on('exit', () => gone('Codex stopped.'));
    const take = async (line) => {
      let m; try { m = JSON.parse(line); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.method && m.id !== undefined) {
        const handler = threads.get(m.params?.threadId);
        try {
          const result = await handler?.request(m.method, m.params);
          write(result ? { id: m.id, result } : { id: m.id, error: { code: -32601, message: 'Not supported by Homebot.' } });
        } catch (e) { write({ id: m.id, error: { code: -32000, message: e.message } }); }
      } else if (m.method) {
        const t = m.params?.thread;
        if (m.method === 'thread/started' && t?.parentThreadId) parents.set(t.id, t.parentThreadId);
        let at = m.params?.threadId;
        // of a subagent only what it used is taken, by the chat it works for
        if (m.method === 'thread/tokenUsage/updated') while (!threads.has(at) && parents.has(at)) at = parents.get(at);
        threads.get(at)?.event(m.method, m.params);
      }
      else {
        const w = waiting.get(m.id); waiting.delete(m.id);
        if (m.error) w?.no(new Error(m.error.message)); else w?.ok(m.result);
      }
    };
    lines(child, (line) => take(line).catch((e) => console.error(`codex: ${e.message}`)));
    await raw('initialize', { clientInfo: { name: 'homebot', title: 'Homebot', version: '1' }, capabilities: null });
    write({ method: 'initialized' });
  }
  return {
    start() { return (ready ||= start().catch((e) => { ready = null; throw e; })); },
    async call(method, params) { await this.start(); return raw(method, params); },
    threads,
    close() { closed = true; child?.kill('SIGTERM'); },
  };
}

export function codexLimits(answer) {
  const named = (mins) => (mins === 10080 ? 'Week' : mins >= 1440 ? `${Math.round(mins / 1440)} day` : `${Math.round(mins / 60)} hours`);
  return [answer?.rateLimits?.primary, answer?.rateLimits?.secondary].filter(Boolean)
    .map((w) => ({ label: named(w.windowDurationMins), used: Math.round(w.usedPercent), resets: w.resetsAt ? w.resetsAt * 1000 : null }));
}

// Homebot's tool server for Codex; a tool waiting for the person may take long, and Codex would cut it at 60 s
export const homebotServer = (terminal) => ({ command: process.execPath, args: [terminal.script], env: terminalEnv(terminal), default_tools_approval_mode: 'approve', tool_timeout_sec: 86400 });

export function codexProvider(server = rpc()) {
  return {
    fingerprint: (cwd) => fingerprint(os.homedir(), 'codex', cwd),
    async list() {
      const { data } = await server.call('thread/list', { limit: 60 });
      return data.map((t) => ({ id: t.id, title: t.name || t.preview || 'Conversation', cwd: t.cwd, created: t.createdAt * 1000, updated: t.updatedAt * 1000 }));
    },
    async all() {
      const found = [];
      let cursor;
      do {
        const page = await server.call('thread/list', { limit: 100, ...(cursor ? { cursor } : {}) });
        found.push(...page.data.map((t) => ({ id: t.id, title: t.name || t.preview || 'Conversation', cwd: t.cwd, created: t.createdAt * 1000, updated: t.updatedAt * 1000 })));
        cursor = page.nextCursor;
      } while (cursor);
      return found;
    },
    // a failure here only means "unknown": Codex chats are never taken for deleted
    async version(id) { return `1:${(await server.call('thread/read', { threadId: id, includeTurns: false })).thread.updatedAt}`; },
    async history(id) {
      const { thread } = await server.call('thread/read', { threadId: id, includeTurns: true });
      return thread.turns.flatMap((t) => t.items.map(codexItem)).filter(Boolean);
    },
    async usage() {
      try { return codexLimits(await server.call('account/rateLimits/read')); }
      catch (e) { throw /401|token_revoked/.test(e.message) ? new Error('Sign in to Codex again: codex login --device-auth') : e; }
    },
    async catalog(cwd) {
      const [{ data: models }, skills] = await Promise.all([server.call('model/list', {}), server.call('skills/list', { cwds: [cwd] }).catch(() => ({ data: [] }))]);
      return {
        models: [{ value: '', label: `${models.find((m) => m.isDefault)?.displayName || 'Default'}${models.some((m) => m.isDefault) ? ' (default)' : ''}`, short: models.find((m) => m.isDefault)?.displayName || 'Default', efforts: (models.find((m) => m.isDefault)?.supportedReasoningEfforts || []).map((e) => e.reasoningEffort) },
          ...models.filter((m) => !m.hidden).map((m) => ({ value: m.model, label: m.displayName, efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort) }))],
        commands: [{ insert: '/compact', name: '/compact', description: 'Summarise the conversation to free context' },
          ...(skills.data || []).flatMap((d) => d.skills).filter((s) => s.enabled).map((s) => ({ insert: `$${s.name} `, name: `$${s.name}`, description: s.shortDescription || s.description }))],
      };
    },
    async reload(cwd) {
      await Promise.all([server.call('config/mcpServer/reload', undefined), server.call('skills/list', { cwds: [cwd], forceReload: true })].map((p) => p.catch(() => {})));
    },
    async fork(id, before) {
      let lastTurnId;
      if (before) {
        const { thread } = await server.call('thread/read', { threadId: id, includeTurns: true });
        const at = thread.turns.findIndex((t) => t.items.some((i) => i.id === before));
        if (at < 0) throw Object.assign(new Error('That message is no longer in the conversation.'), { status: 404 });
        if (at === 0) return '';
        lastTurnId = thread.turns[at - 1].id;
      }
      return (await server.call('thread/fork', { threadId: id, excludeTurns: true, ...(lastTurnId ? { lastTurnId } : {}) })).thread.id;
    },
    // setup: a board step's extra settings; Codex takes only its extra instructions (tasks.js checkSetup keeps no more for it)
    async open({ id, cwd, mode, model, effort, setup, terminal, emit, ask }) {
      // where Codex's own sandbox cannot work (a plain hardened container), it is off and the workspace is the wall;
      // then only what was read-only can be trusted to run without asking
      const policy = server.sandbox === false ? { approvalPolicy: mode === 'read' ? 'untrusted' : POLICY[mode]?.approvalPolicy, sandbox: 'danger-full-access' } : POLICY[mode];
      const tools = terminal && (server.tools ? await server.tools(terminal) : homebotServer(terminal));
      const params = { ...policy, ...(model ? { model } : {}), ...(server.rules || setup?.system ? { developerInstructions: [server.rules, setup?.system].filter(Boolean).join('\n\n') } : {}),
        ...(tools ? { config: { mcp_servers: { homebot: tools } } } : {}) };
      const opened = await (id ? server.call('thread/resume', { threadId: id, ...params, excludeTurns: true }) : server.call('thread/start', { cwd, ...params }))
        .catch((e) => { throw /active writer/.test(e.message) ? new Error('This conversation is open somewhere else, such as a terminal. Close it there first.') : e; });
      const threadId = opened.thread.id;
      const changes = new Map(), asking = new AbortController(); // by item: each file change, whole
      let turnId = '', trouble = '', usage = null, stopping = false;
      const interrupt = () => server.call('turn/interrupt', { threadId, turnId }).catch(() => {});
      // one row for each turn: what its requests, and its subagents', used
      let answering = opened.model || model || '', inTurn = false, turn = null;
      const totals = new Map(); // by thread: a total is said again, also on resume
      const count = ({ threadId: at = threadId, tokenUsage: u }) => {
        const all = u?.total?.totalTokens, l = u?.last;
        if (!l || totals.get(at) === all) return;
        totals.set(at, all);
        if (!inTurn && at === threadId) return;
        const cached = l.cachedInputTokens || 0, written = l.cacheWriteInputTokens || 0;
        const add = tokens({ input: l.inputTokens - cached - written, cacheRead: cached, cacheWrite: written, output: l.outputTokens, reasoning: l.reasoningOutputTokens });
        turn = { sum: Object.fromEntries(Object.entries(add).map(([k, v]) => [k, v + (turn?.sum[k] || 0)])), at: `${at}:${all}` };
        if (!inTurn) flush(); // a subagent that went on after the turn
      };
      function flush() {
        if (!turn) return;
        emit({ type: 'usage', rows: [{ model: answering, ...turn.sum, source: `codex:${threadId}:${turn.at}` }] });
        turn = null;
      }
      const ended = () => { inTurn = false; flush(); };
      const item = (raw) => { if (raw.type === 'fileChange') changes.set(raw.id, raw.changes); const it = codexItem(raw); if (it) emit({ type: 'item', item: it }); };
      server.threads.set(threadId, {
        closed: (why) => { ended(); emit({ type: 'closed', error: why }); },
        event(method, p) {
          if (method === 'turn/started') { turnId = p.turn.id; trouble = ''; inTurn = true; if (stopping) interrupt(); } // stopped before it had begun
          if (method === 'error' && !p.willRetry) trouble = p.error?.message || '';
          if (method === 'item/started' || method === 'item/completed') item(p.item);
          if (method === 'item/agentMessage/delta') emit({ type: 'delta', id: p.itemId, text: p.delta });
          if (method === 'model/rerouted' && p.toModel) answering = p.toModel;
          if (method === 'thread/tokenUsage/updated') { if (!p.threadId || p.threadId === threadId) usage = p.tokenUsage; count(p); }
          if (method === 'turn/completed') {
            ended();
            if (p.turn.status === 'interrupted') emit({ type: 'item', item: { id: `n:${p.turn.id}`, kind: 'note', text: 'Stopped' } });
            if (p.turn.status === 'failed' && /^(usageLimitExceeded|rateLimitExceeded)$/.test(p.turn.error?.codexErrorInfo)) emit({ type: 'limit', resets: null });
            if (p.turn.status === 'failed') emit({ type: 'item', item: { id: `n:${p.turn.id}`, kind: 'note', text: p.turn.error?.message || trouble || 'Codex could not finish.' } });
            emit({ type: 'state', state: 'idle' });
          }
        },
        async request(method, p) {
          const approve = async (title, detail) => {
            const { decision } = await ask({ kind: 'permission', title, detail, canAlways: true }, asking.signal);
            return { decision: { allow: 'accept', always: 'acceptForSession', deny: 'decline' }[decision] };
          };
          // what is approved is shown whole: a long one is answered in the chat, not from the list
          if (method === 'item/commandExecution/requestApproval') return approve('Run this command?', `${p.command || p.reason || ''}`);
          if (method === 'item/fileChange/requestApproval') return approve('Change these files?', [...(changes.get(p.itemId) || []).map(wholeChange), p.reason, p.grantRoot && `Allow writing anywhere under ${p.grantRoot}`].filter(Boolean).join('\n'));
          if (method === 'item/tool/requestUserInput') {
            const reply = await ask({ kind: 'question', title: 'Codex has a question', questions: p.questions.map((q) => ({ key: q.id, header: q.header, question: q.question, options: q.options || [], multiSelect: false })) }, asking.signal);
            return { answers: Object.fromEntries(Object.entries(reply.answers || {}).map(([k, v]) => [k, { answers: v }])) };
          }
          if (method === 'mcpServer/elicitation/request') return { action: 'decline', content: null, _meta: null };
          return null;
        },
      });
      emit({ type: 'id', id: threadId });
      const compact = () => server.call('thread/compact/start', { threadId });
      return {
        send(text, files) {
          stopping = false; turnId = '';
          emit({ type: 'state', state: 'working' });
          const failed = (e) => { emit({ type: 'item', item: { id: `n:${Date.now()}`, kind: 'note', text: e.message } }); emit({ type: 'state', state: 'idle' }); };
          if (text.trim() === '/compact') return void compact().then(() => emit({ type: 'state', state: 'idle' }), failed);
          if (model) answering = model;
          server.call('turn/start', { threadId, summary: 'auto', ...(model ? { model } : {}), ...(effort ? { effort } : {}),
            input: [{ type: 'text', text, text_elements: [] }, ...imageFiles(files).map((p) => ({ type: 'localImage', path: p }))] }).catch(failed);
        },
        async control(action) {
          if (action === 'context') {
            if (!usage?.modelContextWindow) return null; // known after the first reply of this process
            const used = usage.last.totalTokens, max = usage.modelContextWindow;
            return { used, max, percent: Math.round((used / max) * 100), parts: [] };
          }
          if (action === 'mcp') return (await server.call('mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly' })).data
            .map((s) => ({ name: s.name, status: s.runtimeStatus || s.authStatus, tools: Object.keys(s.tools || {}).length, error: s.toolsError || '', canControl: false }));
          if (action === 'compact') { await compact(); return null; }
          if (action === 'reload') { await server.call('skills/list', { cwds: [cwd], forceReload: true }); return null; }
          throw Object.assign(new Error('That is not supported by Codex.'), { status: 400 });
        },
        stop: () => { stopping = true; return interrupt(); },
        close() { ended(); asking.abort(); server.threads.delete(threadId); server.call('thread/unsubscribe', { threadId }).catch(() => {}); },
      };
    },
    close: () => server.close?.(),
  };
}
