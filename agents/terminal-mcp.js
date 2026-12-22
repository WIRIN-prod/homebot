// Homebot's own tools as a stdio MCP server both Claude and Codex can start. It only forwards to the agent service.
import readline from 'node:readline';
import { callTool, toolsFor } from './homebot-tools.js';

const { HOMEBOT_AGENTS: url, HOMEBOT_KEY: key, HOMEBOT_TERM: term, HOMEBOT_KIND: kind } = process.env;
const TOOLS = toolsFor(kind);
const call = (name, args) => callTool({ url, key }, term, name, args);

const reply = (id, result, error) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) })}\n`);
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return; // notifications need no answer
  if (m.method === 'initialize') return reply(m.id, { protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'homebot', version: '1' } });
  if (m.method === 'tools/list') return reply(m.id, { tools: TOOLS });
  if (m.method === 'tools/call') {
    try { return reply(m.id, { content: [{ type: 'text', text: await call(m.params.name, m.params.arguments || {}) }] }); }
    catch (e) { return reply(m.id, { content: [{ type: 'text', text: e.message }], isError: true }); }
  }
  reply(m.id, null, { code: -32601, message: 'Unknown method' });
});
