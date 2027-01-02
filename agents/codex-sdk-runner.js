// A small workspace sidecar for the Codex TypeScript SDK. Keeping the SDK in the
// workspace gives it the same files, Codex login and sandbox as the CLI did.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { tokens } from './spend.js';

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
let thread, active = null, counted = null, file = '';

const STATUS = { in_progress: 'inProgress', failed: 'failed', declined: 'declined' };
// `turn`: the SDK numbers a turn's items from 0 again, so the turn is part of the id
const item = (value, turn) => {
  const base = { id: `${turn}:${value.id}`, status: STATUS[value.status] || 'completed' };
  if (value.type === 'agent_message') return { ...base, type: 'agentMessage', text: value.text || '' };
  if (value.type === 'reasoning') return { ...base, type: 'reasoning', summary: value.text ? [value.text] : [] };
  if (value.type === 'command_execution') return { ...base, type: 'commandExecution', command: value.command, aggregatedOutput: value.aggregated_output || '', exitCode: value.exit_code };
  if (value.type === 'file_change') return { ...base, type: 'fileChange', changes: (value.changes || []).map((change) => ({ path: change.path, kind: { type: change.kind } })) };
  if (value.type === 'mcp_tool_call') return { ...base, type: 'mcpToolCall', server: value.server, tool: value.tool, arguments: value.arguments,
    result: value.result ? { content: value.result.content || [], structuredContent: value.result.structured_content } : undefined, error: value.error };
  if (value.type === 'web_search') return { ...base, type: 'webSearch', query: value.query };
  return null;
};

// What Codex's own record of the thread says last: the SDK names no model and no context size, and a stopped turn's usage not at all.
// shortcut: what subagents used is in records of their own and is not counted; add them once the SDK reports it
function recorded() {
  if (!thread?.id) return null;
  try {
    const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
    file ||= path.join(root, fs.readdirSync(root, { recursive: true }).find((name) => name.endsWith(`${thread.id}.jsonl`)));
    let info = null, first = null, model = '';
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!/"(token_count|turn_context)"/.test(line)) continue;
      let entry; try { entry = JSON.parse(line); } catch { continue; } // half written
      if (entry.type === 'turn_context') model = entry.payload.model || model;
      if (entry.payload?.type === 'token_count' && entry.payload.info) { info = entry.payload.info; first ||= info; }
    }
    // a fork's first count starts from what its parent had used
    const inherited = first && Object.fromEntries(Object.entries(first.total_token_usage).map(([key, n]) => [key, n - (first.last_token_usage[key] || 0)]));
    return info && { total: info.total_token_usage, inherited, used: info.last_token_usage.total_tokens, max: info.model_context_window, model };
  } catch { return null; }
}

// Codex counts up over the whole thread; what this turn used is what was added
function usage(chosen) {
  const now = recorded();
  if (!now) return;
  say({ type: 'context', used: now.used, max: now.max });
  const from = counted || now.inherited, before = now.total.total_tokens >= from.total_tokens ? from : {};
  counted = now.total;
  const added = (key) => (now.total[key] || 0) - (before[key] || 0);
  if (!added('total_tokens')) return;
  const cached = added('cached_input_tokens'), written = added('cache_write_input_tokens');
  say({ type: 'usage', rows: [{ model: now.model || chosen || 'default', source: `codex:${thread.id}:${now.total.total_tokens}`,
    ...tokens({ input: added('input_tokens') - cached - written, output: added('output_tokens'), reasoning: added('reasoning_output_tokens'), cacheRead: cached, cacheWrite: written }) }] });
}

const failed = (message) => {
  const text = message || 'Codex could not finish.';
  if (/usage.?limit|rate.?limit|quota exceeded|limit reached/i.test(text)) say({ type: 'limit', resets: null });
  say({ type: 'failure', message: text });
};

let model = '';
async function start(options) {
  const { Codex } = await import('@openai/codex-sdk');
  model = options.model || '';
  // `env` holds the key of this chat's tools: as a setting it would be on the command line, where every user of the machine can read it
  const codex = new Codex({ configOverrides: options.configOverrides || [], env: { ...process.env, ...options.env } });
  const threadOptions = { workingDirectory: options.cwd, skipGitRepoCheck: true, approvalPolicy: 'never',
    sandboxMode: options.mode === 'read' ? 'read-only' : options.sandbox === false ? 'danger-full-access' : 'workspace-write',
    ...(options.model ? { model: options.model } : {}), ...(options.effort ? { modelReasoningEffort: options.effort } : {}) };
  thread = options.id ? codex.resumeThread(options.id, threadOptions) : codex.startThread(threadOptions);
  const before = recorded(); // used before this process: not its to count
  counted = before?.total || null;
  if (before) say({ type: 'context', used: before.used, max: before.max });
  say({ type: 'ready' });
}

async function run(text, files = []) {
  const controller = new AbortController(), turn = crypto.randomUUID();
  active = controller;
  let failure = '', trouble = '', completed = false;
  try {
    const prompt = [{ type: 'text', text }, ...files.map((path) => ({ type: 'local_image', path }))];
    const { events } = await thread.runStreamed(prompt, { signal: controller.signal });
    for await (const event of events) {
      if (event.type === 'thread.started') say({ type: 'id', id: event.thread_id });
      else if (event.type?.startsWith('item.')) { const converted = item(event.item, turn); if (converted) say({ type: 'item', item: converted }); }
      else if (event.type === 'turn.completed') completed = true;
      else if (event.type === 'turn.failed') failure = event.error?.message || trouble || 'Codex could not finish.';
      else if (event.type === 'error') trouble = event.message || '';
    }
    if (failure) failed(failure);
    else if (controller.signal.aborted && !completed) say({ type: 'stopped' });
  } catch (error) {
    if (controller.signal.aborted) say({ type: 'stopped' });
    else failed(failure || trouble || error?.message);
  } finally {
    active = null;
    usage(model);
    say({ type: 'idle' });
  }
}

input.on('line', (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.type === 'start') void start(message).catch((error) => say({ type: 'startError', message: error.message }));
  else if (message.type === 'send') void run(message.text || '', message.files || []);
  else if (message.type === 'stop') active?.abort();
});
// Homebot closed the chat, or is gone: the turn ends, what it used is said, and with nothing left to do so does this process
input.on('close', () => active?.abort());
