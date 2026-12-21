# Workbench redesign and Claude memory: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Homebot into a VS Code-style workbench (tabs, status bar, command palette, dense flat styling) and show Claude's auto memory per project, with auto memory confirmed on for Homebot chats.

**Architecture:** The two existing panes (files on the left, everything else on the right) become two tab groups. A small pure tab model in `lib/tabs.js` replaces the terminal-only tab list. The URL still names the active thing in each group, so deep links keep working. The agent service gains `GET /api/memory`, which reads `~/.claude/projects/<sanitized cwd>/memory/`. The re-skin is done with theme tokens in `app/globals.css` and component defaults.

**Tech stack:** Next.js (App Router, `'use client'` components), shadcn on Base UI, Tailwind 4, lucide-react, Node `node:test`, Playwright e2e on the staging stack (`test/stage.sh`), Claude Agent SDK 0.3.334.

**Spec:** `docs/superpowers/specs/2026-12-15-workbench-and-memory-design.md`

## Global constraints

- Breakpoint: workbench layout at ≥1000px. Below that (`NARROW = '(max-width: 999px)'` in `app/ui/shell.js`) the current phone flow stays: no tab strip, a slim status bar.
- URL params keep their meaning: `?path= ?file= ?term= ?s= ?chat= ?new= ?app=`, plus the new `?memory=<cwd>`. Opening any of them makes that thing the active tab in its group.
- Tabs: at most 12 per group, stored in localStorage `homebot-tabs`. Closing a tab never ends a session.
- Type: UI font `system-ui, -apple-system, "Segoe UI", Ubuntu, sans-serif`, base 13px, labels and status bar 11px, chat message text 14px. Mono stays Cascadia Code.
- Density: list rows 22px, controls 28–30px, tab strip 35px, status bar 22px, paddings 4–8px. Activity bar 48px.
- Surfaces are flat: 1px theme borders, shadows only on menus and dialogs, no nested cards.
- Keep the current VS Code-derived colour tokens (light and dark). Accent stays blue.
- No VS Code branding, logo or codicons. Use lucide icons.
- Terminal keys belong to the terminal. Ctrl+Shift+K opens the palette from inside it; Ctrl+K and `/` open it elsewhere.
- Memory is read-only, Claude only, and visible only through the signed-in agent API. It is never written to localStorage.
- No new dependencies. Remove `@fontsource-variable/source-sans-3`.

## Review focus

1. **Old or corrupt `homebot-tabs` in localStorage:** strings from the terminal-only era, `null`, or junk JSON must load as a valid tab list, not crash the shell (test in Task 3).
2. **A deep link to a chat or terminal that is already closed:** it shows the existing "That session is closed" state in a tab you can close. It must not be re-added on every reload (test in Task 3: `pruneTabs`).
3. **Odd memory folders:** a missing folder, non-`.md` files, symlinks pointing outside, a 5 MB file. Return only regular `.md` files, skip symlinks, and cut bodies at 256 KB (tests in Task 1).
4. **Memory asked for a folder Homebot doesn't know,** or one with `..` in it: refuse with 404 and the message "No project or chat uses that folder." (test in Task 1).
5. **Switching from wide to narrow** with tabs open: the active thing stays on screen, the tab strip hides, and the tab list survives the reload (e2e in Task 8).

---

### Task 1: Memory API in the agent service

**Files:**
- Create: `agents/memory.js`
- Modify: `agents/server.js` (add the route next to `/api/git`, around line 91)
- Test: `agents/test/memory.test.js`, `agents/test/server.test.js`

**Interfaces:**
- Produces: `memoryFolder(home: string, cwd: string) => string`, `readMemory(home: string, cwd: string) => Promise<{ folder: string, memories: Memory[], instructions: Instruction[] }>`
  - `Memory = { file: string, name: string, description: string, type: 'user'|'feedback'|'project'|'reference'|'', body: string, modified: number, cut: boolean }`
  - `Instruction = { label: 'Your CLAUDE.md'|'Project CLAUDE.md', path: string, body: string }`
