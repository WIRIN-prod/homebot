// Workflows being changed: one draft for each, shared by the editor and the chat beside it. The chat's tools read the draft and propose
// changes to it. Nothing here writes a workflow: only Save, which the person presses, does (tasks.saveWorkflow).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fail, MODES, modeFits } from './check.js';
import { claudeMcpNames } from './config.js';
import { startAgent, STEP_SETUP } from '../lib/chat.js';
import { SET_UP } from './setup-text.js';
import { checkWorkflow, CLAUDE_TOOLS, OPENCODE_TOOLS, order, SETUP, STEP_ID } from './tasks.js';

const KEPT = 60; // drafts; the ones untouched longest go first
const BLANK = { provider: 'claude', model: '', effort: '', mode: 'auto', skills: [], prompt: '', column: '', gate: false, each: false, questions: false, back: '' };
// the advanced settings of a step, for the chat; all optional, and a step without them runs as it always did
export const SETUP_HELP = {
  system: 'extra instructions added to the agent\'s system prompt (up to 4,000 characters)',
  allow: 'tools it may use without asking: names from tools, mcp__<server> or mcp__<server>__<tool>, or narrowed as Bash(npm test:*); OpenCode uses its own names, narrowed as shell(npm test *)',
  block: 'tools it may not use, same names; Homebot\'s own tools and ToolSearch cannot be blocked',
  mcp: 'only these MCP servers, by name from mcp; leave out (or null) for all of the user\'s, [] for none besides Homebot\'s; Claude only',
  agents: 'subagents it may hand work to: up to 8 of { name (lowercase-dashes), description, prompt, tools: [], model: one of subagentModels or "" }; Claude only',
  turns: 'a limit on its turns, 1 to 500; leave out for none; Claude only',
  ownSettings: 'false to leave out the user\'s own settings and hooks (the project\'s still load); leave out to load them; Claude only',
};
// the tools a step of each agent may name
const TOOLS = { claude: CLAUDE_TOOLS, opencode: OPENCODE_TOOLS };
export const MODE_HELP = { ask: 'asks before acting', edits: 'may edit files, asks for the rest', read: 'reads and plans only', auto: 'works by itself (Claude and OpenCode; nothing checks what OpenCode runs); what Claude steps nobody watches need' };

// new steps have no place yet: lay the graph out again, each step one column after what it waits for
function place(wf) {
  const depth = new Map(), rows = new Map();
  for (const { id, after } of order(wf)) depth.set(id, Math.max(-1, ...after.map((a) => depth.get(a))) + 1);
  return { ...wf, nodes: wf.nodes.map((n) => { const d = depth.get(n.id), row = rows.get(d) || 0; rows.set(d, row + 1); return { ...n, x: d * 260, y: row * 110 }; }) };
}

// what is different, in a few words
export function changed(a, b) {
  const was = new Map((a?.nodes || []).map((n) => [n.id, n])), now = new Map(b.nodes.map((n) => [n.id, n]));
  const sorted = (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v);
  const plain = ({ x, y, ...n }) => JSON.stringify(n, sorted); // every level: a subagent's tools count too
  const names = (list) => list.map((n) => n.name).join(', ');
  const added = b.nodes.filter((n) => !was.has(n.id)), gone = [...was.values()].filter((n) => !now.has(n.id)), edited = b.nodes.filter((n) => was.has(n.id) && plain(n) !== plain({ ...BLANK, ...was.get(n.id) }));
  // links between steps that are on both sides: a new or removed step's own links are said by its name
  const links = (w) => JSON.stringify((w?.edges || []).filter((e) => was.has(e.from) && was.has(e.to) && now.has(e.from) && now.has(e.to)).map((e) => `${e.from}>${e.to}`).sort());
  return [added.length && `added ${names(added)}`, gone.length && `removed ${names(gone)}`, edited.length && `changed ${names(edited)}`,
    a?.name !== b.name && 'renamed it', (a?.worktree !== false) !== b.worktree && 'changed the worktree setting', links(a) !== links(b) && 'changed the order'].filter(Boolean).join(', ') || 'no change';
}

