# Chat UI Elements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The model can show images, diagrams, tables, charts and cards in a chat, and ask for choices, confirmations and short forms, by calling Homebot tools that only carry data. Homebot draws its own shadcn components for them. Each turn's steps fold into one line at the top of the turn.

**Architecture:**
- **Tool server:** 8 tools are added to the stdio MCP server `agents/terminal-mcp.js`. Every call is forwarded to a new agent-service route, `POST /api/ui/<tool>`.
- **Validation:** the service checks each call against shared schemas in `agents/ui-tools.js`.
  - Show tools return `Shown to the user.` straight away.
  - Act tools raise a hub ask of kind `ui` and wait for the user's answer.
- **Page:** it renders the tool item's `ui` data, or the waiting ask, through a registry in `app/ui/elements/`.

**Tech Stack:** Node (agents service, node:test), MCP over stdio, Claude Agent SDK, Codex app-server, Next.js/React, shadcn on Base UI, Tailwind 4, Mermaid (already installed), Playwright e2e on the staging stack.

**Spec:** `docs/superpowers/specs/2026-12-16-chat-ui-elements-design.md`. Read it whole; it is the source of truth for limits, safety rules and copy.

## Global Constraints

- **Tool names:** `show_image`, `show_diagram`, `show_table`, `show_chart`, `show_card`, `ask_choice`, `ask_confirm`, `ask_form`, all on MCP server `homebot`. Claude sees them as `mcp__homebot__<name>`.
- **Data only:** never accept or render model HTML, CSS or JS. Text goes through React text or the existing Markdown renderer (no raw HTML). Mermaid runs at `securityLevel: 'strict'`.
- **Limits, enforced in the agent service:**
  - text fields ≤ 4,000 chars;
  - tables ≤ 50 rows × 10 columns;
  - charts ≤ 6 series × 50 points;
  - ≤ 12 images per call;
  - Mermaid ≤ 20,000 chars;
  - `data:` images ≤ 2 MB each;
  - `ask_choice` 2–8 options;
  - `ask_form` ≤ 6 fields of type `text|number|select|toggle`.
  Over a limit, the tool returns an error result that states the limit.
- **Images:** only files inside the chat's folder or the uploads folder, checked with the existing path guard, or inline `data:image/(png|jpeg|gif|webp);base64` up to 2 MB. Web URLs render as a link only.
- **Copy:** "Shown to the user.", "Waiting for your answer", "Answered: ‹answer›", "Not answered", "This element couldn't be shown", "The user did not answer.", "The user replied instead of using the element".
- **Act answers** are JSON text: `{"choice":[...]}`, `{"confirmed":true|false}`, `{"fields":{...}}`, `{"cancelled":true}`, `{"replied":"..."}`.
- **Cancel paths** are only the existing deny paths: Stop, session close, restart, model/mode switch. Reloading or closing the tab never cancels.
- **No new dependency**, except Recharts if Task 3 picks the shadcn chart component. Task 3 states its size impact in its report.
- **Live services:** never restart the live homebot-agents service or the live compose services. Never touch `/home/w1/homebot`, `/home/w1/homebot-tailnet` or `dist`. Use the staging stack (`TMUXLAB_DIR=$PWD/tmuxlab test/stage.sh up|down`) and `CHROME_PATH=/home/wirin/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome node test/<suite>.mjs`.

## Review Focus

1. **A waiting act element survives a page reload.** It is still waiting after the reload, and answering it then reaches the model once. *Owned by Task 4's e2e.*
2. **An answer for an option the element never offered is refused,** for example a crafted POST to `/chats/<id>/answer` with `choice:["rm -rf"]`. It returns a 400 and never reaches the model. *Owned by Task 2's unit test.*
3. **An image path escaping the folder is refused** with an error result and never rendered. Examples: `../../etc/passwd`, a symlink out of the folder, or an absolute path elsewhere. *Owned by Task 1's unit test.*
4. **An act tool waiting longer than 5 minutes isn't cut off** by the MCP fetch or Codex's 60 s tool timeout. *Owned by Task 2.* The unit test uses a fake clock or long-poll loop; the Codex config value is asserted.
5. **Malformed `ui` data in an old or odd tool item doesn't crash the chat.** It shows "This element couldn't be shown". *Owned by Task 3's e2e.*

---

### Task 1: UI tool schemas, show tools end to end (agent side)

**Files:**
- Create: `agents/ui-tools.js`.
- Modify:
  - `agents/terminal-mcp.js`: register the 8 tools; forward to `/api/ui/<tool>`.
  - `agents/server.js`: the `POST /api/ui/:tool` route, with the same auth and `term` lookup as `/api/terminal/*`.
  - `agents/hub.js`: `ui(term, tool, args)` resolves the chat from the terminal id, like `hub.terminal`.
  - `agents/claude.js`: `extras()` attaches `ui: { tool, data }` for `mcp__homebot__show_*`/`ask_*` items; the 8 names go in `allowedTools`.
  - `agents/codex.js`: the same `ui` field on its MCP tool items.
  - `agents/fake.js`: a stand-in message `"show all"` calls each show tool with sample data, plus `"show bad"` with an escaping image path.