- Produces: `GET /api/memory?cwd=<abs folder>` returns 200 with the `readMemory` result. It returns 404 with `{ error: 'No project or chat uses that folder.' }` unless `cwd` equals some `workspace.view().projects[].cwd` or `workspace.view().sessions[].cwd`.

- [ ] **Step 1: Write failing tests in `agents/test/memory.test.js`**

```js
test('memoryFolder sanitizes the cwd like Claude Code', () => {
  assert.equal(memoryFolder('/h', '/home/w1/homebot'), '/h/.claude/projects/-home-w1-homebot/memory');
  assert.equal(memoryFolder('/h', '/tmp/a b/it.s'), '/h/.claude/projects/-tmp-a-b-it-s/memory');
});
test('readMemory parses frontmatter, sorts newest first, ignores non-md, symlinks and cuts big files', async () => {
  // temp home with: user_role.md (frontmatter name/description/metadata.type=user),
  // notes.txt, link.md -> /etc/hostname (symlink), big.md (5 MB), MEMORY.md (index)
  const r = await readMemory(home, cwd);
  assert.deepEqual(r.memories.map((m) => m.file).sort(), ['MEMORY.md', 'big.md', 'user_role.md']);
  const role = r.memories.find((m) => m.file === 'user_role.md');
  assert.equal(role.type, 'user'); assert.equal(role.name, 'user-role'); assert.match(role.body, /^The user/);
  const big = r.memories.find((m) => m.file === 'big.md');
  assert.equal(big.cut, true); assert.ok(big.body.length <= 256 * 1024);
});
test('readMemory with no folder returns empty lists, not an error', async () => {
  assert.deepEqual((await readMemory(emptyHome, '/nowhere')).memories, []);
});
test('readMemory includes ~/.claude/CLAUDE.md and <cwd>/CLAUDE.md when present', async () => {
  const r = await readMemory(home, cwd);
  assert.deepEqual(r.instructions.map((i) => i.label), ['Your CLAUDE.md', 'Project CLAUDE.md']);
});
```

In `agents/test/server.test.js`, add:

```js
test('memory: only for folders a project or session uses', async () => {
  const { call, close } = await start();
  assert.equal((await call('/api/memory?cwd=' + encodeURIComponent('/etc'))).status, 404);
  assert.equal((await call('/api/memory?cwd=' + encodeURIComponent('/tmp/../etc'))).status, 404);
  await call('/api/projects', { projects: [{ id: 'p', label: 'P', cwd: os.tmpdir() }] });
  const ok = await call('/api/memory?cwd=' + encodeURIComponent(os.tmpdir()));
  assert.equal(ok.status, 200); assert.ok(Array.isArray(ok.body.memories));
  close();
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `cd agents && node --test test/memory.test.js test/server.test.js`
Expected: FAIL. `memory.js` doesn't exist, and the route returns 404 for the project folder.

- [ ] **Step 3: Implement `agents/memory.js`**

- Sanitize with `cwd.replace(/[^a-zA-Z0-9]/g, '-')`. Comment: `shortcut: Claude Code hashes paths over 200 chars; those folders won't be found, fix if anyone has one`.
- List with `fs.promises.readdir(folder, { withFileTypes: true })`. Keep `d.isFile() && d.name.endsWith('.md')`; Dirents report symlinks as non-files, so symlinks drop out. A missing folder (`ENOENT`) gives `[]`.
- Read at most 256 KB with `fs.promises.open` and `read`. Set `cut` when the file is larger.
- Frontmatter: if the text starts with `---\n`, take the lines up to the next `---`. Read the `name:` and `description:` lines, and `type:` either top-level or indented under `metadata:`. No YAML library.
- Sort by `mtimeMs`, newest first.

Add the route in `server.js`: compare the `cwd` query, after `path.resolve`, against the projects' and sessions' cwds from `workspace.view()`, then call `readMemory(os.homedir(), cwd)`. Let `createServer` accept an optional `home` for tests, defaulting to `os.homedir()`.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `cd agents && npm test`
Expected: all pass (100 existing tests plus the new ones).

- [ ] **Step 5: Commit**

