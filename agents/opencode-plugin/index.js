// Homebot's own tools inside OpenCode. opencode-server.js loads this into the server; `options.file` says where the service is.
import fs from 'node:fs';
import { callTool, toolsFor } from '../homebot-tools.js';

export default {
  id: 'homebot',
  async setup(ctx) {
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
            const to = { ...JSON.parse(fs.readFileSync(ctx.options.file, 'utf8')), signal: context.signal };
            return { content: await callTool(to, await main(context.sessionID), name, args) };
          },
        });
      }
    });
  },
};
