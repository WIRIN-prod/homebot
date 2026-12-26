// OpenCode chats, through the server that opencode-server.js runs.
import { tokens } from './spend.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CHAT_PROMPTS, clip, imageFiles, summarize } from './claude.js';
import { fail, KEEPS, denied, OPENCODE_ACTION } from './check.js';
export { denied };
import { keyFile, toolsFor, writeKey } from './homebot-tools.js';
import { guard } from './opencode-trust.js';
import { SET_UP } from './setup-text.js';
import { UI_NAMES } from './ui-tools.js';

const NAMES = { shell: 'Bash', edit: 'Edit', write: 'Write', patch: 'Edit', read: 'Read', grep: 'Grep', glob: 'Glob', subagent: 'Agent', webfetch: 'WebFetch', websearch: 'WebSearch' };

// ---- what keys never get out through: a provider's error can repeat the one it was sent ----
const KEYLIKE = /\b(?:sk|pk|rk|key|gsk|xai)[-_][\w*-]{8,}|\beyJ[\w-]{10,}\.[\w-]+\.[\w-]*|\bgh[opsur]_\w{20,}|\bya29\.[\w-]{20,}|\bAIza[\w-]{20,}|\bBearer\s+[\w.*=-]{8,}/g;
export const scrubber = (secrets = []) => {
  const known = secrets.filter((s) => typeof s === 'string' && s.length >= 6).sort((a, b) => b.length - a.length);
  return (text) => known.reduce((t, s) => t.split(s).join('[key]'), String(text ?? '')).replace(KEYLIKE, '[key]');
};

// a failed turn in plain words, before what the provider said
const WHY = { 'provider.auth': 'The provider refused the key.', 'provider.quota': 'The provider’s quota or spending limit is used up.', 'provider.invalid-request': 'The provider refused the request: check the model.',
  'provider.rate-limit': 'The provider’s rate or spending limit was reached.',
  'provider.no-route': 'That model or provider is not set up any more.', 'provider.transport': 'The provider could not be reached.' };

// ---- messages ----
// one function for what is live and what is stored, so ids and text match after a reload
export function messageItems(m, { cwd = '', scrub = scrubber() } = {}) {
  const note = (text) => [{ id: m.id, kind: 'note', text: clip(text) }];
  if (m.type === 'user') return [{ id: m.id, kind: 'user', text: m.text }];
  if (m.type === 'idle') return m.outcome === 'interrupted' ? note('Stopped') : m.outcome === 'failed' ? note(scrub(m.error?.message || 'OpenCode could not finish.')) : [];
  if (m.type === 'compaction') return m.status === 'completed' ? note('Conversation compacted') : m.status === 'failed' ? note(`Could not compact: ${scrub(m.error?.message)}`) : [];
  if (m.type !== 'assistant') return [];
  let texts = 0, thoughts = 0;
  return m.content.flatMap((c) => {
    if (c.type === 'text') { const id = `${m.id}:t${texts++}`; return c.text.trim() ? [{ id, kind: 'assistant', text: c.text }] : []; }
    if (c.type === 'reasoning') { const id = `${m.id}:r${thoughts++}`; return c.text.trim() ? [{ id, kind: 'thinking', text: clip(c.text) }] : []; }
    return c.type === 'tool' ? [toolItem(m.id, c, cwd, scrub)] : [];
  });
}

const lines = (sign, text) => (text ? String(text).replace(/\n$/, '').split('\n').map((l) => `${sign} ${l}`) : []);
function toolItem(messageId, c, cwd, scrub) {
  const { status, input, content = [], error, metadata } = c.state;
  const args = typeof input === 'object' && input ? input : {}; // a string while it is still being written
  const changes = ['edit', 'write', 'patch'].includes(c.name);
  const changed = changes ? (metadata?.files?.map((f) => f.file) || [args.path]).filter(Boolean) : [];
  const patch = metadata?.files?.map((f) => f.patch.slice(Math.max(f.patch.indexOf('@@'), 0)).trimEnd()).join('\n');
  const diff = !changes ? '' : patch || [...lines('-', args.oldString), ...lines('+', args.newString ?? args.content)].join('\n');
  const output = status === 'error' ? scrub(error?.message) : content.map((x) => x.text || x.name || '').join('\n');
  // a subagent is a card. It works in a session of its own (child), whose end says how the card ends
  if (c.name === 'subagent') {
    const child = metadata?.sessionID;
    return { id: `${messageId}:${c.id}`, kind: 'tool', name: 'Agent', summary: clip(String(args.description || ''), 300), agent: { type: args.agent || 'agent', prompt: clip(String(args.prompt || '')) },
      files: [], status: status === 'error' ? 'error' : status !== 'completed' || metadata?.status === 'running' ? 'running' : 'ok', output: child ? '' : clip(output), ...(child ? { child } : {}) };
  }
  // Homebot's tools are named as Codex names them, which the page already knows
  const own = c.name.startsWith('homebot_') && c.name.slice(8);
  return { ...(UI_NAMES.has(own) ? { ui: { tool: own, data: args } } : {}), id: `${messageId}:${c.id}`, kind: 'tool', name: own ? `homebot: ${own}` : NAMES[c.name] || c.name, summary: Object.keys(args).length ? summarize(args) : '',
    files: changed.map((f) => path.resolve(cwd, f)), status: status === 'completed' ? 'ok' : status === 'error' ? 'error' : 'running', output: clip(output), ...(diff ? { diff: clip(diff, 8000) } : {}) };
}

