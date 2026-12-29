# Homebot: apps on people's computers, one central server

**Status: draft of 29 December 2026, waiting for the owner's approval.** It changes `2026-12-28-seven-services-design.md`; whatever is not mentioned here stays as written there. No code or server is changed by it.

Marked **(my call)**: decided by the writer and open to correction. Marked **(trial)**: must be proven first.

## 1. Why it changes

With everything on one server, a company with 500 people pays for all their agents, builds and tests in one place. An idle sandbox is cheap (about 175 MB); work is not: one build of Homebot takes 2 to 3 GB, so 100 people building at once need 200 to 300 GB. Their own computers already have that.

## 2. The parts

The name stays Homebot (owner's decision, 29 December 2026).

| Part | What it is | Where the work runs | Where it is kept |
|---|---|---|---|
| **Files** | A project's files | The person's computer | The Git host; the server holds a copy to show |
| **Chat** | One chat, open in both the app and the web | In the app: the person's computer, with files. On the web: the server, without files | **Every chat on the server**, for audit and use from anywhere |
| **Forge** (was Board) | Tickets, pipelines, reviews | The server, each step in a sandbox | The server |
| **Flow** (was Apps) | Apps, schedules, webhooks | The server, each run in a sandbox | The server |

| Program | Built with | Role |
|---|---|---|
| **App** | Rust with Tauri, showing the Next.js pages | Runs chats, files and terminals on Linux, Mac and Windows |
| **Web** | The same Next.js pages | Everything the app shows; its chats run on the server and have no project files |
| **Server** | Python 3.14 | People, history, Forge, Flow, keys, limits, audit |

The pages are built once, as files without a Node server of their own **(my call)**, so app and web cannot drift apart.

```mermaid
flowchart TB
  subgraph PC["A person's computer: the app"]
    UI[Pages] --> R[Runner core in Rust]
    R --> A[Claude, Codex, OpenCode] --> P[(Project folders, one fence each)]
  end
  Web([Web and phone]) --> S
  S --> WC[Web chat in Python: no files, no sandbox] --> G
  R -- "one line, opened by the app" --> S
  subgraph Server
    S[Core and Agents] --> Forge
    S --> Flow
    Forge --> Q[Runner: two separate queues]
    Flow --> Q
    Q --> K1[Forge sandboxes]
    Q --> K2[Flow sandboxes]
    G[Gateway and Vault]
  end
  A -- "company key: through the proxy" --> G
  K1 --> G
  K2 --> G
  G --> M([Models])
  A -. "own sign-in: direct" .-> M
  P <-- "Git" --> H([Git host])
  K1 <--> G
  G <--> H
```

## 3. What passes between app and server

One rule: **each thing has one owner.** The server owns what is shared, the app owns what is on the computer. Neither changes the other's data; they send messages.

| Server to app | App to server |
|---|---|
| Projects the person may use, and their Git address | Which projects are here, and that the app is online |
| What was said on the web since the app last had the chat; messages sent to a running agent | Every message, reply, step, command and its output, question and answer |
| Answers to questions, and "stop" | Status, cost, branch and commit |
| Rules, skills, agent settings | |
| Development `.env` values when a project starts, held in memory | Files or a terminal not yet in Git, only while someone with access has them open |

| Never leaves the computer | Never leaves the server |
|---|---|
| The person's Claude or Codex sign-in | Company model keys |
| Personal keys, and files outside the project | Secrets of live apps |

- **The line** is one WebSocket over HTTPS, always opened by the app. Messages are numbered and written down before sending; commands carry an id. The trials showed that nothing is lost or doubled after a cut.
- **Joining:** the person signs in once in the browser; that computer gets a key of its own. An administrator can cut it off.
- **Offline:** an agent on the person's own sign-in goes on, and its messages follow later. Work on a company key waits.
- The app removes secret values it knows from what it sends. It cannot know all of them.

## 4. Chat: one chat, two places

As with Claude's chat and Claude Code, except that it is the **same** chat. It can be opened in both; what it can do depends on where it is open. (Owner's decision.)

| | In the app | On the web and phone |
|---|---|---|
| Who answers | Claude Code, Codex or OpenCode on the computer | A chat agent in Python on the server |
| Project files, terminal, Git | Yes | No |
| Questions, planning, uploaded files, web search, company connectors | Yes | Yes |
| Start a Forge ticket, run a Flow, see results | Yes | Yes |
| Paid by | Company key, or own sign-in | A key only: company key, or an API key |
| Needs the computer to be on | Yes | No |

