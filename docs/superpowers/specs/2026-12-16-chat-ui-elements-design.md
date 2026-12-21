# Chat page with UI elements the model fills in: design

Date: 2026-12-16. Status: draft. Approach A approved by the owner on 2026-12-16.

## Why

The owner finds a Homebot chat reads like Claude Code: text, tool lines and logs. They want a proper chat page, like the new ChatGPT, where the model can:
- show images;
- draw diagrams;
- put custom UI elements into the conversation;
- **take the user's input through those elements** (show and act).

The owner's rule: **Homebot writes the components (shadcn), and the model only fills in the data.** The model reaches the elements through tools. The aim is a chat that is clean and clear to read, and decisions made with a tap rather than by typing an answer to a wall of options.

## Goals

1. A set of Homebot **UI tools** on its built-in tool server (`agents/terminal-mcp.js`, server name `homebot`). Claude and Codex get them today, and OpenCode later. Each tool takes data only, never markup.
2. **Show elements**, drawn in the chat where the model called them:
   - `show_image`: one or more pictures with captions, in a viewer that opens full screen on tap;
   - `show_diagram`: Mermaid source, drawn with the renderer the file viewer already uses;
   - `show_table`: columns and rows;
   - `show_chart`: bar, line or pie, with labelled series;
   - `show_card`: a title, a short body, optional key–value facts and optional links to the user's own files.
3. **Act elements**, which wait for the user's answer and return it to the model as the tool result, so the model's turn simply carries on:
   - `ask_choice`: a question with 2–8 options (single or multiple), with an optional "Other" text box;
   - `ask_confirm`: a yes/no with a short explanation and custom button labels;
   - `ask_form`: up to 6 fields (text, number, select, toggle) with labels, defaults and required flags.
4. The chat reads as a conversation:
   - The user's messages are bubbles, as today.
   - The model's text is clean prose.
   - Each turn's tool steps stay folded into the existing one-line summary (`Steps` in `app/ui/steps.js`), which opens on tap. They are not spread through the reply.
   - UI elements and permission requests always show, never folded.
5. Elements work on desktop and phone (390px wide) and in light and dark themes.

## Non-goals

- Letting the model send HTML, CSS, JS or component code. The owner's rule is data only.
- A protocol change. AG-UI's idea is borrowed (a tool call becomes a component); its protocol and libraries are not adopted.
- Loading tools on demand (backlog item 2) and the OpenCode harness (item 3). They are separate work. This design only makes sure its tools stay few and clearly named, so on-demand loading works later.
- Editing elements after they're shown, and elements that update live by themselves.

## Anti-goals (fails even if it works)

- **The model makes the browser load something from the internet by itself.** Images only come from:
  - files in the chat's project folder or the uploads folder, served through Homebot's existing file routes with the usual path checks;
  - `data:` images the tool call carries, up to 2 MB each.
  Web URLs show as a link the user can choose to open, as today.
- **Model-written text runs as code or HTML.** All text the model supplies goes through React text rendering or the existing Markdown renderer, which has no raw HTML. Mermaid uses its strict security level.
- **An act element answers itself, or answers twice.** Only the user's tap or submit answers it, once. A reload shows it still waiting. "Closed" means the existing paths that already deny waiting asks: pressing Stop, the session closing, a restart, or switching model or mode (`settle()`, `stop`, `restart` in the hub). A page reload or closing the tab does **not** cancel it; the element is still waiting when the user comes back. When cancelled, the model is told "The user did not answer."
- **Old chats break.** Chats from before this change, and chats where the tools are missing (an older agent service), still render with all their content and no errors. They pick up the new one-fold-per-turn layout, but nothing in them is lost or misplaced.
- **The chat gets heavier for every message.** Elements only render where they are called. A chat without them looks and costs the same as now, apart from the tool definitions.

## Constraints

- Build on what exists:
  - The tool server is `agents/terminal-mcp.js` (stdio MCP). It forwards calls to the agent service over HTTP (`/api/terminal/*`, `/api/apps/tool`) with the agents key.
  - `terminal_run` with `ask: true` already makes a tool call wait for the user's approval through the hub's ask flow (`hub.terminal` → an ask card in the chat). Act elements use that same wait-and-answer path, with a new ask kind.
  - Claude's tool items come from `agents/claude.js` (`kind: 'tool'`, plus `extras(name, input)` for per-tool fields). Codex's come from `agents/codex.js`. Both must hand the UI tool's input to the page.
  - The chat renderer is `app/ui/chat.js` with `steps.js`. Markdown and Mermaid already exist (`app/ui/files.js` draws Mermaid).
  - shadcn components on Base UI, Tailwind 4, lucide. No new UI library. A chart library only if the shadcn chart component's dependency (Recharts) is acceptable; otherwise simple SVG bars and lines.
