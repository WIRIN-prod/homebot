# Factory line: a model per step, work sent back, and a workflow chat

Date: 2026-12-17. Status: approaches picked by the owner; this document waits for approval. Nothing is built.
Builds on `2026-12-17-board-and-memory-editing-design.md`.

## Why

The owner wants the Board to work like a real software factory: each stage done by the model that suits it, and work that
fails review going back to the builder. Setting a workflow up should not mean typing model and skill names from memory, when
Homebot already knows them: you pick them, or tell an LLM what you want.

## Decisions (owner)

- Plan on Opus, build on Sonnet, review and verify on Haiku.
- When review finds something, it goes back to the builder, so Sonnet fixes it. The reviewer does not.
- Workflows are configured in a chat with an LLM, and with the details Homebot already has instead of plain text.
- Approach A for both parts (below).

## Approaches

Sending work back:
- **A. A setting on a step, run by Homebot (picked).** Prefect sees the reviewing step as still waiting, so its flow stays as it is.
- B. Rounds written out as steps (Review, Fix, Review 2, ...). Long workflows, and unused rounds still need skipping.
- C. Loops in the Prefect flow. Rewrites what runs every ticket, with nothing more to see for it.

Configuring by chat:
- **A. Homebot's normal chat beside the graph, with workflow tools (picked).** It can ask, remember and be corrected.
- B. A one-shot "describe the change" box. Less work, but no conversation.

## 1. The default workflow

    Plan ──► Implement ──► Review ──► Publish
    opus     sonnet  ◄┄┄┄  haiku      haiku
                up to 3 times, then Needs you

- The short names (`opus`, `sonnet`, `haiku`) are stored, so a step follows the newest model of that name. Effort stays at the default.
- Review's instructions change: read the diff against the plan, run the tests, try the feature, change no code, and report either
  that it is ready or exactly what must change. This is an instruction, not a lock: Review needs to run commands, so it stays in Auto mode.
- A saved "Software factory" that was never edited is replaced. An edited one is left alone. A ticket that has already started keeps
  the workflow it started with.

## 2. Sending work back

- A step has a new setting, **Sends work back to**: none, or one of the steps before it. The graph draws it as a dashed arrow.
- `ticket_report` gets `changes: true`: "this needs changes; notes say which". It is refused on a step that sends work nowhere.
  `failed: true` keeps its meaning: the step itself could not be done.
- What happens then:
  1. A fresh chat opens with the builder step's agent, model, permissions and skills. It gets the plan, the ticket and the findings.
     It is one chat for the whole branch, also when the builder normally has one per sub-ticket, since findings often cross them.
  2. When it reports, a fresh chat of the reviewing step checks again, given the earlier findings and what the builder says it did.
  3. Three rounds of fixes at most. If the check after the third still wants changes, the step fails: the card goes to Needs you with the
     findings. Continue starts a new set of rounds, with your note.
- The card sits in the builder's column during a fix, and that column's limit applies. Its line says "Implement: fixing, round 2 of 3".
- The ticket shows each round: what was found, what was fixed, and links to both chats.
- Stop, the one nudge for a missing report, and carrying on after a service restart work during a fix as in any other step.
- Steps between the builder and the reviewer are not run again. The default workflow has none.

## 3. Pickers in the step form

- **Model** and **Effort**: menus from the catalog the chat box uses, for the step's agent. Effort offers only what that model supports.
- **Skills**: a searchable list of what the agent offers; chosen ones show as removable chips.
- A saved value that is no longer offered stays, marked "not available now". It is never dropped silently.
- If the catalog cannot be read, the form says so and keeps the saved values.

## 4. The workflow chat

    ┌ Workflows ─ Software factory ▾ ──────────── Save ┐
    │ Plan ─► Implement ─► Review    │ You: add a       │
    │            ◄┄┄┄┄┄┄┄┄┄┘         │ security check   │
    │ ● draft: 1 step added  [Undo]  │ after review     │
    │ [ step form ]                  │ AI: Added it...  │
    └────────────────────────────────┴──────────────────┘

- On a phone, the same two parts are tabs: **Graph** and **Chat**.
- It is the existing chat, so streaming, the model menu and the question cards work. It starts on your default model.
- One chat per workflow, kept out of the chat lists, History and search as step chats are. **New chat** starts over.
- Three tools, usable only in these chats:
  - `workflow_get`: the draft as it is now, including what you changed by hand.
  - `workflow_options`: the agents, models, effort levels, skills, permissions and columns that exist here.
  - `workflow_propose`: the whole changed workflow. It goes through the same checks as Save, plus that its models and skills exist, and
    a refusal says why so the AI can correct it.
- A proposal shows on the graph as a draft, with one line on what changed and **Undo**. **Only your Save keeps it.** No tool can save,
  remove a workflow, start a ticket or change the board.
- If you edit the draft by hand while the AI is working, its older proposal is refused and it has to read the draft again.

## Not doing

- Choosing the number of rounds per step (it is 3).
- The chat changing columns or ticket types.
- A cost display per step.
- Locking Review to read-only.

This would be a failure if a ticket could go round for ever, if the AI could change a saved workflow by itself, or if an edited workflow
were overwritten.

## Left to the builder

- How rounds are stored on a ticket, and how the draft is kept, so long as both survive a service restart.
- The exact wording of prompts and labels.
- Whether these chats can run read-only with the workflow tools allowed. If so, they do, since they have no reason to touch files.

## How it is checked

- Engine tests: sent back once then passes; three rounds then Needs you; Continue after that; stop and restart during a fix; a builder with
  sub-tickets; `changes` refused where it does not apply; the column limit during a fix.
- Upgrade tests: unedited replaced, edited left alone, started tickets unchanged.
- Tool tests: a bad proposal refused with a reason, a stale one refused, tools refused in other chats, nothing saved without Save.
- Browser test at desktop and phone size: pick a model, ask the chat for a change, see the draft, undo, save.
- One real small ticket through Opus, Sonnet and Haiku before it is called done.
- The guide's Board section is updated.
