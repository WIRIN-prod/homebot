<div align="center">

<img src="public/icon.svg" width="88" alt="Homebot logo">

# Homebot

**Your home server, as one app.**<br>
Files, AI agents, terminals and your own apps: in your browser, on your network, under your control.

[![Release](https://img.shields.io/github/v/release/WIRIN-prod/homebot?color=007acc)](https://github.com/WIRIN-prod/homebot/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-007acc)](LICENSE)
![Self-hosted](https://img.shields.io/badge/self--hosted-yes-2ea44f)
![Docker](https://img.shields.io/badge/docker-compose-2496ED?logo=docker&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-black?logo=next.js)

<img src="docs/screenshots/chat.png" alt="The Homebot workbench: a Claude chat tab asking to run npm test, with Allow and Deny" width="100%">

</div>

## What it does

|   |   |
|---|---|
| **Chat with your agents** | Claude Code, Codex and OpenCode in tabs, right beside your files. Approve commands with one tap. |
| **Browse everything** | Markdown, code, diagrams, PDFs and media, all rendered. Read-only, so nothing gets broken. |
| **Real terminals** | tmux sessions that keep running after you close the tab. It knows when an agent needs you. |
| **Your own web apps** | Describe one: an agent builds it, and Homebot runs it in a container of its own, at its own address, on a canvas you can read. |
| **Your own key** | No subscription needed: add a provider, a company gateway or a local model in Homebot, and chat through [OpenCode](docs/guide.md#opencode-your-own-key-or-model). |
| **Connectors** | MCP servers, skills and plugins, shared with your terminal setup, with search and whether each server is connected. |
| **Settings** | A page of its own for how Homebot is run. Every page has an address, and Back and reload keep your place. |
| **Graphs** | A ticket’s live view, the workflow editor and an app’s canvas zoom with the wheel, move by dragging and open in full view. |
| **On your phone** | Phone-friendly layout, a terminal key bar, and an Android app you build yourself. |

<img src="docs/screenshots/files.png" alt="A Markdown file with a diagram and table in one tab group, a live terminal in the other" width="100%">

<table>
<tr>
<td width="38%"><img src="docs/screenshots/phone.png" alt="Homebot chat on a phone"></td>
<td>

### Yours, all of it

- Runs on **your** machine, reached only from **your** network
- Uses the agent sign-ins you already have, or your own API key
- Your conversations stay on that machine
- For one person or a company: accounts, teams and roles, a workspace for each person, budgets and an audit log
- HTTPS everywhere, two-step sign-in

</td>
</tr>
</table>

## Install

You need a Linux server with Docker, Node.js and gVisor. Follow **[Install](docs/guide.md#install)** step by step: it covers a new company install, server size, mail, the first administrator, agent accounts, backups and the master key. Already running Homebot for yourself? See [Upgrade a one-person Homebot](docs/guide.md#upgrade-a-one-person-homebot). With no Claude or Codex sign-in, [add your own key](docs/guide.md#opencode-your-own-key-or-model).

> [!WARNING]
> Homebot gives its users shells and agents that run commands on your server, in a workspace each. Keep it on a trusted network and never expose it to the internet. What is and is not defended: [SECURITY.md](SECURITY.md).

<div align="center">

**[Guide](docs/guide.md)** · **[Releases](https://github.com/WIRIN-prod/homebot/releases)** · **[Android](android/README.md)** · **[tmuxlab](tmuxlab/)**

MIT © WIRIN-prod

</div>
