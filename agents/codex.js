// Codex's TypeScript SDK inside each workspace, with the workspace's own Codex sign-in.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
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
  if (i.type === 'commandExecution') return tool('Run', i.command, [], i.aggregatedOutput || '', !!i.exitCode);
  if (i.type === 'fileChange') return tool('Edit files', i.changes.map((c) => c.path).join(', '), i.changes.map((c) => c.path), '', false, i.changes.map((c) => c.diff).filter(Boolean).join('\n'));
  if (i.type === 'mcpToolCall') {
    // the result is MCP content blocks; a call the service refused (isError) is a failed step, so the page draws no element for it
    const text = i.error?.message || (i.result?.content || []).map((c) => c?.text || '').join('\n');
    return { ...tool(`${i.server}: ${i.tool}`, JSON.stringify(i.arguments ?? {}), [], text, !!i.error || i.result?.isError === true), ...(i.server === 'homebot' && UI_NAMES.has(i.tool) ? { ui: { tool: i.tool, data: i.arguments ?? {} } } : i.server === 'homebot' ? appUi(i.tool, i.arguments) : {}) };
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
  let child = null, ready = null, id = 0, closed = false, exited = () => {};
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
    child.on('exit', () => { gone('Codex stopped.'); exited(); });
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
    // a second process, closed after one job: a thread an app-server has opened stays its own, and the SDK could not go on with it
    aside: () => rpc(launch),
    // resolves once the process is gone, and what it held is free
    close() {
      closed = true;
      if (!child) return Promise.resolve();
      const gone = new Promise((ok) => { exited = ok; setTimeout(ok, 5000).unref(); });
      child.kill('SIGTERM');
      return gone;
    },
  };
}

export function codexLimits(answer) {
  const named = (mins) => (mins === 10080 ? 'Week' : mins >= 1440 ? `${Math.round(mins / 1440)} day` : `${Math.round(mins / 60)} hours`);
  return [answer?.rateLimits?.primary, answer?.rateLimits?.secondary].filter(Boolean)
    .map((w) => ({ label: named(w.windowDurationMins), used: Math.round(w.usedPercent), resets: w.resetsAt ? w.resetsAt * 1000 : null }));
}

// Homebot's tool server for Codex; a tool waiting for the person may take long, and Codex would cut it at 60 s
export const homebotServer = (terminal) => ({ command: process.execPath, args: [terminal.script], env: terminalEnv(terminal), default_tools_approval_mode: 'approve', tool_timeout_sec: 86400 });

// the same as settings of the SDK, each a line of TOML; its environment goes apart (codex-sdk-runner.js)
export const homebotConfig = (terminal, { command, args } = homebotServer(terminal)) => Object.entries({ command, args, env_vars: Object.keys(terminalEnv(terminal)), default_tools_approval_mode: 'approve', tool_timeout_sec: 86400 })
  .map(([key, value]) => `mcp_servers.homebot.${key}=${JSON.stringify(value)}`);
export const sdkRules = (...rules) => { const text = rules.filter(Boolean).join('\n\n'); return text ? [`developer_instructions=${JSON.stringify(text)}`] : []; };