- Test: `agents/test/ui-tools.test.js`.

**Interfaces:**
- Produces:
  - `TOOLS_UI: Array<{name, description, inputSchema}>`, exported from `agents/ui-tools.js`.
  - `check(tool: string, args: object) -> { data } | { error: string }`: schema and limit validation, pure.
  - `imagePaths(data, { cwd, uploads }) -> { data } | { error }`: resolves file images to safe served paths using the existing path guard (find it in `lib/guard.js`/`blockedPath`, or the agent service's folder checks).
  - Tool items for UI tools carry `ui: { tool: 'show_table', data: {...} }`.
  - The route answers `{ text: 'Shown to the user.' }` for show tools, or `{ error }` with status 400.

- [ ] **Step 1: Write failing unit tests** in `agents/test/ui-tools.test.js`:
  - every tool's valid sample passes `check`;
  - 51 table rows → error mentioning `50`;
  - 7 chart series → error;
  - a 20,001-char Mermaid source → error;
  - an `ask_choice` with 1 option or 9 options → error;
  - `imagePaths` refuses `../x.png`, an absolute path outside `cwd`, and a symlink pointing outside, and accepts `img/a.png` inside `cwd`;
  - a `data:` image over 2 MB is refused, and `data:text/html` is refused;
  - for Claude: feeding `claudeProvider` a tool_use for `mcp__homebot__show_table` (as `test/resume.test.js` feeds messages) yields an item with `ui.tool === 'show_table'`.
- [ ] **Step 2: Run** `cd agents && node --test test/ui-tools.test.js`. Expected: FAIL (the module is missing).
- [ ] **Step 3: Implement** the module, the MCP registration, the route, `hub.ui`, the `extras`/`allowedTools` changes, the Codex item field, and the fake triggers.
- [ ] **Step 4: Run** `cd agents && npm test`. Expected: all pass.
- [ ] **Step 5: Commit** with `git commit -m "Agents: show_* UI tools the model fills with data, checked and limited by the service"`.

### Task 2: Act tools (ask_choice, ask_confirm, ask_form) and waiting without timeouts

**Files:**
- Modify:
  - `agents/hub.js`: `ui()` for `ask_*` raises an ask `{ kind: 'ui', tool, data }` and resolves with the validated answer JSON text. `answer()` validates `ui` replies against the ask's own options and fields. `send()` treats typed text while a `ui` ask waits as `{replied: text}`, the same way the permission "decline with" path works.
  - `agents/ui-tools.js`: `checkAnswer(tool, data, reply) -> { text } | { error }`.
  - `agents/terminal-mcp.js`: long-poll. The route returns `{ waiting: true }` after 60 s and the tool server repeats the call with the same `askId`, until text arrives. `terminal_run` with `ask: true` uses the same loop.
  - `agents/server.js`: the long-poll route behaviour.
  - `agents/codex.js`: `tool_timeout_sec: 86400` on the homebot MCP server config.
  - `agents/fake.js`: `"ask all"` calls `ask_choice`, then `ask_confirm`, then `ask_form`, and replies with what it got.
- Test: `agents/test/ui-tools.test.js` (extend), `agents/test/ui-ask.test.js`.

**Interfaces:**
- Consumes: `check` and `TOOLS_UI` (Task 1).
- Produces: hub asks of shape `{ id, kind: 'ui', tool, data }`, delivered through the existing chat snapshot and ask events. The page answers through the existing `POST /agents/api/chats/<chat>/answer` with `{ askId, choice | confirmed | fields }`.

- [ ] **Step 1: Write failing tests:**
  - `checkAnswer('ask_choice', {options:['A','B']}, {choice:['C']})` gives an error. `{choice:['A']}` gives text `{"choice":["A"]}`. Multiple selection is only allowed when `multiple: true`.
  - A form with required fields is rejected while one is missing. A number field rejects non-numbers.
  - Through the hub with the fake provider:
    - an `ask_choice` waits; answering it resolves the tool with the JSON text;
    - a second answer gets 409;
    - typing a message while it waits resolves it with `{"replied":"..."}`;
    - `stop` resolves it with "The user did not answer.";
    - the ask is still listed after a new `subscribe` (the reload case).
  - The long-poll: with the poll interval injected at 50 ms, a call answered after 200 ms returns the answer, not `waiting`.
  - The codex config contains `tool_timeout_sec: 86400`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `cd agents && npm test`. Expected: all pass.
- [ ] **Step 5: Commit** with `git commit -m "Agents: ask_* UI tools wait for the user's answer (validated, once; long waits never time out)"`.

### Task 3: Show elements on the page

**Files:**
- Create:
  - `app/ui/elements/index.js`: `ELEMENTS` registry and `<Element item ask onAnswer/>`.
  - `app/ui/elements/image-viewer.js`, `diagram.js`, `data-table.js`, `chart.js`, `info-card.js`.
- Modify:
  - `app/ui/chat.js`: render `item.ui` elements in place, outside the steps fold. The tool's step line reads e.g. "Showed a table".
  - `app/ui/files.js`: export its Mermaid render helper for reuse; don't duplicate it.
- Test: `test/ui-elements-e2e.mjs` (new; follow `test/chat-e2e.mjs` setup).

**Interfaces:**
- Consumes: tool items with `ui: { tool, data }` (Task 1). Image entries are already served paths, or `data:` URLs.
- Produces:
  - `ELEMENTS: Record<toolName, Component>`.
  - Every element component takes `{ data, answer, onAnswer }`.
  - `<Element ui={...} answer={...} onAnswer={...}/>` falls back to "This element couldn't be shown", with the raw JSON folded, on an unknown tool or a render error (an error boundary).

- [ ] **Step 1: Write the failing e2e** at 1440 and 390 widths, on a chat that sent `"show all"`:
  - a `.ui-image` that opens a full-screen dialog on tap;
  - a `.ui-diagram svg`;
  - a `.ui-table` with the sample's row count;
  - a `.ui-chart svg`;
  - a `.ui-card` with its title.
  Then:
  - `"show bad"` shows the tool's error in the steps and no image;
  - an injected tool item with `ui: {tool:'show_table', data:{nonsense:1}}` shows "This element couldn't be shown";
  - at 390px, the table scrolls sideways inside itself and the page doesn't.
- [ ] **Step 2: Run** it on a fresh stage. Expected: FAIL.
- [ ] **Step 3: Implement.** Charts use the shadcn chart component only if Recharts' gzipped size is reasonable; otherwise plain SVG bars and lines. Record the choice and the size in the report.
- [ ] **Step 4: Run** `ui-elements-e2e`, `chat-e2e`, `phone-e2e` and `npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** with `git commit -m "Chat: images, diagrams, tables, charts and cards the model fills in"`.

### Task 4: Act elements on the page

**Files:**
- Create: `app/ui/elements/choice-ask.js`, `confirm-ask.js`, `form-ask.js`.
- Modify:
  - `app/ui/elements/index.js`: register the act elements.
  - `app/ui/chat.js`: render `kind: 'ui'` asks through `<Element>`, at the end of the turn, in the accent-edged ask block. Render Claude's `question` asks with `ChoiceAsk`.
  - `app/ui/composer.js`: while a `ui` ask waits, the hint reads "Sending a message answers the question above".
- Test: `test/ui-elements-e2e.mjs` (extend).

**Interfaces:**
- Consumes: `ui` asks `{ id, kind:'ui', tool, data }` (Task 2), and `<Element>` (Task 3).
- Produces: each answered element shows "Answered: ‹answer›" disabled. A cancelled one shows "Not answered".

- [ ] **Step 1: Write the failing e2e** on `"ask all"`:
  - tap a choice, and the fake's reply quotes it;
  - confirm with its custom label;
  - fill the form, and Submit is disabled until the required field is filled;
  - a reload while `ask_choice` waits still shows it waiting, and answering it then works once;
  - typing a message while it waits answers it with the text;
  - Stop while it waits shows "Not answered";
  - a Claude-style `question` ask renders with the same `ChoiceAsk` markup (`.ui-choice`).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `ui-elements-e2e`, `chat-e2e`, `phone-e2e` and `npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** with `git commit -m "Chat: choices, confirm and forms answer the model with a tap"`.

### Task 5: One fold per turn, chat reads as a conversation

**Files:**
- Modify:
  - `lib/chat.js`: `transcript()` groups every step and thinking item of a model turn into one fold at the turn's start, followed by the turn's text and elements in order. A turn runs from one user message to the next.
  - `app/ui/chat.js` and `app/globals.css`: model prose at 14px with paragraph spacing, and no bubble.
- Test: `test/transcript.test.js` (node:test; create it if missing, or extend the existing transcript tests), `test/chat-e2e.mjs`.

**Interfaces:**
- Consumes: none new.
- Produces: `transcript(items, thinking)` returns rows where each model turn has at most one `steps` row, placed before that turn's first text or element row.

- [ ] **Step 1: Write failing unit tests:**
  - user, text, tool, text, show_table, tool, text gives `[user, steps(3 items incl. show_table's step), text, text, ui(show_table), text]`. The ui element stays in place relative to the text, and the tool steps are hoisted.
  - A turn with one tool still folds.
  - Subagent items stay in view as today.
  - Two turns give two folds.
- [ ] **Step 2: Run** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Update any `chat-e2e`/`e2e` checks that counted steps per run.
- [ ] **Step 4: Run** `npm test`, `chat-e2e`, `ui-elements-e2e`, `phone-e2e`, `workbench-e2e` and `npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** with `git commit -m "Chat: one fold of steps per turn; replies read as a conversation"`.
