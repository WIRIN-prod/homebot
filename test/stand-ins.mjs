// Stand-ins for the tests that run the real agent service: a model that does what each message says, and Prefect.
// Nothing calls a model provider or costs anything.
import http from 'node:http';

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const listen = (handler) => new Promise((ok) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => ok({ server: s, url: `http://127.0.0.1:${s.address().port}` })); });
const read = (req) => new Promise((ok) => { let raw = ''; req.on('data', (d) => { raw += d; }).on('end', () => ok(raw)); });

// ---- the stand-in model: a message that says PLAN:[[tool, input], …]END has those tools called in turn ----

export const modelKeys = [];
export const model = await listen(async (req, res) => {
  const raw = await read(req);
  const json = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.url.startsWith('/v1/messages/count_tokens')) return json({ input_tokens: 1 });
  if (!req.url.startsWith('/v1/messages')) return json({ data: [{ id: 'claude-sonnet-4-5', type: 'model', display_name: 'Stand-in' }], has_more: false });
  modelKeys.push(req.headers['x-api-key']);
  const body = JSON.parse(raw);
  const usage = { input_tokens: 900, output_tokens: 200 };
  // Claude's own check of a command in Auto asks a model too: let it pass, so the workspace's walls are what is tried
  const checking = JSON.stringify(body.system || '').includes('security monitor');
  const blocks = (m) => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content);
  let plan = [], done = 0, last = '', looked = false;
  for (const m of body.messages) {
    if (m.role !== 'user') continue;
    for (const c of blocks(m)) {
      if (c.type === 'tool_result' && c.tool_use_id.startsWith('toolu_find')) { looked = true; continue; }
      if (c.type === 'tool_result') { done++; looked = false; last = [c.content].flat().map((x) => x?.text ?? x ?? '').join('\n'); continue; }
      const found = c.type === 'text' && [...c.text.matchAll(/PLAN:(\[[\s\S]*?\])END/g)].at(-1);
      // other requests of Claude's own quote a conversation, escaped: those are not told anything
      if (found) try { plan = JSON.parse(found[1]); done = 0; last = ''; } catch {}
    }
  }
  const [name, args] = plan[done] || [];
  const offered = (n) => !checking && body.tools?.find((t) => t.name === n);
  // Claude Code holds back most tools until they are looked up, with a real model too
  const find = name && !looked && !offered(name) && offered('ToolSearch');
  const tool = find || (name && offered(name));
  const input = find ? { query: `select:${name}` } : args;
  const text = checking ? '<severity>0</severity>' : name && !tool ? `no tool called ${name}; there are ${(body.tools || []).map((t) => t.name).join(', ')}` : last ? `done: ${last.slice(-3000)}` : 'ok';
  const block = tool ? { type: 'tool_use', id: `toolu_${find ? 'find_' : ''}${modelKeys.length}`, name: tool.name, input: {} } : { type: 'text', text: '' };
  const delta = tool ? { type: 'input_json_delta', partial_json: JSON.stringify(input) } : { type: 'text_delta', text };
  const message = { id: `msg_${modelKeys.length}_${Date.now()}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage };
  const stop = tool ? 'tool_use' : 'end_turn';
  if (!body.stream) return json({ ...message, content: [tool ? { ...block, input } : { type: 'text', text }], stop_reason: stop });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of [{ type: 'message_start', message }, { type: 'content_block_start', index: 0, content_block: block }, { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage }, { type: 'message_stop' }]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end();
});
export const plan = (...steps) => `PLAN:${JSON.stringify(steps)}END`;
export const bash = (command) => ['Bash', { command, description: 'stand-in' }];

// ---- the stand-in Prefect: what task-flow.py does, one step after what it waits for ----

const flowKeys = new Map();
export const flowErrors = [];
async function walk(task, homebot) {
  const call = async (path, body) => (await fetch(`${homebot}${path}`, { method: 'POST', headers: { authorization: `Bearer ${flowKeys.get(task.replace('_', '-'))}` }, body: JSON.stringify(body) })).json();
  const started = {};
  for (const step of (await call('/task/order', { task })).steps) {
    started[step.id] = Promise.all(step.after.map((id) => started[id])).then(async (went) => {
      if (went.includes(false)) return false;
      let s = await call('/task/start', { task, step: step.id });
      while (['waiting', 'running'].includes(s.state)) { await sleep(1000); s = await call('/task/status', { task, step: step.id }); }
      return s.state === 'done' || s.state === 'later';
    });
  }
  await Promise.all(Object.values(started));
}
export const prefect = await listen(async (req, res) => {
  const raw = await read(req), body = raw ? JSON.parse(raw) : {};
  const json = (out) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)); };
  const named = /homebot-run-([\w-]+)/.exec(raw);
  if (named && body.data) flowKeys.set(named[1], body.data.value);
  if (req.url.includes('/create_flow_run')) { walk(body.parameters.task, body.parameters.homebot).catch((e) => flowErrors.push(e.message)); return json({ id: 'run' }); }
  if (req.url.includes('/deployments/filter')) return json([{ id: 'flow' }]);
  if (req.url.includes('/block_types/slug/')) return json({ id: 'type' });
  if (req.url.includes('/block_schemas/filter')) return json([{ id: 'schema' }]);
  if (req.url.includes('/block_documents/filter')) return json([]);
  json(req.url.includes('filter') ? [] : { id: 'made' });
});