```bash
git add agents/memory.js agents/server.js agents/test/memory.test.js agents/test/server.test.js
git commit -m "agents: read Claude's auto memory for a project (GET /api/memory)"
```

### Task 2: Auto memory on for Homebot's Claude chats

**Files:**
- Modify: `agents/claude.js:147` (`base(cwd)`)
- Test: `agents/test/claude.test.js` (create it if absent; follow the style of the other files in `agents/test/`)

**Interfaces:**
- Produces: `memorySettings(home: string) => {} | { autoMemoryEnabled: true }`, exported from `agents/claude.js`.

- [ ] **Step 1: Write failing tests**

```js
test('memorySettings turns auto memory on only when the user has not chosen', () => {
  assert.deepEqual(memorySettings(homeWith(null)), { autoMemoryEnabled: true });                 // no settings.json
  assert.deepEqual(memorySettings(homeWith({})), { autoMemoryEnabled: true });
  assert.deepEqual(memorySettings(homeWith({ autoMemoryEnabled: false })), {});
  assert.deepEqual(memorySettings(homeWith({ autoMemoryEnabled: true })), {});
  assert.deepEqual(memorySettings(homeWith('not json')), { autoMemoryEnabled: true });
});
```

- [ ] **Step 2: Run and confirm it fails**

Run: `cd agents && node --test test/claude.test.js`
Expected: FAIL, because `memorySettings` isn't exported.

- [ ] **Step 3: Implement it, and in `base(cwd)` add `settings: memorySettings(home)`**

Reading `~/.claude/settings.json` once per session start is enough. Don't cache it across sessions, so a change takes effect on the next chat.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `cd agents && npm test`. Expected: PASS.

- [ ] **Step 5: Live check, recorded in the commit message**

Restart the host service: `systemctl --user restart homebot-agents`. In live Homebot, open a Claude chat in a scratch project folder, for example `mkdir -p ~/memcheck`, then add it as a project. Send: "Remember that I prefer tabs over spaces in this project." Then run:

`ls ~/.claude/projects/-home-<user>-memcheck/memory/`

Expected: a `.md` file besides any `MEMORY.md`. If none appears, check the SDK version's handling of `settings`, fix it, and repeat. Then remove the scratch project and folder.

- [ ] **Step 6: Commit**

```bash
git add agents/claude.js agents/test/claude.test.js
git commit -m "agents: auto memory on for Claude chats unless the user turned it off

Checked live: a chat in ~/memcheck wrote <file> to its memory folder."
```

### Task 3: Tab model

**Files:**
- Create: `lib/tabs.js`
- Delete: `lib/terminal/tabs.js`. Move its cases from `test/agents.test.js` into the new test.
- Test: `test/tabs.test.js`

**Interfaces:**
- Produces, all pure:
  - `type Tab = { kind: 'path'|'file'|'term'|'s'|'chat'|'new'|'app'|'memory', id: string }`
  - `groupOf(kind) => 'files'|'side'` (`path` and `file` give `'files'`)
  - `activeTabs(route) => { files: Tab|null, side: Tab|null }`, using the route object from `readRoute()` in `shell.js`
  - `addTab(tabs: Tab[], tab: Tab) => Tab[]`: deduped by kind and id, appended, keeping the newest 12 per group
  - `closeTab(tabs: Tab[], tab: Tab, active: Tab|null) => { tabs: Tab[], next: Tab|null }`: `next` is the neighbour in the same group (the right one, else the left), or null; `active` is unchanged when you close a tab that isn't active
  - `loadTabs(raw: string|null) => Tab[]`: parses JSON; turns plain strings into `{kind:'term', id}`; drops anything malformed; returns `[]` on any error
  - `pruneTabs(tabs: Tab[], { terms: string[], chats: string[], loaded: boolean }, active) => Tab[]`: drops `term` tabs not in `terms` and `s` tabs not in `chats`, but only when `loaded`, and never the active ones
  - `routeOf(tab: Tab) => object`: the `navigate()` change that opens it, e.g. `{ s: id }`, `{ file: id }`, `{ path: id }`

- [ ] **Step 1: Write failing tests in `test/tabs.test.js`**

