// A small workspace sidecar for the Codex TypeScript SDK. Keeping the SDK in the
// workspace gives it the same files, Codex login and sandbox as the CLI did.
import readline from 'node:readline';
import { tokens } from './spend.js';

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
let thread, model = '', active = null, sequence = 0, closing = false;

const item = (value) => {
  if (value.type === 'agent_message') return { type: 'agentMessage', id: value.id, text: value.text };
  if (value.type === 'reasoning') return { type: 'reasoning', id: value.id, summary: value.text ? [value.text] : [] };
  if (value.type === 'command_execution') return { type: 'commandExecution', id: value.id, command: value.command, aggregatedOutput: value.aggregated_output || '',
    status: value.status === 'in_progress' ? 'inProgress' : value.status === 'failed' ? 'failed' : 'completed', exitCode: value.exit_code };
  if (value.type === 'file_change') return { type: 'fileChange', id: value.id, status: value.status === 'failed' ? 'failed' : 'completed',
    changes: (value.changes || []).map((change) => ({ path: change.path, kind: { type: change.kind } })) };
  if (value.type === 'mcp_tool_call') return { type: 'mcpToolCall', id: value.id, server: value.server, tool: value.tool, arguments: value.arguments,
    status: value.status === 'in_progress' ? 'inProgress' : value.status === 'failed' ? 'failed' : 'completed',
    result: value.result ? { content: value.result.content || [], structuredContent: value.result.structured_content } : undefined, error: value.error };
  if (value.type === 'web_search') return { type: 'webSearch', id: value.id, query: value.query };
  if (value.type === 'error') return { type: 'error', id: value.id, message: value.message };
  return null;
};

const failed = (message) => {
  const text = message || 'Codex could not finish.';
  if (/usage.?limit|rate.?limit|quota exceeded|limit reached/i.test(text)) say({ type: 'limit', resets: null });
  say({ type: 'failure', message: text });
};

async function start(options) {
  const { Codex } = await import('@openai/codex-sdk');
  model = options.model || 'default';
  const codex = new Codex({ configOverrides: options.configOverrides || [] });
  const threadOptions = { workingDirectory: options.cwd, skipGitRepoCheck: true, approvalPolicy: 'never',
    sandboxMode: options.mode === 'read' ? 'read-only' : options.sandbox === false ? 'danger-full-access' : 'workspace-write',
    ...(options.model ? { model: options.model } : {}), ...(options.effort ? { modelReasoningEffort: options.effort } : {}) };
  thread = options.id ? codex.resumeThread(options.id, threadOptions) : codex.startThread(threadOptions);
  say({ type: 'ready' });
}

async function run(text, files = []) {
  if (!thread) throw new Error('Codex SDK thread is not ready.');
  if (active) throw new Error('Codex is already working on a reply.');
  const controller = new AbortController();
  const turn = ++sequence;
  active = controller;
  say({ type: 'event', event: { type: 'turn.started' } });
  let failure = '';
  try {
    const prompt = [{ type: 'text', text }, ...files.map((path) => ({ type: 'local_image', path }))];
    const { events } = await thread.runStreamed(prompt, { signal: controller.signal });
    const messages = new Map();
    let completed = false;
    for await (const event of events) {
      if (event.type === 'thread.started') say({ type: 'id', id: event.thread_id });
      else if (event.type === 'item.started' || event.type === 'item.updated' || event.type === 'item.completed') {
        const raw = event.item;
        if (raw.type === 'agent_message' && event.type !== 'item.completed') {
          const before = messages.get(raw.id) || '';
          const after = raw.text || '';
          if (after.startsWith(before)) {
            if (after.length > before.length) say({ type: 'delta', id: raw.id, text: after.slice(before.length) });
          } else say({ type: 'item', item: item(raw) });
          messages.set(raw.id, after);
        } else if (event.type !== 'item.started') {
          const converted = item(raw);
          if (converted) say({ type: 'item', item: converted });
        }
      } else if (event.type === 'turn.completed') {
        completed = true;
        const usage = event.usage || {};
        const cached = usage.cached_input_tokens || 0, written = usage.cache_write_input_tokens || 0;
        const counts = tokens({ input: Math.max(0, (usage.input_tokens || 0) - cached - written), output: usage.output_tokens, reasoning: usage.reasoning_output_tokens,
          cacheRead: cached, cacheWrite: written });
        say({ type: 'usage', rows: [{ model, ...counts, source: `codex:${thread.id}:${turn}` }] });
      } else if (event.type === 'turn.failed') failure = event.error?.message || 'Codex could not finish.';
    }
    if (failure) failed(failure);
    if (controller.signal.aborted && !completed) say({ type: 'stopped' });
  } catch (error) {
    if (controller.signal.aborted) say({ type: 'stopped' });
    else failed(failure || error?.message);
  } finally {
    if (active === controller) active = null;
    say({ type: 'idle' });
  }
}

input.on('line', (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.type === 'start') { void start(message).catch((error) => say({ type: 'startError', message: error.message })); return; }
  if (message.type === 'send') { void run(message.text || '', message.files || []); return; }
  if (message.type === 'stop') { active?.abort(); return; }
  if (message.type === 'close') { closing = true; active?.abort(); input.close(); }
});
input.on('close', () => { if (!closing) active?.abort(); });
