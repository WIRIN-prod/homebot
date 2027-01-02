// Codex's TypeScript SDK inside each workspace, with the workspace's own Codex sign-in.
import { spawn } from 'node:child_process';
import os from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { fingerprint } from './config.js';
import { clip, imageFiles, terminalEnv } from './claude.js';
import { appUi, UI_NAMES } from './ui-tools.js';

const LINE = 64_000_000; // of one message: a long chat's history is one
const STATUS = { inProgress: 'running', completed: 'ok', failed: 'error', declined: 'error' };

export function codexItem(i) {
  if (i.type === 'userMessage') return { id: i.id, kind: 'user', text: i.content.map((c) => c.text || '').join('\n') };
  if (i.type === 'agentMessage' || i.type === 'plan') return { id: i.id, kind: 'assistant', text: i.text };
  if (i.type === 'reasoning') { const text = (i.summary || []).join('\n\n'); return text.trim() ? { id: i.id, kind: 'thinking', text: clip(text) } : null; }
  if (i.type === 'contextCompaction') return { id: i.id, kind: 'note', text: 'Conversation compacted' };
  const tool = (name, summary, files = [], output = '', failed = false, diff = '') => ({ id: i.id, kind: 'tool', name, summary: clip(summary, 300), files, status: failed ? 'error' : STATUS[i.status] || 'ok', output: clip(output), ...(diff ? { diff: clip(diff, 8000) } : {}) });
  if (i.type === 'commandExecution') return tool('Run', i.command, [], i.aggregatedOutput || '', (i.status === 'failed' || (i.exitCode !== undefined && i.exitCode !== 0)));
  if (i.type === 'fileChange') return tool('Edit files', i.changes.map((c) => c.path).join(', '), i.changes.map((c) => c.path), '', false, i.changes.map((c) => c.diff).join('\n'));
  if (i.type === 'mcpToolCall') {
    // the result is MCP content blocks; a call the service refused (isError) is a failed step, so the page draws no element for it
    const text = i.error?.message || (i.result?.content || []).map((c) => c?.text || '').join('\n');
    return { ...tool(`${i.server}: ${i.tool}`, JSON.stringify(i.arguments ?? {}), [], text, i.status === 'failed' || !!i.error || i.result?.isError === true), ...(i.server === 'homebot' && UI_NAMES.has(i.tool) ? { ui: { tool: i.tool, data: i.arguments ?? {} } } : i.server === 'homebot' ? appUi(i.tool, i.arguments) : {}) };
  }
  if (i.type === 'webSearch') return tool('Web search', i.query || '');
  return null;
}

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

// The app-server provides Codex catalog, history, usage and MCP status. SDK workers run chat turns
// in the same host or workspace. `launch()` starts this metadata process on first use and restarts it if it dies.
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

// Codex parses each CLI override as TOML. Set individual keys to build the env table.
export const codexEnvOverrides = (terminal) => Object.entries(terminalEnv(terminal))
  .map(([key, value]) => `mcp_servers.homebot.env.${key}=${JSON.stringify(value)}`);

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
    async open({ id, cwd, mode, model, effort, setup, terminal, emit }) {
      const worker = server.sdkWorker ? await server.sdkWorker() : spawn(process.execPath,
        [fileURLToPath(new URL('./codex-sdk-runner.js', import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'] });
      let threadId = id || '', closed = false, readyOk, readyFail;
      const ready = new Promise((resolve, reject) => { readyOk = resolve; readyFail = reject; });
      const put = (value) => worker.stdin.write(`${JSON.stringify(value)}\n`);
      const fail = (message) => emit({ type: 'item', item: { id: `n:${Date.now()}`, kind: 'note', text: message || 'Codex could not finish.' } });
      const event = (message) => {
        if (message.type === 'ready') { readyOk(); return; }
        if (message.type === 'startError') { readyFail(new Error(message.message)); return; }
        if (message.type === 'id') { threadId = message.id; emit({ type: 'id', id: threadId }); return; }
        if (message.type === 'delta') { emit({ type: 'delta', id: message.id, text: message.text }); return; }
        if (message.type === 'item') { const item = codexItem(message.item); if (item) emit({ type: 'item', item }); return; }
        if (message.type === 'usage') { emit({ type: 'usage', rows: message.rows }); return; }
        if (message.type === 'limit') { emit({ type: 'limit', resets: message.resets }); return; }
        if (message.type === 'failure') { fail(message.message); return; }
        if (message.type === 'stopped') { emit({ type: 'item', item: { id: `n:${Date.now()}`, kind: 'note', text: 'Stopped' } }); return; }
        if (message.type === 'idle') emit({ type: 'state', state: 'idle' });
      };
      lines(worker, (line) => { try { event(JSON.parse(line)); } catch (error) { console.error(`codex-sdk: ${error.message}`); } });
      worker.once('error', (error) => { readyFail(error); fail(error.message); });
      worker.once('exit', () => { if (!closed) { readyFail(new Error('Codex SDK stopped.')); emit({ type: 'closed', error: 'Codex SDK stopped.' }); } });
      const configOverrides = await (server.sdkConfig ? server.sdkConfig({ cwd, terminal, setup }) : Promise.resolve([
        ...(server.rules || setup?.system ? [`developer_instructions=${JSON.stringify([server.rules, setup?.system].filter(Boolean).join('\n\n'))}`] : []),
        ...(terminal ? [`mcp_servers.homebot.command=${JSON.stringify('node')}`, `mcp_servers.homebot.args=${JSON.stringify([terminal.script])}`,
          ...codexEnvOverrides(terminal), 'mcp_servers.homebot.default_tools_approval_mode="approve"', 'mcp_servers.homebot.tool_timeout_sec=86400'] : []),
      ]));
      put({ type: 'start', id, cwd, mode, model, effort, sandbox: server.sandbox !== false, configOverrides });
      await ready;
      if (id) emit({ type: 'id', id });
      return {
        send(text, files) {
          emit({ type: 'state', state: 'working' });
          if (text.trim() === '/compact') return void server.call('thread/compact/start', { threadId }).catch((error) => { fail(error.message); emit({ type: 'state', state: 'idle' }); });
          put({ type: 'send', text, files: imageFiles(files) });
        },
        async control(action) {
          if (action === 'context') return null;
          if (action === 'mcp') return (await server.call('mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly' })).data
            .map((s) => ({ name: s.name, status: s.runtimeStatus || s.authStatus, tools: Object.keys(s.tools || {}).length, error: s.toolsError || '', canControl: false }));
          if (action === 'compact') { await server.call('thread/compact/start', { threadId }); return null; }
          if (action === 'reload') { await server.call('skills/list', { cwds: [cwd], forceReload: true }); return null; }
          throw Object.assign(new Error('That is not supported by Codex.'), { status: 400 });
        },
        stop() { put({ type: 'stop' }); return Promise.resolve(); },
        close() {
          if (closed) return;
          closed = true;
          put({ type: 'close' });
          worker.kill?.('SIGTERM');
        },
      };
    },
    close: () => server.close?.(),
  };
}
