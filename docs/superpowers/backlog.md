# Homebot task list

Owner requests not yet built, in the order agreed. Each one gets its own design (brainstorm → spec → plan) before any building starts.

1. **A real chat page with generative UI** (owner, 2026-12-16).
   - Today the chat reads like Claude Code's terminal. The owner wants a proper chat page, like the new ChatGPT:
     - an image viewer;
     - diagrams;
     - custom UI elements the model can show (AG-UI-style generative UI).
   - The UI elements are shadcn components. The model reaches them through tools: it calls a tool and Homebot renders the component in the chat.
   - Safety rule kept from today: the model must never make the browser fetch outside URLs by itself. Images come from the project, uploads, or a safe proxy.
2. **Desktop web app gets the phone app's redesign** (owner, 2026-12-16). Phone and desktop should be one design at two sizes: the same layout, features and behaviour, not two different apps.
   - Desktop gets what the phone app got on 2026-12-15:
     - the Projects, Overview, Apps and Settings structure;
     - Projects opens first, with favourite or active projects at the top, then the 3 most recent, and the rest hidden;
     - Overview shows usage, Needs you and Finished;
     - History, connectors and credentials move into Settings;
     - a red bar under the chat title shows how much of the 5-hour window is left, with Usage in the ⋯ menu;
     - Done notifications;
     - the red `!` border on the chat box.
   - Large-screen adaptations, e.g. a sidebar instead of bottom tabs and room for the file viewer beside the chat, are decided in its design.
3. **Tools loaded on demand** (owner, 2026-12-16). Don't put every tool in the model's context. The model looks up a tool, then uses it, which lowers the tokens spent on tool definitions. This applies to Homebot's own MCP tools and the UI-element tools from item 1.
4. **OpenCode harness for bring-your-own-key users** (owner chose OpenCode on 2026-12-16).
   - People with their own API key and base URL, rather than a subscription, get a coding agent through OpenCode's JS SDK/server.
   - It keeps per-command Allow/Deny, live streaming, resumable chats and MCP.
   - The evaluation was against Crush, Goose, Aider, OpenHands and the custom-URL options of the existing Claude and Codex harnesses. OpenCode was the best fit: MIT license, JS SDK with an event stream and permission replies, 75+ providers.
5. **Apps rework** (from the phone design, 2026-12-15). Decide what each part of Apps shows and does when opened, for phone and desktop.
6. **Keep watching after the app is swiped away** (from the phone design, 2026-12-15). While an agent is working, the Android service polls the server itself and posts the "Done" notification after the page is gone.
7. **Expensive first message after a usage reset** (owner, 2026-12-16, deferred). After a 5-hour reset the prompt cache is cold, so the first message re-sends the whole conversation. Compacting after the reset doesn't help, because it reads the full history too. Two ideas:
   - compact just before the limit while the cache is warm;
   - (owner's preferred idea) start a new session at each reset.
   The open problem is carrying over what the task was. Figure out later.
8. **Messages sent while Claude is replying disappear after a reload** (found 2026-12-16, existing bug). Claude Code stores a message steered into a running turn as a `queued_command` attachment, not as a user message, and the history reader skips those. The model got the message; only the chat display loses it. Fix in the Claude history reader. Answers to chat questions already avoid this by waiting for the turn to end.