export function codexProvider(server = rpc()) {
  const sent = new Map(); // by thread, the messages sent from here: the SDK does not say which id Codex keeps them under
  const apart = async (job) => { const own = server.aside(); try { return await job(own); } finally { await own.close(); } };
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
        let at = thread.turns.findIndex((t) => t.items.some((i) => i.id === before));
        const mine = sent.get(id) || [], nth = mine.findIndex((m) => m.id === before);
        if (at < 0 && nth >= 0) { // counted from the end, and only if it says the same
          const asked = thread.turns.filter((t) => t.items.some((i) => i.type === 'userMessage')), turn = asked.at(nth - mine.length);
          if (turn?.items.some((i) => i.type === 'userMessage' && codexItem(i).text === mine[nth].text)) at = thread.turns.indexOf(turn);
        }
        if (at < 0) throw Object.assign(new Error('That message is no longer in the conversation.'), { status: 404 });
        if (at === 0) return '';
        lastTurnId = thread.turns[at - 1].id;
      }
      return apart(async (own) => (await own.call('thread/fork', { threadId: id, excludeTurns: true, ...(lastTurnId ? { lastTurnId } : {}) })).thread.id);
    },
    // setup: a board step's extra settings; Codex takes only its extra instructions (tasks.js checkSetup keeps no more for it)
    async open({ id, cwd, mode, model, effort, setup, terminal, emit }) {
      const worker = server.sdkWorker ? await server.sdkWorker() : spawn(process.execPath,
        [fileURLToPath(new URL('./codex-sdk-runner.js', import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'] });
      let threadId = id || '', closed = false, context = null, trouble = '', compacting = null, readyOk, readyFail;
      const unsaid = []; // messages sent before Codex named the thread
      const ready = new Promise((resolve, reject) => { readyOk = resolve; readyFail = reject; });
      const put = (value) => worker.stdin.write(`${JSON.stringify(value)}\n`);
      const note = (text) => emit({ type: 'item', item: { id: `n:${crypto.randomUUID()}`, kind: 'note', text } });
      const fail = (message) => { trouble = message || 'Codex could not finish.'; note(trouble); };
      const keep = (message) => { if (!threadId) unsaid.push(message); else sent.set(threadId, [...(sent.get(threadId) || []), message]); };
      const ended = (why) => { if (!closed) { closed = true; readyFail(new Error(why)); emit({ type: 'closed', error: why }); } };
      const event = (message) => {
        if (message.type === 'ready') readyOk();
        else if (message.type === 'startError') readyFail(new Error(message.message));
        else if (message.type === 'id') { threadId = message.id; unsaid.splice(0).forEach(keep); emit({ type: 'id', id: threadId }); }
        else if (message.type === 'item') { const item = codexItem(message.item); if (item) emit({ type: 'item', item }); }
        else if (message.type === 'usage') emit({ type: 'usage', rows: message.rows });
        else if (message.type === 'context') context = message;
        else if (message.type === 'limit') emit({ type: 'limit', resets: message.resets });
        else if (message.type === 'failure') fail(message.message);
        else if (message.type === 'stopped') note('Stopped');
        else if (message.type === 'idle' && threadId) emit({ type: 'state', state: 'idle' });
        else if (message.type === 'idle') { ended(trouble || 'Codex did not start.'); worker.stdin.end(); } // no thread came of the first message
      };
      lines(worker, (line) => { try { event(JSON.parse(line)); } catch (error) { console.error(`codex-sdk: ${error.message}`); } });
      worker.stdin.on('error', () => {}); // its end is told by `exit`
      worker.once('error', (error) => ended(error.message));
      worker.once('exit', () => ended('Codex stopped.'));
      const env = terminal ? terminalEnv(terminal) : {};
      const configOverrides = server.sdkConfig ? server.sdkConfig({ worker, terminal, setup, env }) : [...sdkRules(server.rules, setup?.system), ...(terminal ? homebotConfig(terminal) : [])];
      put({ type: 'start', id, cwd, mode, model, effort, sandbox: server.sandbox !== false, configOverrides, env });
      const stopWorker = () => { worker.stdin.end(); const late = setTimeout(() => worker.kill('SIGTERM'), 5000); late.unref(); worker.once('exit', () => clearTimeout(late)); };
      try { await ready; } catch (error) { closed = true; stopWorker(); throw error; }
      if (id) emit({ type: 'id', id });
      const compact = () => {
        if (!threadId) return Promise.reject(new Error('There is nothing to compact yet.'));
        emit({ type: 'state', state: 'working' });
        return apart(async (own) => {
          compacting = own;
          await own.call('thread/resume', { threadId, excludeTurns: true });
          await new Promise((ok, no) => {
            own.threads.set(threadId, {
              closed: (why) => no(new Error(why)), request: async () => null,
              event(method, p) {
                if (method === 'item/completed') { const item = codexItem(p.item); if (item) emit({ type: 'item', item }); }
                if (method === 'turn/completed') { if (p.turn.status === 'failed') no(new Error(p.turn.error?.message || 'Codex could not finish.')); else ok(); }
              },
            });
            own.call('thread/compact/start', { threadId }).catch(no);
          });
        }).finally(() => { compacting = null; emit({ type: 'state', state: 'idle' }); });
      };
      return {
        send(text, files) {
          const message = { id: `u:${crypto.randomUUID()}`, text };
          emit({ type: 'item', item: { ...message, kind: 'user' } }); // the SDK does not echo it
          if (text.trim() === '/compact') return void compact().catch((error) => fail(error.message));
          keep(message); trouble = '';
          emit({ type: 'state', state: 'working' });
          put({ type: 'send', text, files: imageFiles(files) });
        },
        async control(action) {
          if (action === 'context') return context?.max ? { used: context.used, max: context.max, percent: Math.round((context.used / context.max) * 100), parts: [] } : null;
          if (action === 'mcp') return (await server.call('mcpServerStatus/list', { detail: 'toolsAndAuthOnly' })).data
            .map((s) => ({ name: s.name, status: s.runtimeStatus || s.authStatus, tools: Object.keys(s.tools || {}).length, error: s.toolsError || '', canControl: false }));
          if (action === 'compact') { await compact(); return null; }
          if (action === 'reload') { await server.call('skills/list', { cwds: [cwd], forceReload: true }); return null; }
          throw Object.assign(new Error('That is not supported by Codex.'), { status: 400 });
        },
        stop() { if (compacting) void compacting.close(); else put({ type: 'stop' }); return Promise.resolve(); },
        close() {
          if (closed) return;
          closed = true;
          void compacting?.close();
          stopWorker();
        },
      };
    },
    close: () => server.close?.(),
  };
}