export function createDrafts({ workspace, hub, tasks, home = os.homedir(), file = path.join(os.homedir(), '.config', 'homebot', 'workflow-drafts.json'), initial = null, keep = null,
  helpers = { agent: () => (hub.providers.includes('claude') ? 'claude' : ''), ready: () => hub.providers } }) {
  // { drafts: { [key]: { rev, at, workflow?, undo?, note?, session?, chats? } } }. A draft is one person's, of one board:
  // the key is the workflow's id for the owner on their own board, else `person|board|id` (workspace.personKey, boardOf)
  let state = initial;
  if (!state) try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`${file} is damaged. Fix or move it; it will not be overwritten.`);
    state = { drafts: {} };
  }
  const writeFile = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };
  const save = () => {
    // the newest are kept for each person on each board, so one's drafts drop nobody else's
    const seen = new Map();
    for (const [id, d] of Object.entries(state.drafts).sort(([, a], [, b]) => b.at - a.at)) {
      const of = partsOf(id).slice(0, 2).join('|'), n = (seen.get(of) || 0) + 1;
      seen.set(of, n);
      if (n > KEPT) { close(d); delete state.drafts[id]; }
    }
    if (keep) keep(state, writeFile); else writeFile();
  };
  const NOBODY = { user: '', scope: '' };
  // the id the caller named, checked before it is made part of a key
  const keyOf = (id, { user, scope } = NOBODY) => {
    if (typeof id !== 'string' || !STEP_ID.test(id)) throw fail(400, 'No such workflow.');
    return user || scope ? `${user}|${scope}|${id}` : id;
  };
  const partsOf = (key) => (key.includes('|') ? key.split('|') : ['', '', key]);
  const saved = (key) => { const [, scope, id] = partsOf(key); return tasks.boardView(scope).workflows.find((w) => w.id === id); };
  const sessionOf = (d) => workspace.view().sessions.find((s) => s.id === d?.session);
  const close = (d) => { if (sessionOf(d)) workspace.closeSession(d.session); };
  const past = (d) => [...(d.chats || []), ...(sessionOf(d)?.chat ? [sessionOf(d).chat] : [])].slice(-50);
  const at = (key) => {
    const id = typeof key === 'string' ? partsOf(key)[2] : '';
    if (!STEP_ID.test(id)) throw fail(400, 'No such workflow.');
    return (Object.hasOwn(state.drafts, key) && state.drafts[key]) || { rev: 0, at: 0 };
  };
  // every change to a draft goes through here, so `rev` tells the editor and the chat when theirs is an old one
  const put = (key, more) => { const d = { ...at(key), note: '', undo: null, ...more, rev: at(key).rev + 1, at: Date.now() }; state.drafts[key] = d; save(); return d; };
  const fresh = (d, rev) => { if (rev !== d.rev) throw fail(409, 'The draft changed in the meantime.'); };

  const api = {
    // `whose`: { user, scope }, the person asking and the board the workflow is on
    view(id, whose) {
      const key = keyOf(id, whose), d = at(key);
      return { id, rev: d.rev, workflow: d.workflow || null, note: d.note || '', canUndo: !!d.undo, session: sessionOf(d)?.id || '' };
    },
    // what you changed by hand; it may be half done, so it is only checked when you save it
    edit(id, { workflow, rev }, whose) {
      const key = keyOf(id, whose), d = at(key);
      fresh(d, rev);
      if (workflow?.id !== id || !Array.isArray(workflow.nodes) || !Array.isArray(workflow.edges) || JSON.stringify(workflow).length > 300_000) throw fail(400, 'Bad workflow.');
      put(key, { workflow });
      return api.view(id, whose);
    },
    undo(id, whose) {
      const key = keyOf(id, whose), d = at(key);
      if (!d.undo) throw fail(409, 'There is nothing to undo.');
      put(key, { workflow: d.undo });
      return api.view(id, whose);
    },
    // back to what is saved, or just saved
    drop(id, whose) { const key = keyOf(id, whose); if (at(key).workflow) put(key, { workflow: null }); return api.view(id, whose); },
    // every draft of a deleted person or team
    purge(id) {
      for (const [key, d] of Object.entries(state.drafts)) if (partsOf(key).slice(0, 2).includes(id)) { close(d); delete state.drafts[key]; }
      save();
    },
    // the workflow was removed, for everybody's draft of it; which chats were about it is kept, so they stay out of the chat history
    forget(id, scope = '') {
      for (const [key, d] of Object.entries(state.drafts)) {
        const [, on, of] = partsOf(key);
        if (on !== scope || of !== id) continue;
        const chats = past(d); close(d); if (d.at) { state.drafts[key] = { rev: d.rev + 1, at: Date.now(), chats }; save(); }
      }
    },
    // the chat beside the editor: the one it has, or a new one
    chat(id, { again = false } = {}, whose) {
      const key = keyOf(id, whose), d = at(key), open = sessionOf(d), wf = d.workflow || saved(key);
      if (open && !again) return open;
      if (!wf) throw fail(404, 'No such workflow.');
      const provider = helpers.agent();
      if (!provider) throw fail(400, `The workflow chat needs Claude or OpenCode. ${SET_UP}`);
      const chats = past(d);
      close(d);
      const session = workspace.createSession({ provider, cwd: home, name: `Workflow · ${wf.name || id}`, workflow: id });
      state.drafts[key] = { ...d, session: session.id, at: Date.now(), chats };
      save();
      return session;
    },
    owns: (chat) => Object.values(state.drafts).some((d) => d.chats?.includes(chat)) || !!workspace.sessionOf(chat)?.workflow,
    // what a step can be set to here, for the pickers and for the chat
    async options(scope = '') {
      const ready = helpers.ready();
      const about = (provider) => ({ setup: STEP_SETUP[provider], tools: TOOLS[provider] || [] });
      const agents = await Promise.all(hub.providers.map(async (provider) => {
        const modes = MODES.filter((m) => modeFits(provider, m));
        try {
          const c = await hub.catalog(provider, home);
          const skills = c.commands.filter((x) => /^[/$][\w:.-]{1,80}$/.test(x.name)).map((x) => ({ name: x.name.slice(1), description: (x.description || '').slice(0, 160) }));
          return { provider, setUp: ready.includes(provider), modes, ...about(provider), models: c.models.map(({ value, label, efforts }) => ({ value, label, efforts: efforts || [] })), skills };
        } catch (e) { return { provider, setUp: ready.includes(provider), modes, ...about(provider), models: [], skills: [], error: e.message }; }
      }));
      const claude = agents.find((a) => a.provider === 'claude');
      // helper: what the chats and helpers run on; start: what a new step starts with
      return { agents, helper: helpers.agent(), start: startAgent('', ready), columns: tasks.boardView(scope).board.columns.filter((c) => c.role === 'work').map(({ id, name }) => ({ id, name })),
        mcp: claudeMcpNames(home), subagentModels: [...new Set(['inherit', 'opus', 'sonnet', 'haiku', ...(claude?.models || []).map((m) => m.value).filter(Boolean)])] };
    },
    async tool(chat, name, a = {}) {
      const session = workspace.view().sessions.find((s) => s.workflow && s.chat === chat.key);
      if (!session) throw fail(400, 'This works only in the chat beside a workflow on the board.');
      const key = Object.keys(state.drafts).find((k) => state.drafts[k].session === session.id) || session.workflow;
      const [, scope, id] = partsOf(key);
      const now = () => at(key).workflow || saved(key);
      if (name === 'workflow_options') {
        const o = await api.options(scope);
        return JSON.stringify({ ...o, permissions: MODE_HELP, advanced: SETUP_HELP }, null, 1);
      }
      if (name === 'workflow_get') return JSON.stringify({ rev: at(key).rev, unsavedChanges: !!at(key).workflow, workflow: now() }, null, 1);
      if (name !== 'workflow_propose') throw fail(400, 'Unknown workflow tool.');
      const old = now(), stale = () => { if (a.rev !== at(key).rev) throw fail(409, `The user changed the draft since you read it (it is rev ${at(key).rev}). Call workflow_get again and make your change on that.`); };
      stale();
      if (!old) throw fail(404, 'This workflow is gone.');
      const given = a.workflow;
      if (!given || !Array.isArray(given.nodes) || !Array.isArray(given.edges)) throw fail(400, 'Send the whole workflow: name, worktree, nodes and edges.');
      const was = new Map(old.nodes.map((n) => [n.id, n]));
      // what it leaves out of a step stays as it was; where steps sit on the graph is not its business
      // a step moved to another agent keeps only its extra instructions (tool names differ); one moved to OpenCode works in Auto unless it only reads
      const blank = { ...BLANK, provider: helpers.agent() || BLANK.provider }; // a new step starts on an agent that is set up
      const nodes = given.nodes.map((n) => {
        const prior = was.get(n?.id), moved = !!n?.provider && n.provider !== (prior || blank).provider;
        const kept = moved && prior ? Object.fromEntries(Object.entries(prior).filter(([k]) => k === 'system' || !SETUP.includes(k))) : prior;
        const auto = moved && n.provider === 'opencode' && !n.mode && prior?.mode !== 'read';
        return { ...(prior ? BLANK : blank), ...kept, ...n, ...(auto ? { mode: 'auto' } : {}), x: prior?.x ?? 0, y: prior?.y ?? 0 };
      });
      let next = checkWorkflow({ id, name: given.name ?? old.name, worktree: given.worktree ?? old.worktree, nodes, edges: given.edges }, hub.providers);
      const { agents, columns, mcp, subagentModels } = await api.options(scope);
      // a tool name it adds must be one of that agent's; Claude's may also belong to an MCP server that is configured here (Homebot's own included)
      const toolKnown = (provider, x) => { const base = x.split('(')[0]; return TOOLS[provider].includes(base) || (provider === 'claude' && ['homebot', ...mcp].some((m) => base === `mcp__${m}` || base.startsWith(`mcp__${m}__`))); };
      for (const n of next.nodes) {
        const prior = was.get(n.id), agent = agents.find((x) => x.provider === n.provider), same = (k) => prior?.provider === n.provider && JSON.stringify(prior[k]) === JSON.stringify(n[k]);
        const unknown = (what, list) => { throw fail(400, `${n.name}: ${what} ${agent.error ? `could not be checked (${agent.error}). Leave it as it was or try again.` : `is not offered here. Choose from: ${list.join(', ') || 'none'}.`}`); };
        const model = agent.models.find((m) => m.value === n.model);
        if (n.model && !same('model') && !model) unknown(`model “${n.model}”`, agent.models.map((m) => m.value).filter(Boolean));
        if (n.effort && !(same('effort') && same('model')) && !model?.efforts.includes(n.effort)) unknown(`effort “${n.effort}”`, model?.efforts || []);
        for (const s of n.skills) if (!(prior?.provider === n.provider && prior.skills?.includes(s)) && !agent.skills.some((x) => x.name === s)) unknown(`skill “${s}”`, ['the names workflow_options lists']);
        const had = (k) => (prior?.provider === n.provider && Array.isArray(prior[k]) ? prior[k] : []); // what was there already may stay
        for (const k of ['allow', 'block']) for (const x of n[k] || []) if (!had(k).includes(x) && !toolKnown(n.provider, x)) throw fail(400, `${n.name}: tool “${x}” is not offered here. Use names from the agent’s tools in workflow_options${n.provider === 'claude' ? ', or mcp__<server>__<tool> for a server in mcp' : ''}.`);
        for (const x of n.mcp || []) if (!had('mcp').includes(x) && !mcp.includes(x)) throw fail(400, `${n.name}: MCP server “${x}” is not configured here. Choose from: ${mcp.join(', ') || 'none'}.`);
        for (const a of n.agents || []) {
          const was = had('agents').find((x) => x.name === a.name);
          if (a.model && was?.model !== a.model && !subagentModels.includes(a.model)) throw fail(400, `${n.name}: subagent ${a.name}: model “${a.model}” is not offered here. Choose from: ${subagentModels.join(', ')}.`);
          for (const x of a.tools) if (!was?.tools.includes(x) && !toolKnown(n.provider, x)) throw fail(400, `${n.name}: subagent ${a.name}: tool “${x}” is not offered here.`);
        }
        if (n.column && prior?.column !== n.column && !columns.some((c) => c.id === n.column)) throw fail(400, `${n.name}: no such working column. Choose from: ${columns.map((c) => c.id).join(', ')}.`);
      }
      stale(); // reading the options took a moment
      if (next.nodes.some((n) => !was.has(n.id))) next = place(next);
      const note = changed(old, next);
      if (note === 'no change') return 'That is the same as the draft, so nothing changed.';
      put(key, { workflow: next, undo: old, note });
      return `The user now sees this as a draft (${note}), rev ${at(key).rev}. It counts only once they press Save. Tell them in a sentence or two what you changed.`;
    },
  };
  return api;
}
