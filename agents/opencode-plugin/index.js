// Homebot's own tools inside OpenCode. opencode-server.js loads this into the server; `options.file` says where the service is.
import fs from 'node:fs';
import path from 'node:path';
import { callTool, keyFile, toolsFor } from '../homebot-tools.js';

// OpenCode's read rules do not reach its search: what they keep back is taken out of what a search found
const KEPT_BACK = /\.env(\.(?!example(\/|$))[^/]*)?(\/|$)|opencode-bridge\//;
const wild = (pattern, value) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*/g, '.*')}$`, 's').test(value);
// the last rule that matches wins; anything but allow would not have been read without a question
const readable = (rules, name) => (rules.findLast((r) => wild(r.action, 'read') && wild(r.resource, name))?.effect ?? 'allow') === 'allow';

// `directory`, `permissions`: the session's, which hold the mode's, your and the agent's read rules
export function withoutSecrets(event, { directory = process.cwd(), permissions = [] } = {}) {
  const found = event.result?.output;
  if (event.tool !== 'grep' || !Array.isArray(found)) return;
  const real = (p) => { try { return fs.realpathSync(path.resolve(directory, p)); } catch { return ''; } };
  const top = real('.');
  const kept = found.filter((m) => {
    const at = String(m.entry?.path), to = real(at);
    if (!to) return false; // where it leads cannot be told
    const names = [at, top && to.startsWith(top + path.sep) ? path.relative(top, to) : to];
    return names.every((name) => !KEPT_BACK.test(name) && readable(permissions, name));
  });
  if (kept.length === found.length) return;
  const text = kept.map((m) => `${m.entry.path}:\n  Line ${m.line}: ${m.text.trimEnd()}`).join('\n\n');
  event.result = { ...event.result, output: kept, content: [{ type: 'text', text: `Found ${kept.length} matches\n${text}\n\n(Matches in secret files are left out.)` }],
    metadata: { ...event.result.metadata, matches: kept.length } };
}

export default {
  id: 'homebot',
  async setup(ctx) {
    await ctx.tool.hook('execute.after', async (event) => {
      if (event.tool !== 'grep') return;
      const session = await ctx.session.get({ sessionID: event.sessionID });
      withoutSecrets(event, { directory: session.location.directory, permissions: session.permissions });
    });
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