```js
test('loadTabs migrates terminal-era strings and survives junk', () => {
  assert.deepEqual(loadTabs('["a","b"]'), [{ kind: 'term', id: 'a' }, { kind: 'term', id: 'b' }]);
  for (const raw of [null, '', 'nope{', '42', '[{"kind":"evil","id":"x"}]']) assert.deepEqual(loadTabs(raw), []);
});
test('addTab dedupes and keeps 12 per group', () => {
  let t = []; for (let i = 0; i < 14; i++) t = addTab(t, { kind: 'term', id: String(i) });
  t = addTab(t, { kind: 'file', id: 'a.md' }); t = addTab(t, { kind: 'term', id: '13' });
  assert.equal(t.filter((x) => groupOf(x.kind) === 'side').length, 12);
  assert.equal(t.filter((x) => x.kind === 'file').length, 1);
});
test('closeTab picks the neighbour in the same group', () => {
  const t = [{ kind: 's', id: 'a' }, { kind: 'file', id: 'f' }, { kind: 'term', id: 'b' }, { kind: 's', id: 'c' }];
  assert.deepEqual(closeTab(t, t[2], t[2]).next, { kind: 's', id: 'c' });
  assert.deepEqual(closeTab(t, t[3], t[3]).next, { kind: 'term', id: 'b' });
  assert.deepEqual(closeTab(t, t[0], t[3]).next, t[3]);
});
test('pruneTabs drops closed sessions only once loaded, never the active one', () => {
  const t = [{ kind: 'term', id: 'gone' }, { kind: 's', id: 's_1' }, { kind: 'term', id: 'live' }];
  assert.equal(pruneTabs(t, { terms: [], chats: [], loaded: false }, null).length, 3);
  assert.deepEqual(pruneTabs(t, { terms: ['live'], chats: [], loaded: true }, t[1]).map((x) => x.id), ['s_1', 'live']);
});
test('activeTabs and routeOf round-trip', () => {
  const route = { path: null, file: 'a/b.md', term: '', s: 's_1', chat: '', app: '', new: '', memory: '' };
  const { files, side } = activeTabs(route);
  assert.deepEqual(files, { kind: 'file', id: 'a/b.md' }); assert.deepEqual(side, { kind: 's', id: 's_1' });
  assert.deepEqual(routeOf(side), { s: 's_1' });
  assert.deepEqual(activeTabs({ ...route, file: '', path: '' }).files, { kind: 'path', id: '' });
});
```

- [ ] **Step 2: Run and confirm it fails.** `node --test test/tabs.test.js`, which should fail with a missing module.
- [ ] **Step 3: Implement `lib/tabs.js`**, delete `lib/terminal/tabs.js`, and update the imports in `app/ui/shell.js` and `test/agents.test.js`.
- [ ] **Step 4: Run** `npm test` and expect everything to pass.
- [ ] **Step 5: Commit** with `git commit -m "Tab model for every kind of pane, migrating the terminal tab list"`

### Task 4: Re-skin tokens, type, density and logo

**Files:**
- Modify: `app/globals.css`. Remove the Source Sans import and the "step up from Tailwind's sizes" block at lines 11–18. Set `--font-sans` to the system UI stack and the base font size to 13px. Add `--row: 22px`, `--tabs: 35px`, `--status: 22px`. Add a `.chat-text` rule at 14px.
- Modify: `components/ui/button.js`, `input.js`, `select.js`, `sidebar.js`. Make the default size compact (h-7, which is 28px; the `sm` size h-6), with no shadow and 1px borders. `SidebarMenuButton` gets h-[22px] text-[13px] rounded-none.
- Modify: `app/ui/chat.js`. Wrap message bodies in `.chat-text`. Permission and question blocks become `border border-l-2 border-l-primary bg-transparent`, with no yellow fill.
- Modify: `package.json` to remove `@fontsource-variable/source-sans-3`.
- Modify: `public/icon.svg` to a flat mark: the same 4-square motif in white on a solid `#007acc` rounded square (rx 10), with no gradient.

