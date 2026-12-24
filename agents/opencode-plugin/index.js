// Homebot's own tools inside OpenCode. opencode-server.js loads this into the server; `options.file` says where the service is.
import fs from 'node:fs';
import path from 'node:path';
import { callTool, keyFile, toolsFor } from '../homebot-tools.js';

// OpenCode's read rules do not reach its search: what they keep back is taken out of what a search found
const KEPT_BACK = /(^|\/)\.env(\.(?!example(\/|$))[^/]*)?(\/|$)|opencode-bridge\//;
export function withoutSecrets(event) {
  const found = event.result?.output;
  if (event.tool !== 'grep' || !Array.isArray(found)) return;
  const from = String(event.input?.path || '');
  const kept = found.filter((m) => ![from, path.join(from, String(m.entry?.path))].some((p) => KEPT_BACK.test(p)));
  if (kept.length === found.length) return;
  const text = kept.map((m) => `${m.entry.path}:\n  Line ${m.line}: ${m.text.trimEnd()}`).join('\n\n');
  event.result = { ...event.result, output: kept, content: [{ type: 'text', text: `Found ${kept.length} matches\n${text}\n\n(Matches in secret files are left out.)` }],
    metadata: { ...event.result.metadata, matches: kept.length } };
}

export default {
  id: 'homebot',
  async setup(ctx) {
    await ctx.tool.hook('execute.after', withoutSecrets);
    // one server does every chat, so every kind's tools are here; the chat's rules hide the ones it may not have (opencode.js)
    const tools = new Map(['', 'workflow', 'ticket'].flatMap(toolsFor).map((t) => [t.name, t]));
    // a subagent's call belongs to the chat that started it
    async function main(sessionID) {
      let id = sessionID;
      for (let s; (s = await ctx.session.get({ sessionID: id })).parentID;) id = s.parentID;
      return id;
    }
    await ctx.tool.transform((editor) => {
      for (const { name, description, inputSchema } of tools.values()) {
        editor.add({
          name, description, input: inputSchema,
          options: { namespace: 'homebot', codemode: false },
          async execute(args, context) {
            const chat = await main(context.sessionID);
            const to = { ...JSON.parse(fs.readFileSync(ctx.options.file, 'utf8')), key: fs.readFileSync(keyFile(ctx.options.file, chat), 'utf8'), signal: context.signal };
            return { content: await callTool(to, chat, name, args) };
          },
        });
      }
    });
  },
};