// how a subagent's card reads once its session is over; `outcome` is empty while it still works
const ended = (outcome, output) => ({ status: !outcome ? 'running' : outcome === 'succeeded' ? 'ok' : 'error', output: outcome ? clip(output) : '' });

// ---- questions ----
// OpenCode's form as Homebot's question card
function card(f) {
  const mcp = f.metadata?.kind === 'mcp-elicitation';
  const options = (x) => (x.type === 'boolean' ? [{ value: true, label: 'Yes' }, { value: false, label: 'No' }] : x.type === 'external' ? [{ value: true, label: 'Done' }] : x.options || []);
  const fields = f.fields.filter((x) => !x.hidden);
  return {
    fields, options,
    ask: { kind: 'question', title: mcp ? `${f.metadata.server} has a question` : 'OpenCode has a question', ...(mcp ? { message: `${f.metadata.server}: ${f.metadata.message}` } : {}),
      questions: fields.map((x) => ({ key: x.key, header: x.title || '', question: x.description || x.title || (x.type === 'external' ? 'Open the link, then answer.' : x.key),
        options: options(x).map(({ label, description }) => ({ label, description })), multiSelect: x.type === 'multiselect',
        ...(x.type === 'external' ? { link: x.url } : {}), ...(x.type === 'boolean' || x.type === 'external' || x.custom === false ? { fixed: true } : {}),
        ...(x.required === false || x.when || (mcp && !x.required) ? { optional: true } : {}) })) },
  };
}
// what was picked, as the values the form expects; a field whose condition does not hold is left out
function formAnswer({ fields, options }, said = {}) {
  const out = {};
  for (const x of fields) {
    const picked = (said[x.key] || []).map((v) => { const o = options(x).find((y) => y.label === v); return o ? o.value : v; });
    if (!picked.length || !(x.when || []).every((w) => (out[w.key] === w.value) === (w.op === 'eq'))) continue;
    out[x.key] = x.type === 'multiselect' ? picked : x.type === 'number' || x.type === 'integer' ? Number(picked[0]) : picked[0];
  }
  return out;
}
// an MCP server asks outside any session; OpenCode finds that form by its folder
const inFolder = (sessionID, directory) => (sessionID === 'global' ? [{ headers: { 'x-opencode-directory': encodeURIComponent(directory) } }] : []);

const BUCKETS = { baseline: 'System prompt', chat: 'Messages', skills: 'Skills', agents: 'Agents', cm_catalog: 'Code Mode tools' };

// ---- permissions ----
const rule = (action, resource, effect) => ({ action, resource, effect });
const same = (a) => (b) => a.action === b.action && a.resource === b.resource && a.effect === b.effect;