- [ ] **Step 1:** Make the changes above.
- [ ] **Step 2:** Check `npm run build` succeeds and `npm test` passes.
- [ ] **Step 3:** Visual check on the staging stack: run `TMUXLAB_DIR=$PWD/tmuxlab test/stage.sh up`, then screenshot Home, a chat and a file at 1440×900, dark and light. Expect 13px UI text, 22px rows, no shadows on cards, and no yellow-filled blocks.
- [ ] **Step 4: Commit** with `git commit -m "Re-skin: system UI font at 13px, compact flat controls, flat blue logo"`

### Task 5: Workbench shell with tab strips, title bar and status bar

**Files:**
- Create: `app/ui/tab-strip.js` with `TabStrip({ tabs, active, title, icon, attention, onOpen, onClose })`. It renders a 35px strip: icon, title and close button. The active tab gets `border-t-2 border-t-primary`. A tab needing attention shows a dot in place of the close button until hovered. Middle-click closes; the strip scrolls sideways when it overflows.
- Create: `app/ui/status-bar.js` with `StatusBar({ connected, branch, provider, narrow, theme, onTheme, notify })`. A 22px bar at 11px. It shows a connection dot, then `⎇ branch` from `/agents/api/git?cwd=` for the active project, then a compact `UsageBar`, then the bell (from `notify`), then the theme toggle. When `narrow`, it shows only the dot and usage.
- Modify: `app/ui/usage.js`. Add a `compact` prop for a one-line "5h 32% · wk 15%" whose click opens the existing card.
- Modify: `app/ui/chat.js:343`. Remove `UsageBar` from the chat header, since usage now lives in the status bar.
- Modify: `app/ui/terminal-pane.js`. Remove its own session-tab strip (`tabs`, `onSwitch` and `onCloseTab` props) and keep the window tabs.
- Modify: `app/ui/shell.js`:
  - Replace the terminal-only `tabs` state with `Tab[]` from `loadTabs(localStorage.getItem('homebot-tabs'))`. Add the active tab of each group whenever the route changes, persist on change, and prune with `pruneTabs` when sessions or workspace refresh.
  - Add `memory` to `PANES`, `HOME`, `readRoute` and `toUrl`.
  - At ≥1000px, render a `TabStrip` above each group: files tabs above the files panel, side tabs above the side panel. Each group takes full width when the other has no active tab. Below 1000px, render no strips.
  - Alt+1..9 and Alt+[ / Alt+] step through **side** tabs of every kind, not only terminals.
  - Title bar: a 35px row above both groups holding a centred button "Search files, chats, commands" with a `Kbd` showing Ctrl K, which opens the `CommandDialog`.
  - Command palette: add a "Commands" group when the query is empty or matches a command's label: New chat, New terminal (opens `SessionDialog` new), Add project, Toggle panel (Task 7), Customize, Toggle theme, Show memory (Task 6).
  - Render `StatusBar` at the bottom of `SidebarInset`. `connected` is `workspace.loaded && !workspace.error`.

**Interfaces:**
- Consumes: everything in Task 3's `lib/tabs.js`.
- Produces: `openTab(tab: Tab)`, which calls `navigate(routeOf(tab))`, and `shutTab(tab: Tab)`, both inside `shell.js` for Tasks 6–7. Also the `homebot-tabs` format: a JSON array of `Tab`.

- [ ] **Step 1: Write the failing e2e** in `test/workbench-e2e.mjs`, following `test/nav-e2e.mjs`: sign in, create a project, a chat and a terminal through the API, then:
  - `?s=<id>` shows a tab named after the chat, with `aria-selected=true`
  - opening `?file=<readme>` adds a file tab, and the chat tab stays
  - reload: both tabs still exist
  - closing the chat tab with its × leaves `GET /agents/api/workspace` still listing the session
  - `?term=<closed name>` after the session is deleted: there's no tab for it after reload
  - the status bar shows "Connected" and a usage percentage
  - Ctrl+K opens the palette, and typing "theme" then Enter toggles `html.dark`