- **The server's history is the chat.** Each side adds to it in one common form. When a chat goes on in the app, the agent there is first given what was said on the web since; the other way round, the web chat gets the text, the steps and their results.
- **One place answers at a time.** While an agent works in the app, the web shows it live and can answer its questions, send it a message or stop it.
- Asked on the web for something that needs files, the chat says so and offers two buttons: go on in the app, or make it a Forge ticket.
- **Web chats need no sandbox**, as they run no commands. So they cost the server little; most of the work is at the model provider. Spending limits hold for them. How many fit is measured. **(trial)**
- **A Claude or Codex subscription cannot be used for web chats.** It belongs to the providers' own programs, and products may not route requests through it. Someone who has only a subscription can still use the web to steer the app while their computer is on.

### Stored on the server

All chats are stored on the server. How that happens depends on who pays:

| | Company key | A person's own sign-in |
|---|---|---|
| Model requests | Through the server's proxy, which adds the key, counts cost and holds limits | Straight to Claude or OpenAI |
| Record on the server | The proxy's record and the app's messages | The app's messages: the same full chat |
| Can someone get around it | No | Yes, by changing the app |

**Why own sign-ins do not go through the proxy:** Anthropic forbids products to "intermediate Claude.ai credentials or session tokens", and a proxy would see that token on every request. Claude Code can technically do it, and Anthropic describes it for a company's own gateway. Whether our product may is a question for Anthropic; until then it stays direct. **A company that needs a record nobody can avoid must use company keys**, and can switch own sign-ins off.

- People see in the app that their chats are stored, and administrators see who read them. How long they are kept is a setting.
- Anthropic also asks that Claude Code is installed unchanged, that its own sign-in methods are not blocked, and that its commercial terms are accepted to offer it in a product. **Switching own sign-ins off in our product must be cleared with them first.**

## 5. Files, kept in step with Git

- The app saves work in progress to a branch of its own for each person and computer: after each agent reply, and every few minutes when something changed. It does not touch the person's own branch, commits or staging. **(my call)**
- Web and phone show that copy, with its age. Changes are made by asking the agent, or by editing while the app is online.
- Another computer continues from that branch. Two computers never write to the same one.
- Files ignored by Git are not synced, so `.env` stays out. The app looks for keys before it sends and stops if it finds one.
- Every project needs a Git host. For a homelab without one, the server can hold the repository itself. **(my call)**

## 6. Keeping projects apart on a computer

No virtual machine, only a fence for each project, made by the operating system. Tried here on Linux: writing to, deleting in and reading another project were refused, also through a link or a second program; Git and Node worked; starting took 0.01 to 0.02 s.

- An agent writes only in its own project. It cannot read other projects or personal keys.
- Each ticket or chat can have a worktree; each project has its own ports and variables.
- **Docker is a way around the fence**, so it is off and can be switched on for a project.
- Memory limits stay, so one build does not freeze the computer.
- Linux has Landlock and bubblewrap, Mac has Seatbelt, Windows a separate user. Anthropic's open source `sandbox-runtime` covers all three, but is a beta. **(trial, above all on Windows)**
- What is left: an agent can use the internet, and the fence is not a wall against an attack on the system.

## 7. Forge and Flow on the server

- Each Forge step and each Flow run works in a sandbox of its own: **Kata** in its Rust version, tested with Docker 29.
- **Two separate limits.** Neither can take the other's places.

| Limit | Homelab at first | Enterprise at first | Beyond it |
|---|---|---|---|
| Forge steps at the same time | 2 | 20 | Wait in line, with their place shown |
| Flow runs at the same time | 4 | 40 | Wait in line |
| Of these, for one person | All | 3 of each | Their own next ones wait; others go first |
| Apps that stay open for visitors | 5 | 50 | Publishing asks to stop one first |

The numbers are examples to be set by the administrator. **Open apps have a limit of their own (my call)**: they never end, so inside the Flow limit they would block every schedule.

- A step that waits for a person gives its place back.
- At setup the server works out how many fit its memory, and warns if the limits are higher.
- More machines can be added to the server for Forge and Flow. A person's computer is never used for them.
- **Forge needs a key that belongs to the company**, as no single person is behind a step. A homelab owner can run it on their own sign-in inside their server's sandbox.

## 8. The server in Python

The seven services stay; two get new names.