- The homebot tool server is only given to chats that have it today (when `terminal` is set in `claude.js`/`codex.js`). The UI tools ride along. Their names go in Claude's `allowedTools` so they never prompt for permission. Show tools don't need approval; act tools *are* the user's input.
- **Typing instead of tapping:** if the user sends a message from the composer while an act element waits, that text cancels the element and goes to the model as its answer: `{"replied":"<their text>"}`, with the tool result saying "The user replied instead of using the element". That's how a permission ask treats typed text today ("decline with this"). The composer's hint says so while an element waits.
- **One look for questions:** Claude's own `AskUserQuestion` asks keep working, but render with the same `ChoiceAsk` component, so both ways of asking look alike. It isn't disabled.
- **Timeouts:** act tools wait with no time limit. Two timeouts on the way must be raised or worked around, and the existing `terminal_run` with `ask: true` gets the same fix:
  - Codex cuts MCP tool calls at 60 s by default; set `tool_timeout_sec` for the homebot server high (e.g. 24 h).
  - The `fetch` in `terminal-mcp.js` gives up after about 5 minutes without response headers (Node's default); use a long-poll that the service answers with "still waiting" and the tool server repeats, or an undici agent with timeouts disabled.
- Limits, enforced in the agent service, not the page:
  - text fields up to 4,000 characters;
  - tables up to 50 rows × 10 columns;
  - charts up to 6 series × 50 points;
  - up to 12 images per call;
  - Mermaid source up to 20,000 characters.
  Anything bigger gets an error result telling the model the limit.
- Copy: the page shows the model's own labels. Homebot's fixed copy:
  - "Waiting for your answer";
  - "Answered: ‹answer›";
  - "Not answered".

## Approaches

- **A. Homebot UI tools that fill fixed shadcn components (chosen by the owner).** The model calls a tool with data, and Homebot draws its own component. Act tools wait for the answer through the existing ask path. One build covers every agent that uses Homebot's tool server.
- **B. Special blocks inside the model's text** (```` ```ui {…} ````). No tool tokens, but it isn't tool-based as the owner asked. Blocks break more often, and an act element can't hold the turn open for an answer.
- **C. The full AG-UI protocol with its libraries** (e.g. CopilotKit). Ready-made pieces, but it replaces Homebot's own chat event stream and adds a large dependency for what A does with existing parts.

## Design

### Tools (agent side)

- **Schemas:** each tool has a tight JSON schema: required fields, enums for kinds and chart types, `maxLength`/`maxItems` matching the limits above. Descriptions tell the model when to use it, e.g. "Use ask_choice instead of listing options in text when you need the user to pick." Descriptions are short, to keep token use low.
- **Show tools:**
  - The tool server validates the call and returns the text "Shown to the user." right away.
  - The page draws the element from the tool call's **input**, which reaches the page through the tool item (a `ui: { tool, data }` field added via `extras` in `claude.js`, and the same in `codex.js`).
  - For `show_image` with file paths, the agent service checks each path is inside the chat's folder or uploads (using the existing path guard) before the call returns. Bad paths give an error result.
- **Act tools:**
  - The tool server POSTs to a new agent-service route, e.g. `/api/ui/ask`, with the chat's terminal id. Shape it like `/api/terminal/run`.
  - The service raises a hub ask of kind `ui` carrying the tool name and data, then waits for the answer.
  - The answer goes back as JSON text, e.g. `{"choice":["GitHub"]}`, `{"confirmed":true}`, `{"fields":{"name":"…"}}`, or `{"cancelled":true}` if cancelled.
  - The page shows the element as an ask, the same way permission and question asks show today, and answers it through the existing answer route (`/agents/api/chats/<chat>/answer`).
  - The answer is validated against the element's own options and fields before it reaches the model.
- **Rendering where nothing waits:** when an ask is answered, the element stays in the chat in its answered state, showing the user's choice and disabled. A chat reopened later shows the same, from the stored tool item and its result.

### Chat page (page side)

- **A component registry** `app/ui/elements/` maps a tool name to its React component: `ImageViewer`, `Diagram`, `DataTable`, `Chart`, `InfoCard`, `ChoiceAsk`, `ConfirmAsk`, `FormAsk`.
  - Each takes `{ data, answer, onAnswer }`.
  - Each is built from existing shadcn pieces (Card, Table, Button, ToggleGroup, Field, Input, Select, Switch, Dialog for the full-screen image).
  - An unknown tool name or bad data renders a small "This element couldn't be shown" note with the raw data folded underneath. It never crashes the chat.
- **Placement:** the element renders in the reply where its tool was called, outside the folded steps. The tool's own step line stays inside the fold, as "Showed a table".
- **Phone:** elements are full width.
  - Tables scroll sideways inside themselves; Task 4's swipe guard already treats them as guarded.
  - Images open full screen.
  - Choices stack vertically below 480px.
- **Diagrams** reuse the file viewer's Mermaid setup, in strict security mode. A diagram that fails to parse shows its source as code.

### Chat page polish (the "not Claude Code" part)

- **Model text:** reads as plain prose, at the chat's 14px reading size, with comfortable spacing between paragraphs. It has no bubble, unlike the user's messages.
- **One Steps fold per turn, at the top of the turn:** every tool step and thinking block of a model turn goes into a single fold placed where the turn starts, like ChatGPT's "Thought for 30s". The turn's text and UI elements follow below it, in their original order.
  - This replaces today's run-based grouping in `lib/chat.js` `transcript()`, which only folds runs of three or more and splits at every piece of text.
  - It applies to old chats too, since it's only how they're drawn.
  - While the turn runs, the fold is open and live; when it ends, the fold closes. That's today's `live` behaviour.
- **Permission requests and act elements:** shown as the accent-edged block the workbench design uses, at the end of the turn.

## Left to the builder

- Exact schemas, descriptions and the JSON answer shapes, within the rules above.
- Whether charts use the shadcn chart component (Recharts) or simple SVG. Choose by bundle size; say which in the plan.
- How the tool item carries `ui` data on Codex, as long as both agents end up with the same item shape.
- Unit tests for every schema's validation and limits, and for the answer validation. E2E on the staging stack with stand-in agents that call each tool (extend `agents/fake.js`), at desktop and 390px, checking:
  - each show element renders;
  - each act element answers once, survives a reload while waiting, and shows its answered state;
  - a bad image path is refused;
  - a too-big table gets the limit error;
  - an old chat renders unchanged.

## Calls made by the designer (check these)

- One fold per turn sits at the top of the turn, and old chats get the new layout too.
- Typing a message while an element waits answers it with your text.
- Only Stop, close, restart or a model/mode switch cancels a waiting element; reloads don't.
- Claude's own questions are drawn with the same choice component.

- The first set is 5 show and 3 act elements. More can follow.
- Images come only from the project folder, the uploads folder or inline `data:` images up to 2 MB. Web images stay links.
- Show tools return "Shown to the user." at once. Act tools wait, with no time limit, until answered, cancelled or the chat stops.
- The UI tools go wherever Homebot's tool server already goes, and never ask for permission.
- Charts may use Recharts if the shadcn chart component needs it. That's the only possible new dependency, and only with a size check.

## Change, 2026-12-16 (owner): act elements don't make the tool wait

The owner replaced the wait-and-answer design for `ask_choice`, `ask_confirm` and `ask_form`. The new rule:

- **The tool doesn't wait.** An act tool checks its data and returns right away. The model is told the element is shown, that the user's answer arrives as their next message, and that it should end its turn now.
- **The element stays open** until the user sends any message in that chat.
- **Tapping or submitting sends the answer as a normal user message**, e.g. "GitHub", or one line per form field. It shows as the user's bubble and starts the model's next turn, the same as typing it.
- **Any other message closes the element.** An element followed by a later user message is closed: it shows "Answered: ‹answer›" when that message came from the element, otherwise "Not answered". A reload shows the same state, worked out from the stored chat.
- **Nothing to cancel.** The `ui` hub ask kind, the long-poll wait for UI tools and the "The user did not answer." result are no longer needed for act tools. Stop, restart and model switches don't affect an open element. The long-poll and timeout fixes for `terminal_run` with `ask: true` stay.
- **Unchanged:**
  - Claude's own `AskUserQuestion` still works as a waiting ask, drawn with the same `ChoiceAsk`.
  - The answer is still checked against the element's options and fields before it is sent.
  - The anti-goal holds: an element never answers by itself, and answers at most once.

This replaces the "Act tools" bullets under Design, the "Typing instead of tapping" and "Timeouts" constraints as they apply to act tools, and the "An act element answers itself" anti-goal's cancel paths.