- [ ] **Step 2: Run it** with `node test/workbench-e2e.mjs` against the stage. Expected: FAIL.
- [ ] **Step 3: Implement** the files above.
- [ ] **Step 4: Run** `node test/workbench-e2e.mjs` and expect PASS. Then run every existing suite (`test/e2e.mjs`, `chat-e2e.mjs`, `nav-e2e.mjs`, `home-e2e.mjs`, `app-e2e.mjs`, `apps-e2e.mjs`, `html-e2e.mjs`) and update only selectors that moved: terminal tabs, usage in the chat header, "Hide usage". Expected: all PASS.
- [ ] **Step 5: Commit** with `git commit -m "Workbench: tabs in both groups, title bar search, status bar, palette commands"`

### Task 6: Memory tab

**Files:**
- Create: `app/ui/memory.js` with `MemoryPane({ cwd })`. It fetches `/agents/api/memory?cwd=` (through `agentApi` in `lib/chat.js` if it supports GET; otherwise `fetch` like the other GETs). It shows a header "Memory · <folder name>" with the folder path in muted mono, then groups in the order User, Feedback, Project, Reference, Other; each row shows the name and description. Selecting a row shows its body rendered with the Markdown renderer the files viewer uses. A "Cut at 256 KB" note appears when `cut` is set. Below the groups is an "Instructions" section listing the `CLAUDE.md` files. The empty state reads exactly "Claude hasn't saved anything for this project yet." Errors show the API's message.
- Modify: `app/ui/shell.js`. Render `MemoryPane` when `route.memory` is set; the tab title is `Memory · <basename>` with the `Brain` icon from lucide. "Show memory" in the palette uses the active chat's cwd, else the current folder's project cwd, else shows the toast "Open a project or chat first".
- Modify: `app/ui/projects.js`. Add a "Memory" item to the project ⋯ menu, which opens `{ memory: p.cwd }`.
- Modify: `app/ui/session-panel.js`. Add a "Memory" link opening `{ memory: session.cwd }`.