// the tools of the New ticket and workflow chats, which no other chat has
const OTHERS = ['homebot_workflow_*', 'homebot_ticket_draft', 'homebot_ticket_propose'].map((a) => rule(a, '*', 'deny'));
// the file with the key Homebot's plugin uses (homebot-tools.js writeBridge). A shell command can still read it.
// the files OpenCode loads code and settings from: changing them is asked, as it could reach past the chat's own rules
const OWN_CONFIG = ['*.opencode/*', '*opencode.json', '*opencode.jsonc'];
const ownConfig = (effect) => OWN_CONFIG.map((r) => rule('edit', r, effect));
// Homebot refuses sudo in Auto; OpenCode's own shell has to be told. A pattern can be written around.
const NO_ROOT = ['sudo', 'su', 'doas'].flatMap((n) => [`${n} *`, `*/${n} *`, `*; ${n} *`, `*& ${n} *`, `*| ${n} *`]).map((r) => rule('shell', r, 'deny'));
const READS = new Set(['read', 'glob', 'grep', 'webfetch', 'websearch', 'external_directory']);
const wild = (pattern, value) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*/g, '.*')}$`, 's').test(value);
const everything = (r) => r.action === '*' && r.resource === '*' && r.effect === 'deny';

// an agent that says "only these": the chat's rules would give it the rest back, so they are narrowed to its list
export function narrowed(base, only) {
  if (!only) return base;
  const effect = (action) => base.findLast((r) => wild(r.action, action) && r.resource === '*')?.effect || 'ask';
  const actions = new Set(only.filter((r) => r.effect !== 'deny').map((r) => r.action));
  // allow takes the chat's effect; ask does too where the chat denies, and an ask for everything is followed by those denies again
  const asksAll = only.filter((r) => r.effect === 'ask' && r.action.includes('*'));
  return [...base, rule('*', '*', 'deny'), ...only.map((r) => (r.effect === 'allow' || (r.effect === 'ask' && effect(r.action) === 'deny') ? { ...r, effect: effect(r.action) } : r)),
    ...base.filter((r) => (actions.has(r.action) && r.resource !== '*') || r.action.startsWith('homebot')
      || (r.effect === 'deny' && r.resource === '*' && r.action !== '*' && asksAll.some((a) => wild(a.action, r.action)) && effect(r.action) === 'deny')),
    ...only.filter((r) => r.effect === 'deny')];
}

const CLOSED = [rule('read', '*opencode-bridge/*', 'deny'), rule('edit', '*opencode-bridge/*', 'deny'), rule('external_directory', '*/opencode-bridge/*', 'deny')];

function openCodeAction(name) {
  const mcp = name.match(/^mcp__(.+?)(?:__(.+))?$/);
  if (mcp) return `${mcp[1]}_${mcp[2] || '*'}`;
  return OPENCODE_ACTION[name] || name;
}

// an agent without a free shell has no shared terminal either: that is checked by the chat's rules, not the agent's
export function noTerminal(rules, { only, denies = [] }) {
  const shell = (r) => wild(r.action, 'shell');
  const without = denies.some(shell) || (only && !only.some((r) => r.effect !== 'deny' && shell(r)));
  return without ? [...rules, rule('homebot_terminal_run', '*', 'deny')] : rules;
}

// a board step's allowed or blocked tools (tasks.js checkSetup) as rules: shell, or narrowed as shell(git push *)
const stepRules = (tools = [], effect) => tools.filter((t) => !KEEPS(t)).map((t) => {
  const [, name, resource = '*'] = t.match(/^([^(]+)(?:\((.+)\))?$/);
  return rule(openCodeAction(name), resource.replace(/:\*$/, ' *'), effect);
});

// The last matching rule wins and session rules beat the config, so what the user configured is said again after the mode's rules.
export function sessionRules(mode, configured, always = [], uploads = '', kind = '', setup = null) {
  const blocked = stepRules(setup?.block, 'deny'); // said last, so nothing gives them back
  const denies = configured.filter((r) => r.effect === 'deny');
  const env = (effect) => [rule('read', '*.env', effect), rule('read', '*.env.*', effect), rule('read', '*.env.example', 'allow')];
  const files = uploads ? [rule('external_directory', `${uploads}/*`, 'allow')] : [];
  // these two chats have their own tools and nothing else; the New ticket chat may also read the code
  if (kind) return [rule('*', '*', 'deny'), ...toolsFor(kind).map((t) => rule(`homebot_${t.name}`, '*', 'allow')),
    ...(kind === 'ticket' ? [...['read', 'glob', 'grep'].map((a) => rule(a, '*', 'allow')), ...env('deny'), ...files] : []), ...denies, ...CLOSED];
  // Homebot asks by itself where its tools need it
  const homebot = [rule('homebot_*', '*', 'allow'), ...OTHERS];
  if (mode === 'auto') {
    // a step without a shell must not get one by writing a plugin
    const noPlugin = blocked.some((r) => r.action === 'shell' && r.resource === '*') ? ownConfig('deny') : [];
    return [rule('*', '*', 'allow'), ...configured.map((r) => (r.effect === 'ask' ? { ...r, effect: 'allow' } : r)), ...OTHERS, ...NO_ROOT, ...CLOSED, ...blocked, ...noPlugin];
  }
  const own = [rule('*', '*', 'ask'), ...['read', 'glob', 'grep', 'question', 'skill'].map((a) => rule(a, '*', 'allow')),
    ...env('ask'), ...files, ...(mode === 'edits' ? [rule('edit', '*', 'allow')] : []), ...(mode === 'read' ? [rule('edit', '*', 'deny')] : ownConfig('ask'))];
  const kept = mode === 'read' ? denies : configured;
  const mine = [...always, ...stepRules(setup?.allow, 'allow')].filter((r) => mode !== 'read' || READS.has(r.action));
  // what was allowed "always" sits above the configured asks, and below the denies and their exceptions
  const from = kept.findIndex((r) => r.effect === 'deny');
  const after = from < 0 ? [] : kept.slice(from).filter((r) => r.effect !== 'ask');
  return [...own, ...kept, ...homebot, ...after.filter((r) => /^(\*|homebot)/.test(r.action)), ...(mine.length ? [...mine, ...after] : []), ...CLOSED, ...blocked];
}

// a project's config is loaded in the background when it is first asked about; until then it has no rules and no models
// `home`: this server's home folder, or the check a workspace's OpenCode brings for its own folders
const check = (directory, home) => {
  if (!home) throw new Error('OpenCode was asked to load a folder without a trust check.');
  return typeof home === 'function' ? home(directory) : guard(directory, home);
};
export async function loaded(c, location, home) {
  await check(location.directory, home);
  for (const until = Date.now() + 15_000; ;) {
    if ((await c.plugin.list({ location })).data.some((p) => p.id === 'opencode.config.policy')) return;
    if (Date.now() > until) throw fail(503, 'OpenCode did not load this folder’s settings.');
    await new Promise((r) => setTimeout(r, 100));
  }
}

const configFiles = async (c, location, home) => { await check(location.directory, home); return (await c.config.get({ location })).filter((e) => e.type === 'document'); };
export const documents = async (c, location, home) => (await configFiles(c, location, home)).map((e) => e.info);
const HOME_PATHS = new Set(['external_directory', 'read', 'edit']);

// yours, not a folder's: no path, under your global config, in your home, or the machine's
const isOwn = (file, home) => !file || [path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode'), path.join(home, '.opencode'), '/etc/opencode']
  .some((d) => file.startsWith(d + path.sep)) || path.dirname(file) === home;

// the rules the user set for this agent: from the config files, and denies that only OpenCode knows of (an agent written as markdown).
// A folder's files may only add asks and denies. `only` is the list of an agent that may use nothing else.
async function configuredRules(c, location, agent, home = os.homedir(), trusted = home) {
  await loaded(c, location, trusted);
  const docs = await configFiles(c, location, trusted);
  const id = agent || docs.findLast((d) => d.info.default_agent)?.info.default_agent || 'build';
  const rulesOf = (list) => [...list.flatMap((d) => d.info.permissions || []), ...list.flatMap((d) => d.info.agents?.[id]?.permissions || [])];
  const user = rulesOf(docs.filter((d) => isOwn(d.path, home))), folder = rulesOf(docs.filter((d) => !isOwn(d.path, home))).filter((r) => r.effect !== 'allow');
  const asks = folder.filter((r) => r.effect === 'ask'), from = user.findIndex((r) => r.effect === 'deny');
  // a folder's ask must not reopen what you deny
  const again = asks.length && from >= 0 ? user.slice(from).filter((r) => r.effect !== 'ask') : [];
  const written = [...user, ...asks, ...again, ...folder.filter((r) => r.effect === 'deny')];
  const known = (await c.agent.list({ location })).data.find((a) => a.id === id)?.permissions || [];
  // a blanket deny is how a built-in agent says "only these tools": replayed alone it would take those away too
  const extra = known.filter((r) => r.effect === 'deny' && !(r.action === '*' && r.resource === '*') && !written.some(same(r)));
  // OpenCode expands ~ in its config, not in session rules
  const expand = (r) => (HOME_PATHS.has(r.action) ? { ...r, resource: r.resource.replace(/^(~|\$HOME)(?=\/|$)/, home) } : r);
  const blanket = known.findIndex(everything);
  const only = blanket >= 0 && !user.some(everything) ? known.slice(blanket + 1).filter((r) => !user.some(same(r))).map(expand) : null;
  return Object.assign([...written, ...extra].map(expand), { only });
}

export async function secrets(c, location, home) {
  const found = [];
  try { for (const k of await c.credential.list()) found.push(k.value?.key, k.value?.access, k.value?.refresh); } catch {}
  try {
    for (const d of await documents(c, location, home)) for (const p of Object.values(d.providers || {})) found.push(p.settings?.apiKey, ...Object.values(p.headers || {}));
  } catch {}
  return found;
}

// ---- models ----
export const named = (value) => { const at = value.indexOf('/'); return at < 0 ? null : { providerID: value.slice(0, at), id: value.slice(at + 1) }; };
async function chosen(c, location, model, effort, home) {
  if (model && !named(model)) throw fail(400, 'Choose an OpenCode model, such as provider/model.');
  let ref = model ? named(model) : null;
  if (!ref) {
    await loaded(c, location, home);
    const d = (await c.model.default({ location })).data;
    ref = d ? { providerID: d.providerID, id: d.id } : null;
  }
  return ref && { ...ref, ...(effort ? { variant: effort } : {}) };
}

// the folder's commands or skills; the browser skill drives OpenCode's own app, which Homebot does not have
const listed = async (c, what, location) => ((await c[what]?.list({ location }))?.data || []).filter((x) => x.path !== 'skill://browser/SKILL.md');
const takesImages = (m) => m?.capabilities?.input?.includes('image') ?? true;

export function opencodeProvider(oc, { settle = 2000 } = {}) {
  const chat = (s) => ({ id: s.id, title: s.title || 'Conversation', cwd: s.location.directory, created: s.time.created, updated: s.time.updated });
  const gone = (e) => e?._tag === 'SessionNotFoundError';

  // every page of a session's messages, oldest first
  async function messages(c, sessionID) {
    const found = [];
    let page = await c.message.list({ sessionID, order: 'asc', limit: 100 });
    for (;;) {
      found.push(...page.data);
      if (!page.data.length || !page.cursor.next) return found;
      page = await c.message.list({ sessionID, limit: 100, cursor: page.cursor.next });
    }
  }

  // items with each subagent's card finished off and followed by what it did
  async function expand(c, items, how, parent = '', seen = new Set()) {
    const out = [];
    for (const it of items) {
      if (parent && it.kind === 'user') continue; // the subagent's instructions are not a message from you
      const own = parent ? { ...it, parent } : it;
      if (!it.child) { out.push(own); continue; }
      try {
        const s = await c.session.get({ sessionID: it.child });
        const working = (await c.session.active())[it.child];
        // a subagent called again is the same session: its steps stay under the first card
        const inside = seen.has(it.child) ? [] : await expand(c, (await messages(c, it.child)).flatMap((m) => messageItems(m, how)), how, it.id, seen.add(it.child));
        const said = inside.findLast((i) => i.kind === 'assistant' && i.parent === it.id)?.text || '';
        const ms = s.time.idle ? s.time.idle - s.time.created : 0;
        out.push({ ...own, agent: { ...own.agent, ...(ms ? { ms } : {}) }, ...ended(working ? '' : s.outcome || 'failed', said) }, ...inside);
      } catch (e) {
        if (!gone(e)) throw e;
        out.push({ ...own, status: 'error' });
      }
    }
    return out;
  }

  const trusted = oc.guard || oc.home || os.homedir(); // what says whether a folder's own OpenCode files may load

  return {
    uncached: true, // a changed config shows in the model and command lists at once
    // subagent sessions have a parent, so are left out
    async list() {
      if (!oc.installed()) return [];
      return (await (await oc.client()).session.list({ limit: 60, parentID: null, order: 'desc' })).data.map(chat);
    },
    async all() {
      if (!oc.installed()) return [];
      const c = await oc.client(), found = [];
      let page = await c.session.list({ limit: 100, parentID: null, order: 'desc' });
      for (;;) {
        found.push(...page.data.map(chat));
        if (!page.data.length || !page.cursor?.next) return found;
        page = await c.session.list({ limit: 100, cursor: page.cursor.next });
      }
    },
    async version(id) {
      if (!oc.installed()) return '';
      try {
        const s = await (await oc.client()).session.get({ sessionID: id });
        return `2:${s.time.updated}:${s.time.idle || 0}:${s.tokens?.output || 0}`;
      } catch (e) { if (gone(e)) return null; throw e; }
    },
    async history(id) {
      const c = await oc.client();
      const { location } = await c.session.get({ sessionID: id });
      const how = { cwd: location.directory, scrub: scrubber(await secrets(c, location, trusted)) };
      return expand(c, (await messages(c, id)).flatMap((m) => messageItems(m, how)), how);
    },
    async usage() { return []; }, // no subscription, so no limit bar
    async catalog(cwd) {
      const c = await oc.client(), location = { directory: cwd };
      await loaded(c, location, trusted);
      const [{ data: models }, { data: usual }, providers, commands, skills] = await Promise.all([c.model.list({ location }), c.model.default({ location }),
        c.provider?.list({ location }).then((r) => r.data, () => []), listed(c, 'command', location), listed(c, 'skill', location)]);
      const group = (m) => providers?.find((p) => p.id === m.providerID)?.name || m.providerID;
      const efforts = (m) => (m?.variants || []).map((v) => v.id);
      const found = models.filter((m) => m.enabled !== false);
      const first = usual && found.find((m) => m.providerID === usual.providerID && m.id === usual.id);
      const own = [{ name: 'compact', description: 'Summarise the conversation to free context' }, ...commands, ...skills];
      return {
        models: [{ value: '', label: first ? `${first.name} (default)` : 'Default', short: first?.name || 'Default', efforts: efforts(first), images: takesImages(first) },
          ...found.map((m) => ({ value: `${m.providerID}/${m.id}`, label: m.name, group: group(m), efforts: efforts(m), images: takesImages(m) }))],
        commands: own.filter((x, i) => own.findIndex((y) => y.name === x.name) === i).map((x) => ({ insert: `/${x.name} `, name: `/${x.name}`, description: x.description || '' })),
      };
    },
    async fork(id, before) {
      const c = await oc.client();
      if (before) {
        const at = (await messages(c, id)).findIndex((m) => m.id === before);
        if (at < 0) throw fail(404, 'That message is no longer in the conversation.');
        if (at === 0) return '';
      }
      const { location, agent, metadata = {} } = await c.session.get({ sessionID: id });
      await check(location.directory, trusted);
      const made = await c.session.fork({ sessionID: id, ...(before ? { before } : {}) });
      // a fork copies the original's rules and what was allowed there for always; it starts at Ask, and its first message sets its mode
      const configured = await configuredRules(c, location, agent, oc.home, trusted);
      await c.session.update({ sessionID: made.id, permissions: narrowed(sessionRules('ask', configured), configured.only), metadata: { ...metadata, homebot: { always: [] } } });
      return made.id;
    },
    async open({ id, cwd, mode, model, effort, kind, setup, uploads, terminal, emit, ask }) {
      let c = await oc.client();
      let location = { directory: cwd }, session, sessionID = id;
      let current = mode, always = [], metadata = {};
      if (id) {
        try { session = await c.session.get({ sessionID: id }); }
        catch (e) { throw gone(e) ? fail(404, 'That conversation is no longer in OpenCode.') : e; }
        ({ location, metadata = {} } = session);
        always = metadata.homebot?.always || [];
        await check(location.directory, trusted);
        const want = await chosen(c, location, model, effort, trusted);
        const has = session.model;
        if (want && (model || effort || has) && (has?.providerID !== want.providerID || has?.id !== want.id || (has?.variant || '') !== (want.variant || ''))) await c.session.switchModel({ sessionID: id, model: want });
      }
      let configured = [];
      const rules = async () => {
        configured = await configuredRules(c, location, session?.agent, oc.home, trusted);
        const base = sessionRules(current, configured, always, uploads, kind, setup);
        return kind ? base : noTerminal(narrowed(base, configured.only), { only: configured.only });
      };
      if (!id) {
        const ref = model || effort || kind ? await chosen(c, location, model, effort, trusted) : null;
        // without one these two chats would only say that a model is missing
        if (kind && !ref) throw fail(409, `OpenCode has no model yet. ${SET_UP}`);
        session = await c.session.create({ location, permissions: await rules(), ...(ref && (model || effort) ? { model: ref } : {}) });
        sessionID = session.id;
      }
      if (terminal && oc.bridge) await (oc.writeKey ? oc.writeKey(sessionID, terminal.key) : writeKey(oc.bridge, sessionID, terminal.key));

      const running = new Set(), children = new Map(); // child session -> its agent
      const msgs = new Map(), asks = new Map();
      const cards = new Map(), over = new Map(), said = new Map(); // by child session: its card, how it ended, its last words
      let busy = false, stopping = false, closed = false, failure = '', timer = null;
      // what each model step used, sent as the reply ends. By message: the same step may be heard of twice
      const spent = new Map(), models = new Map(), opened = Date.now();
      function count(messageID, t, cost, model = models.get(messageID) || msgs.get(messageID)?.model) {
        if (!t) return;
        spent.set(messageID, { model: model ? `${model.providerID}/${model.id}` : '', source: `opencode:${messageID}`, cost: cost || 0,
          ...tokens({ input: t.input, output: t.output + t.reasoning, reasoning: t.reasoning, cacheRead: t.cache?.read, cacheWrite: t.cache?.write }) });
      }
      function flush() {
        if (!spent.size) return;
        emit({ type: 'usage', rows: [...spent.values()] });
        spent.clear();
      }
      let scrub = scrubber(await secrets(c, location, trusted));
      const how = () => ({ cwd: location.directory, scrub });
      const mine = (sid) => sid === sessionID || children.has(sid);
      // a card remembers its child, so what the child does lands inside it and its end shows on it
      const item = (it) => {
        if (it.child) cards.set(it.child, it = { ...it, ...over.get(it.child) });
        emit({ type: 'item', item: it });
      };
      const say = (text) => item({ id: `n:${Date.now()}`, kind: 'note', text: clip(scrub(text)) });
      const idle = () => { busy = false; emit({ type: 'state', state: 'idle' }); };

      // a child's rules are the chat's, plus what its own agent is denied
      async function childRules(agent, base) {
        if (!agent) return base;
        const own = await configuredRules(c, location, agent, oc.home, trusted);
        const denies = own.filter((r) => r.effect === 'deny' && !base.some(same(r))); // the agent's own
        return noTerminal(narrowed([...base, ...denies], own.only), { only: own.only, denies });
      }
      let applying = Promise.resolve();
      // one at a time, so an older setting never lands after a newer one
      function apply() {
        const next = applying.catch(() => {}).then(async () => {
          c = await oc.client();
          const base = await rules();
          await c.session.update({ sessionID, permissions: base, ...(always.length ? { metadata: { ...metadata, homebot: { always } } } : {}) });
          for (const [child, agent] of children) await c.session.update({ sessionID: child, permissions: await childRules(agent, base) });
        });
        applying = next;
        return next;
      }

      async function permission(r) {
        if (asks.has(r.id) || closed) return;
        const over = new AbortController();
        asks.set(r.id, over);
        const wider = r.save?.some((s) => !r.resources.includes(s)) ? `\n\n“Allow for session” also allows: ${r.save.join(', ')}` : '';
        const reply = await ask({ kind: 'permission', title: `Allow ${NAMES[r.action] || r.action}?`, detail: r.resources.join('\n') + wider, canAlways: !!r.save?.length }, over.signal);
        if (!asks.delete(r.id) || closed || stopping) return; // answered elsewhere, or the turn is being stopped
        const answer = (decision, message) => c.permission.reply({ sessionID: r.sessionID, requestID: r.id, decision, ...(message ? { message } : {}) });
        // without a message OpenCode ends the whole turn
        if (reply.decision === 'deny') return answer('reject', reply.message ? `The user said no: ${reply.message}` : 'The user said no.');
        // OpenCode's own "always" would cover every chat of the project, so it is kept here as this chat's rules
        if (reply.decision === 'always' && r.save?.length) {
          always.push(...r.save.map((resource) => rule(r.action, resource, 'allow')).filter((a) => !always.some(same(a))));
          await apply().catch((e) => say(e.message)); // the request is still answered, or the turn would hang
        }
        await answer('once');
      }

      async function question(f) {
        if (asks.has(f.id) || closed) return;
        const signal = new AbortController();
        asks.set(f.id, signal);
        const shown = card(f);
        const reply = await ask(shown.ask, signal.signal);
        if (!asks.delete(f.id) || closed) return;
        const form = { sessionID: f.sessionID, formID: f.id }, where = inFolder(f.sessionID, location.directory);
        const cancel = () => c.session.form.cancel(form, ...where);
        if (stopping) return cancel().catch(() => {}); // the interrupt may have settled it already
        if (reply.decision === 'deny') return cancel();
        return c.session.form.reply({ ...form, answer: formAnswer(shown, reply.answers) }, ...where).catch((e) => { say(`The answer was not accepted: ${e.message}`); return cancel(); });
      }
      const raise = (what, value) => what(value).catch((e) => say(e.message));

      async function waiting() {
        for (const sid of [sessionID, ...children.keys()]) {
          for (const r of await c.permission.list({ sessionID: sid })) raise(permission, r);
          for (const f of await c.session.form.list({ sessionID: sid })) raise(question, f);
        }
        if (running.size) for (const f of (await c.form.list({ location })).data) if (f.sessionID === 'global') raise(question, f);
      }

      // the stored messages of the last turn, for its closing note and for whatever the event stream lost
      async function reconcile() {
        const { data } = await c.message.list({ sessionID, order: 'desc', limit: 100 });
        // back to where the turn before it ended: messages steered in are part of this one
        const start = data.findIndex((m, i) => i > 0 && m.type === 'idle');
        const turn = data.slice(0, start < 0 ? data.length : start).reverse();
        for (const m of turn) if (m.type === 'assistant') msgs.set(m.id, structuredClone(m));
        // for what the events lost; a message from before this process, or copied by a fork, is not this turn's
        for (const m of turn) if (m.type === 'assistant' && m.time?.created >= opened) count(m.id, m.tokens, m.cost, m.model);
        for (const it of await expand(c, turn.flatMap((m) => messageItems(m, how())), how())) item(it);
        return turn.at(-1)?.type;
      }

      // the reply is over: this session and every subagent it left working
      async function finish({ lost = false } = {}) {
        clearTimeout(timer);
        const failed = failure;
        failure = '';
        let last;
        try { last = await reconcile(); } catch (e) { console.error(`OpenCode messages: ${e.message}`); }
        if (running.size || closed) return;
        flush();
        if (failed && last !== 'idle') say(failed);
        else if (lost && last !== 'idle') say('OpenCode stopped before the reply finished.');
        if (failed) emit({ type: 'failed', error: failed });
        idle();
      }

      async function resync() {
        c = await oc.client();
        const active = await c.session.active();
        const had = running.size > 0;
        running.clear();
        let found = false;
        for (const parent of [sessionID, ...children.keys()]) { // the map grows as it is walked, so their children are reached too
          for (const s of (await c.session.list({ parentID: parent, limit: 100 })).data) {
            if (children.has(s.id)) continue;
            children.set(s.id, s.agent || '');
            found = true;
          }
        }
        if (found) await apply();
        for (const sid of [sessionID, ...children.keys()]) if (active[sid]) running.add(sid);
        if (running.size) { await reconcile(); await waiting(); }
        else if (busy && had) {
          // what was being asked went with the server: it is taken away, and nothing is sent back
          for (const signal of asks.values()) signal.abort();
          asks.clear();
          await finish({ lost: true });
        }
      }

      function content(assistantMessageID) {
        if (!msgs.has(assistantMessageID)) msgs.set(assistantMessageID, { id: assistantMessageID, type: 'assistant', content: [] });
        return msgs.get(assistantMessageID).content;
      }
      function part(messageID, type, ordinal) {
        const all = content(messageID);
        while (all.filter((p) => p.type === type).length <= ordinal) all.push({ type, text: '' });
        return all.filter((p) => p.type === type)[ordinal];
      }
      function tool(data, state, parent) {
        const all = content(data.assistantMessageID);
        let found = all.find((p) => p.type === 'tool' && p.id === data.id);
        if (!found) all.push(found = { type: 'tool', id: data.id, name: data.name, state: { status: 'streaming', input: '' } });
        found.state = { ...found.state, ...state };
        const it = toolItem(data.assistantMessageID, found, location.directory, scrub);
        item(parent ? { ...it, parent } : it);
      }

      function on({ type, data = {}, location: at }) {
        if (type === 'homebot.reconnected') return void resync().catch((e) => say(e.message));
        const sid = data.sessionID || data.form?.sessionID;
        if (type === 'session.created' && data.parentID && mine(data.parentID)) {
          children.set(sid, data.agent || '');
          // a subagent that could not be given the chat's rules does not go on without them
          return void apply().catch((e) => { say(e.message); c.session.interrupt({ sessionID: sid }).catch((x) => say(x.message)); });
        }
        if (['permission.replied', 'form.replied', 'form.cancelled'].includes(type)) {
          const key = data.requestID || data.id, signal = asks.get(key);
          if (signal) { asks.delete(key); signal.abort(); }
          return;
        }
        // an MCP server's question names no session: it goes to a chat working in that folder
        if (type === 'form.created' && sid === 'global') return void (busy && at?.directory === location.directory && raise(question, data.form));
        if (!mine(sid)) return;
        if (type === 'session.step.started') models.set(data.assistantMessageID, data.model);
        if (type === 'session.step.ended' || type === 'session.step.failed') count(data.assistantMessageID, data.tokens, data.cost);
        if (type === 'permission.asked') return raise(permission, data);
        if (type === 'form.created') return raise(question, data.form);
        const parent = sid === sessionID ? '' : cards.get(sid)?.id;
        const show = (it) => item(parent ? { ...it, parent } : it);
        if (type === 'session.execution.started') {
          running.add(sid);
          clearTimeout(timer);
          if (!busy) { busy = true; stopping = false; emit({ type: 'state', state: 'working' }); } // it can start by itself, when a subagent finishes
          over.delete(sid);
          if (cards.has(sid)) item({ ...cards.get(sid), status: 'running', output: '' });
          return;
        }
        if (/^session\.execution\.(succeeded|failed|interrupted)$/.test(type)) {
          running.delete(sid);
          if (sid === sessionID && type.endsWith('failed')) failure = [WHY[data.error?.type], scrub(data.error?.message || 'OpenCode could not finish.')].filter(Boolean).join(' ');
          if (sid !== sessionID) {
            over.set(sid, ended(type.split('.').at(-1), said.get(sid) || ''));
            if (cards.has(sid)) item(cards.get(sid));
          }
          if (running.size) return;
          // after its last subagent the chat starts again by itself with the result; give it that long
          if (sid === sessionID) finish().catch((e) => say(e.message));
          else timer = setTimeout(() => finish().catch((e) => say(e.message)), settle);
          return;
        }
        if (parent === undefined) return; // a subagent whose card is not known yet: the stored messages have it
        const message = data.assistantMessageID;
        if (type === 'session.inbox.enqueued' && !parent && data.item.type === 'user') item({ id: data.inboxID, kind: 'user', text: data.item.payload.text });
        if (type === 'session.text.started') { part(message, 'text', data.ordinal); show({ id: `${message}:t${data.ordinal}`, kind: 'assistant', text: '' }); }
        if (type === 'session.text.delta') { part(message, 'text', data.ordinal).text += data.delta; emit({ type: 'delta', id: `${message}:t${data.ordinal}`, text: data.delta }); }
        if (type === 'session.text.ended') { part(message, 'text', data.ordinal).text = data.text; if (parent) said.set(sid, data.text); show({ id: `${message}:t${data.ordinal}`, kind: 'assistant', text: data.text }); }
        if (type === 'session.reasoning.ended' && data.text.trim()) { part(message, 'reasoning', data.ordinal).text = data.text; show({ id: `${message}:r${data.ordinal}`, kind: 'thinking', text: clip(data.text) }); }
        if (type === 'session.tool.input.started') tool(data, {}, parent);
        if (type === 'session.tool.called') tool(data, { status: 'running', input: data.input }, parent);
        if (type === 'session.tool.progress' && data.metadata?.sessionID) tool(data, { metadata: data.metadata }, parent); // says which session a subagent works in
        if (type === 'session.tool.success') tool(data, { status: 'completed', content: data.content, metadata: data.metadata }, parent);
        if (type === 'session.tool.failed') tool(data, { status: 'error', error: data.error, content: data.content, metadata: data.metadata }, parent);
      }

      const unsubscribe = oc.subscribe((e) => { try { on(e); } catch (err) { console.error(`OpenCode event ${e.type}: ${err.message}`); } });
      try {
        if (id) {
          for (const s of (await c.session.list({ parentID: id, limit: 100 })).data) children.set(s.id, s.agent || '');
          await apply();
          await waiting();
        }
        if (oc.rules) await c.experimental.session.instructions.entry.put({ sessionID, key: 'homebot-shared', value: oc.rules });
        const extra = CHAT_PROMPTS[kind] || setup?.system;
        if (extra) await c.experimental.session.instructions.entry.put({ sessionID, key: 'homebot', value: extra });
      } catch (e) { unsubscribe(); throw e; }
      emit({ type: 'id', id: sessionID });

      // pictures the model in use can look at; every file's path is in the text too
      async function pictures(files) {
        // `oc.image`: the files are where OpenCode runs, not here to be looked for
        const images = imageFiles(files).filter((f) => oc.image || fs.existsSync(f));
        if (!images.length) return [];
        const { model } = await c.session.get({ sessionID });
        const ref = model || (await c.model.default({ location })).data;
        const found = (await c.model.list({ location })).data.find((m) => m.providerID === ref?.providerID && m.id === ref?.id);
        return takesImages(found) ? images.map((f) => ({ uri: oc.image ? oc.image(f) : pathToFileURL(f).href, name: path.basename(f) })) : [];
      }

      // a command's template can run a shell that no session rule sees, so outside Auto it is asked about first
      async function mayRun(name) {
        const noShell = stepRules(setup?.block, 'deny').some((r) => r.action === 'shell');
        if (current === 'read' || noShell) throw fail(409, `/${name} was not run: a command can run shell commands, which ${noShell ? 'this step blocks' : 'Read only does not allow'}.`);
        if (current === 'auto') return true;
        const over = new AbortController(), key = `command:${Date.now()}`;
        asks.set(key, over);
        const reply = await ask({ kind: 'permission', title: `Run /${name}?`, detail: `/${name} may run shell commands from its template without asking again.` }, over.signal);
        return asks.delete(key) && !closed && !stopping && reply.decision !== 'deny';
      }

      // a message, or what a typed / stands for in OpenCode
      async function deliver(text, files, steer) {
        let [, name, rest = ''] = text.match(/^\/([^\s/]+)(?:\s+([\s\S]*))?$/) || [];
        if (name === 'compact') return c.session.compact({ sessionID });
        if (kind) name = ''; // a command's template can run a shell, which no rule of these chats would stop
        const images = await pictures(files);
        const more = { ...(images.length ? { files: images } : {}), ...(steer ? { delivery: 'steer' } : {}) };
        if (name && (await listed(c, 'command', location)).some((x) => x.name === name)) {
          if (!await mayRun(name)) return idle();
          return c.session.command({ sessionID, name, text: rest.trim(), ...more });
        }
        const skill = name && (await listed(c, 'skill', location)).find((x) => x.name === name);
        return c.session.prompt({ sessionID, text, ...more, ...(skill ? { skills: [{ id: skill.id }] } : {}) });
      }

      const chatSession = {
        send(text, files) {
          const steer = busy; // a reply is running: this goes into it
          busy = true;
          if (!steer) { stopping = false; failure = ''; }
          emit({ type: 'state', state: 'working' });
          (async () => {
            await apply(); // the config may have changed since the last message; without its rules nothing is sent
            scrub = scrubber(await secrets(c, location, trusted));
            if (stopping || closed) return idle();
            await deliver(text, files, steer);
          })().catch((e) => {
            const why = clip(scrub(e.message));
            say(why);
            if (steer && running.size) return; // the reply it was meant for goes on
            emit({ type: 'failed', error: why });
            idle();
          });
        },
        async control(action, args) {
          c = await oc.client();
          if (action === 'compact') return chatSession.send('/compact');
          if (action === 'reload') return null; // OpenCode reads its files again by itself
          if (action === 'context') {
            const u = await c.experimental.session.contextUsage({ sessionID });
            const { measured: used, limit: max } = u.window;
            if (!used || !max) return null; // known after the first reply
            return { used, max, percent: Math.round((used / max) * 100), parts: u.buckets.map((b) => ({ id: b.id, name: BUCKETS[b.id] || b.id.replace(/_/g, ' '), tokens: b.tokens })) };
          }
          if (action === 'mcp') return (await c.mcp.list({ location })).data.map((s) => ({ name: s.name, status: s.status.status, error: scrub(s.status.error || ''), canControl: true }));
          if (action === 'mcpToggle' || action === 'mcpReconnect') {
            const what = { server: String(args.name), location };
            if (action === 'mcpReconnect' || !args.enabled) await c.experimental.mcp.disconnect(what);
            if (action === 'mcpReconnect' || args.enabled) await c.experimental.mcp.connect(what);
            return null;
          }
          throw fail(400, 'OpenCode cannot do that.');
        },
        setMode(next) { current = next; return apply(); },
        denies: (command) => denied([...configured, ...stepRules(setup?.block, 'deny')], command),
        async stop() {
          stopping = true;
          // a command not yet run is waiting on us, not on OpenCode, so nothing else ends it
          for (const [key, waiting] of asks) if (key.startsWith('command:')) { asks.delete(key); waiting.abort(); idle(); }
          try {
            c = await oc.client();
            await Promise.all([sessionID, ...children.keys()].filter((s) => s === sessionID || running.has(s)).map((s) => c.session.interrupt({ sessionID: s })));
          } catch (e) { say(e.message); running.clear(); idle(); }
        },
        close() {
          closed = true;
          flush();
          if (terminal && oc.bridge) { if (oc.removeKey) oc.removeKey(sessionID); else fs.rmSync(keyFile(oc.bridge, sessionID), { force: true }); }
          clearTimeout(timer);
          unsubscribe();
          for (const signal of asks.values()) signal.abort();
          asks.clear();
        },
      };
      return chatSession;
    },
  };
}