| Service | For |
|---|---|
| Core | People, permissions, projects, chat history, audit |
| Agents | The lines to apps and sandboxes |
| Forge | Tickets and pipelines |
| Flow: apps, and Flow: runs | As Apps and Workflows before; Prefect behind it, also Python |
| Runner | Starts sandboxes, holds both limits |
| Gateway and Vault | Model proxy, secrets, way out |

- FastAPI with Pydantic, Postgres with hand-written SQL. Each service's OpenAPI file gives the types for the pages and for Rust, so the three languages cannot disagree unnoticed.
- **Everything on the server is Python (owner's decision)**, for its support of AI frameworks: also the web chat and the program in the Forge and Flow sandboxes.
- **Pydantic AI** for the web chat and for steps that are not Claude Code, Codex or OpenCode **(my call)**: MIT, works with every provider, and has its own connection to Prefect, which Flow uses. LangGraph is the alternative, heavier for what is needed here.
- In the sandboxes, Claude runs through Anthropic's own Python kit, Codex and OpenCode through their interfaces.
- **The app is Rust.** It has adapters of its own for the three agents. One shared set of recorded conversations tests both sides, so they do not drift apart.
- The app speaks to the unchanged programs. Support in Rust, checked on 29 December 2026:

| Agent | Official for Rust | What the app uses **(my call)** |
|---|---|---|
| Codex | Written in Rust, open source. Its Rust client is not published as a package of its own, but `codex app-server` hands out its exact message formats | Types made from those formats |
| OpenCode | No Rust kit, but its makers are building their own Rust client on the same HTTP interface, not released yet; it is an HTTP server with an OpenAPI description | Types made from that description |
| Claude Code | **None.** The Agent SDK is for Python and TypeScript. Anthropic's Rust kit (beta) is for the model interface, not for Claude Code | Claude Code's JSON stream, through the community crate `claude-codes` (Apache 2.0) |

- `claude-codes` is tested against Claude Code 2.1.358, but nearly all of it is one person's work. The version is pinned, and we can take the code over if it stops. Questions, approvals and resuming must be proven with it. **(trial)**
- Way back if that fails: the Agent Client Protocol has an official Rust crate and one language for all three, but its Claude and Codex adapters need Node beside the app.

**The price:** about 21,000 lines of JavaScript in the present service are written again in Python and Rust. Its 100 or so test files stay useful as the list of what must work. The pages are largely kept.

## 9. Installing

| | Homelab | Enterprise |
|---|---|---|
| Server | One Docker Compose command | One Helm chart |
| Needs | Virtualization for Kata, as Forge and Flow run there | Nodes that can run Kata |
| People | Download the app, enter the server's address, sign in | The same, or handed out by the company |

- Without virtualization: gVisor with a lasting warning, refused at the strict level. **(my call, still to be confirmed)**
- The app updates itself, signed. The server works with the app's release before and after its own.

## 10. Building it

| Stage | Result that can be used |
|---|---|
| **0. Trials** | The list below |
| **1. App and server** | Sign in, one project, one chat on the computer, stored on the server, going on in the web and back |
| **2. Files** | Sync through Git, a second computer, the fence on all three systems |
| **3. Forge** | Tickets in Kata sandboxes, with their limit |
| **4. Flow** | Apps, schedules, webhooks, with theirs |
| **5. Enterprise** | Helm, company login, several copies |
| **6. Switch** | Import from Homebot, a week side by side |

**Trials**

1. The three agents driven from Rust: messages, questions, approvals, resuming.
2. The fence on Mac and Windows.
3. Work-in-progress branches with large projects and without touching the person's own Git state.
4. Claude and Codex through the proxy with a company key.
5. The Forge and Flow limits under load, with a restart in the middle.
6. One chat going from app to web and back with each of the three agents, without losing the thread.
7. How many web chats one server holds.
8. A question to Anthropic and OpenAI on own sign-ins in this product.

## 11. Open

1. gVisor where there is no virtualization, or Kata only (section 9).

## 12. Sources

[Claude Code: legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) ·
[Claude Code: gateways](https://code.claude.com/docs/en/llm-gateway) ·
[Codex app-server](https://developers.openai.com/codex/app-server) ·
[sandbox-runtime](https://github.com/anthropics/sandbox-runtime) ·
[Tauri](https://github.com/tauri-apps/tauri) ·
[Agent Client Protocol for Rust](https://github.com/agentclientprotocol/rust-sdk) ·
[claude-codes](https://github.com/meawoppl/rust-code-agent-sdks) ·
[Anthropic's Rust kit](https://github.com/anthropics/anthropic-sdk-rust).
Kata and gVisor figures: `2026-12-28-sandbox-options.md`.