- [ ] **Step 1: Write the failing e2e** in `test/workbench-e2e.mjs`. Write `<stage HOME>/.claude/projects/<sanitized>/memory/user_role.md`, using the stage agent service's `HOME`. Then check:
  - `?memory=<project cwd>` lists "user-role" under User, and clicking it shows the body
  - `?memory=/etc` shows "No project or chat uses that folder."
  - for a project with no folder, the empty-state text appears
  - `localStorage` contains no memory body (`JSON.stringify(localStorage)` doesn't include the body text)
- [ ] **Step 2: Run** and confirm it fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the suite and expect PASS.
- [ ] **Step 5: Commit** with `git commit -m "Memory tab: Claude's saved memories and CLAUDE.md for a project"`

### Task 7: Side bar tree, waiting rows and the bottom panel

**Files:**
- Modify: `app/ui/side-bar.js`. Rail at 48px, icons only, a 2px left accent bar on the active item, the waiting badge kept.
- Modify: `app/ui/shell.js` `section()` and `place()`. Section headers are 11px semibold sentence case, rows 22px.
- Modify: `app/ui/projects.js`. "Waiting for you" becomes compact rows: an agent icon, a truncated title, then the request on a second line in mono at 12px, with inline `Allow` (primary, h-6), `Deny` (ghost, h-6) and a chevron that opens the chat. No yellow card.
- Modify: `app/ui/home.js`. Use plain headed lists, not padded blocks, matching the side bar density.
- Modify: `app/ui/shell.js`. Add the bottom panel: localStorage `homebot-panel` holds a terminal session name or `''`. Ctrl+` (when focus isn't inside an `.xterm`) toggles it, as do the status bar terminal icon and the palette's "Toggle panel". When opened with no session, it opens the first terminal session, or the `SessionDialog` new if there's none. The panel is a vertical `ResizablePanelGroup` under the editor groups, min 15% and default 30%, with its split remembered in `homebot-panel-size`. It isn't shown below 1000px.

- [ ] **Step 1: Write the failing e2e** in `test/workbench-e2e.mjs`:
  - the "Waiting for you" row for a pending `run` ask has `Allow` and `Deny` buttons whose height is ≤ 24px
  - Ctrl+` shows `.xterm` in a panel below the active tab, and Ctrl+` again hides it
  - typing in the panel terminal (`echo hi-$((40+2))`) shows `hi-42`
- [ ] **Step 2: Run** and confirm it fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** all e2e suites and expect PASS.
- [ ] **Step 5: Commit** with `git commit -m "Side bar as a tree, compact waiting rows, bottom terminal panel"`

### Task 8: Phone check, README and screenshots

**Files:**
- Modify: `README.md`. Remove the emoji from headings and table labels, keep the structure, and point to the new screenshots.
- Replace: `docs/screenshots/chat.png`, `files.png`, `phone.png`. Retake them with `/tmp/shots/tour.mjs` from 2026-12-15 (rewrite it if it's gone: stage up, a demo project, a chat with the `many` and `run` prompts, a file and terminal split, and a 390×844 phone). Keep the neutral prompt and the "Opus 5.5" label swap.
- Test: `test/workbench-e2e.mjs`.

- [ ] **Step 1: Write the failing e2e:** open tabs at 1440px, then resize to 390px. The tab strip is hidden, the active chat is still visible, the status bar shows only the dot and usage, and after reloading at 1440px the tabs are back.
- [ ] **Step 2: Run, implement any fix, run again** and expect PASS. Also check phone screenshots of Home, a chat, a terminal with the key bar, and the side bar sheet for nothing clipped.
- [ ] **Step 3:** Retake the screenshots and update the README. Check the images for anything personal: user or host names, real paths outside `/tmp/homebot-stage`.
- [ ] **Step 4:** Run `npm test`, `cd agents && npm test` and all e2e suites. Expected: all PASS. Then tear down the stage with `test/stage.sh down`.
- [ ] **Step 5: Commit** with `git commit -m "README: plain headings and new workbench screenshots"`

### Task 9: One motion style (added 2026-12-15 at the owner's request)

The owner sees different transitions on different screens on the phone. Today:
- Sheet: 150/200ms slide plus fade, ease-in-out.
- Side bar: 200ms ease-linear.
- Dialogs, menus, selects and tooltips: fade, zoom-95 and sometimes a slide, at 100ms.
- Phone page changes: none.

**Files:**
- Modify: `app/globals.css`. Add `--motion: 150ms` and `--ease: cubic-bezier(0.2, 0, 0, 1)` (ease-out). Add a `.page-in` keyframe that fades opacity from 0 to 1 over `--motion`. Add `@media (prefers-reduced-motion: reduce) { *, ::before, ::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; } }`.
- Modify: `components/ui/dialog.jsx`, `alert-dialog.jsx`, `dropdown-menu.jsx`, `select.jsx`, `tooltip.jsx`. Remove the `zoom-*` and `slide-in-from-*` classes and keep `fade-in-0` / `fade-out-0`, with `duration-150` and the shared easing.
- Modify: `components/ui/sheet.jsx`, `sidebar.jsx`. Keep the slide from the edge, but use `duration-150` and the shared easing; drop `ease-linear` and `ease-in-out`.
- Modify: `app/ui/shell.js`. Below 1000px, give the element that holds the current page (files, or the side pane) a `key` per active route item and the `page-in` class, so every page change uses the same fade. Nothing animates at ≥1000px; tab switches stay instant, like VS Code.
- Test: `test/workbench-e2e.mjs`.

- [ ] **Step 1: Write the failing e2e.** At 390px, open a chat, then a file, then a terminal. After each change, the visible page element's computed `animation-name` is the `page-in` keyframe and its `animation-duration` is `0.15s`. With `reducedMotion: 'reduce'` in the browser context, `animation-duration` is at most `0.01ms`. Opening a dialog (e.g. New terminal) gives an element whose class list contains no `zoom-` or `slide-in-from-` classes.
- [ ] **Step 2: Run it and confirm it fails.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all e2e suites, `npm test` and `npm run build`. Expected: PASS.**
- [ ] **Step 5: Commit** with `git commit -m "One motion style: 150ms ease-out fades, edge slides for sheets, reduced motion respected"`
