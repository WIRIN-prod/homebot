// A stand-in for the models, inside the box: Anthropic's and OpenAI's way of answering, steered by the last `trial:` line of the chat.
//   trial:slow N → N words, one each 100 ms · trial:big → 400,000 characters at once · trial:run CMD → asks for that shell command, then "done: <output>"
//   trial:count W → how many earlier messages said `trial:note W` · anything else → ok
import http from 'node:http';

const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let made = 0;

const words = (content) => [content].flat().map((c) => (typeof c === 'string' ? c : c?.text || '')).join('\n');
// what to answer: { run } or { parts: the text in pieces, pause }
function plan(said, result, tools) {
  if (result !== null) return { parts: [`done: ${result}`] };
  const [, verb, rest = ''] = [...said.join('\n').matchAll(/trial:(\w+)(?: ([^\n<]*))?/g)].at(-1) || [];
  if (!tools) return { parts: ['ok'] };
  if (verb === 'slow') return { parts: Array.from({ length: +rest }, (_, i) => `${i ? ' ' : ''}word${i + 1}`), pause: 100 };
  if (verb === 'big') return { parts: ['x'.repeat(400_000)] };
  if (verb === 'run') return { run: rest.trim() };
  if (verb === 'count') return { parts: [`count=${said.join('\n').split(`trial:note ${rest.trim()}`).length - 1}`] };
  return { parts: ['ok'] };
}

function stream(res) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  return (e) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
}

async function anthropic(body, res) {
  const users = body.messages.filter((m) => m.role === 'user'), last = [users.at(-1).content].flat();
  const result = last.find((c) => c.type === 'tool_result'), shell = body.tools?.find((t) => /^(bash|shell)$/i.test(t.name));
  const p = plan(users.map((m) => words(m.content)), result ? words(result.content) : null, !!shell), id = ++made;
  const block = p.run ? { type: 'tool_use', id: `toolu_${id}_${Date.now()}`, name: shell.name, input: {} } : { type: 'text', text: '' }, stop = p.run ? 'tool_use' : 'end_turn';
  const input = { command: p.run, description: 'the trial’s command' };
  const message = { id: `msg_${id}_${Date.now()}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage };
  if (!body.stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ...message, content: [p.run ? { ...block, input } : { type: 'text', text: p.parts.join('') }], stop_reason: stop }));
  }
  const say = stream(res);
  say({ type: 'message_start', message });
  say({ type: 'content_block_start', index: 0, content_block: block });
  if (p.run) say({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
  else for (const text of p.parts) { say({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }); if (p.pause) await sleep(p.pause); }
  say({ type: 'content_block_stop', index: 0 });
  say({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
  say({ type: 'message_stop' });
  res.end();
}

async function openai(body, res) {
  const input = [body.input].flat(), last = input.at(-1), id = `${++made}_${Date.now()}`;
  const offered = [...(body.tools || []), ...input.flatMap((i) => i.tools || [])].flatMap((t) => t.tools || [t]); // Codex lists its tools among the input
  const script = offered.find((t) => t.name === 'exec'), shell = offered.find((t) => /^(exec_command|shell)$/.test(t.name));
  const p = plan(input.filter((i) => i.role === 'user').map((i) => words(i.content)), /call_output$/.test(last?.type) ? words(last.output) : null, !!(script || shell));
  const call = { id: `fc_${id}`, call_id: `call_${id}`, status: 'completed' }, text = p.parts?.join('');
  const item = !p.run ? { type: 'message', id: `msg_${id}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
    : script ? { ...call, type: 'custom_tool_call', name: 'exec', input: `const r = await tools.exec_command({ cmd: ${JSON.stringify(p.run)}, yield_time_ms: 30000 }); text(r.output);` }
      : { ...call, type: 'function_call', name: shell.name, arguments: JSON.stringify(shell.name === 'shell' ? { command: ['bash', '-lc', p.run] } : { cmd: p.run }) };
  const response = { id: `resp_${id}`, object: 'response', created_at: 1, model: body.model, status: 'completed', output: [item], usage };
  const say = stream(res);
  say({ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } });
  say({ type: 'response.output_item.added', output_index: 0, item: p.run ? item : { ...item, status: 'in_progress', content: [] } });
  for (const delta of p.parts || []) { say({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta }); if (p.pause) await sleep(p.pause); }
  say({ type: 'response.output_item.done', output_index: 0, item });
  say({ type: 'response.completed', response });
  res.end();
}

export async function standIn() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8').on('data', (d) => { raw += d; }).on('end', () => {
      const answer = /^\/v1\/messages\/count_tokens/.test(req.url) ? null : /^\/v1\/messages/.test(req.url) ? anthropic : /^\/v1\/responses/.test(req.url) ? openai : null;
      if (answer) return answer(JSON.parse(raw), res).catch((e) => { console.error(`model: ${e.stack}`); res.destroy(); });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ input_tokens: 1, data: [], has_more: false }));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return `http://127.0.0.1:${server.address().port}`;
}
