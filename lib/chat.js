// Chats with Claude, Codex and OpenCode, reached through Homebot's proxy at /agents. Caddy adds the key.
import { said } from './said.js';
import { dropDraft } from './drafts.js';
import { inSpace } from './space.js';
export const PROVIDERS = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };
// what a board step can be set up with beyond agent, model, effort, permissions and skills: only what that agent can keep to one chat
export const STEP_SETUP = { claude: ['system', 'allow', 'block', 'mcp', 'agents', 'turns', 'ownSettings'], codex: ['system'], opencode: ['system', 'allow', 'block'] };
export const METERED = ['claude', 'codex']; // the ones with a subscription and so a limit to show
const MODES = [['ask', 'Ask before acting'], ['edits', 'Allow edits'], ['read', 'Read only / plan'], ['auto', 'Auto']];
// Claude checks what its Auto runs; OpenCode has no such check, so its Auto says so and is confirmed the first time
export const modesFor = (provider) => MODES.filter(([value]) => value !== 'auto' || provider !== 'codex')
  .map(([value, label]) => [value, value === 'auto' && provider === 'opencode' ? `${label} (no safety check)` : value === 'ask' && provider === 'codex' ? 'Edits in its folder, never asks' : label]);
export const needsAutoOk = (provider, mode, confirmed) => provider === 'opencode' && mode === 'auto' && !confirmed;
// a workflow with such a step is confirmed when saved too, however the step got there
export const hasOpencodeAuto = (wf) => wf.nodes.some((n) => n.provider === 'opencode' && n.mode === 'auto');

// the one you used last, if it is still set up; else the first that is. ready: empty while nobody knows
export const startAgent = (stored, ready = []) => {
  const last = PROVIDERS[stored] ? stored : '';
  if (last && (!ready.length || ready.includes(last))) return last;
  return ready.find((p) => PROVIDERS[p]) || last || 'claude';
};

// every step of one agent moved to another: its own models, skills and tool names start over, the extra instructions
// stay. OpenCode works in Auto, unless the step only reads
export const switchSteps = (wf, from, to) => ({ ...wf, nodes: wf.nodes.map((n) => {
  if (n.provider !== from) return n;
  const mode = to === 'opencode' && n.mode !== 'read' ? 'auto' : modesFor(to).some(([m]) => m === n.mode) ? n.mode : 'edits';
  const kept = Object.fromEntries(Object.entries(n).filter(([k]) => k === 'system' || !STEP_SETUP.claude.includes(k)));
  return { ...kept, provider: to, model: '', effort: '', skills: [], mode };
}) });

// [[provider name, its models]], for a picker with more models than a short list holds
export const modelGroups = (models) => [...models.reduce((all, m) => all.set(m.group || '', [...(all.get(m.group || '') || []), m]), new Map())];

// `!` commands travel in the message the way Claude Code writes them, so the agent reads them as terminal output
// what was run or printed cannot close its own block: such a tag gets a backslash, taken off again for showing
const fenced = (text) => String(text).replace(/<(?=\\*\/?bash-)/gi, '<\\');
const unfenced = (text) => String(text).replace(/<\\(?=\\*\/?bash-)/gi, '<');
export const bashBlock = ({ command, output, exit, timedOut }) => `<bash-input>${fenced(command)}</bash-input>\n<bash-stdout>${fenced(output || '')}${timedOut ? '\n[did not finish in a minute]' : exit ? `\n[exit ${exit}]` : ''}</bash-stdout>`;
const BASH = /^\s*<bash-input>([\s\S]*?)<\/bash-input>\s*<bash-stdout>([\s\S]*?)<\/bash-stdout>(?:\s*<bash-stderr>([\s\S]*?)<\/bash-stderr>)?/;
export function splitBash(text) {
  const runs = []; let m;
  while ((m = BASH.exec(text))) { runs.push({ command: unfenced(m[1]), output: unfenced([m[2], m[3]].filter(Boolean).join('\n')) }); text = text.slice(m[0].length); }
  return { runs, text: text.replace(/^\s+/, '') };
}

const ATTACHED = '\n\nAttached files:\n';
// a sent message names its files at the end; shown as chips rather than paths
export function splitAttached(text) {
  const at = text.lastIndexOf(ATTACHED);
  return at < 0 ? { text, files: [] } : { text: text.slice(0, at), files: text.slice(at + ATTACHED.length).split('\n').filter(Boolean) };
}
// a message an act element sent ends with the element's tool call id (agents/workspace.js adds it); { text, answers }
const ANSWER = /\n\n<answer-to>([\w.:-]{1,200})<\/answer-to>$/;
export function splitAnswer(text) {
  const m = ANSWER.exec(text);
  return m ? { text: text.slice(0, m.index), answers: m[1] } : { text, answers: '' };
}
// queued messages that Stop puts back in the box: not an element's answer, whose words could then be sent as a command
export const backInBox = (queued) => queued.map((q) => splitAnswer(q.text)).filter((a) => !a.answers).map((a) => a.text);
// text that came from outside (shared from another app) joins the box without becoming, or joining, a ! or / command
export function joinOutside(old, words) {
  if (!words) return old;
  const safe = /^\s*[!/]/.test(words) ? `Shared text:\n${words}` : words;
  if (!old) return safe;
  return /^\s*[!/]/.test(old) ? `${safe}\n${old}` : `${old}\n${safe}`;
}
// an ask_form field: its label and options on one line, and a box that shows all of a long or many-lined default
export const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim();
export const longDefault = (text) => text.length > 30 || /[\r\n\u2028\u2029]/.test(text);
// a drop on a board column moves only a ticket of that board: whatever else was dragged is not an id
export const movable = (tickets, id) => !!tickets?.some((t) => t.id === id);
// uploads are saved as <8 hex>-<name>
export const fileName = (path) => path.split('/').pop().replace(/^[0-9a-f]{8}-/, '');

export async function uploadFile(file, session = '') {
  let response;
  try {
    response = await fetch(`/agents/api/uploads?name=${encodeURIComponent(file.name || 'pasted.png')}${session ? `&session=${encodeURIComponent(session)}` : ''}`, { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' } });
  } catch { throw new Error('Can’t reach the agent service.'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(said(data, 'The file could not be uploaded.'));
  return data.path;
}
const STATE = { needs: 'blocked' };

export async function agentApi(path, body, where) {
  let response;
  try {
    // what the set-up screens ask is of the workspace chosen
    response = await fetch(`/agents/api/${/^(config|opencode)\//.test(path) ? inSpace(path, where) : path}`, {
      method: body ? 'POST' : 'GET', cache: 'no-store', signal: AbortSignal.timeout(70000),
      headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
  } catch { throw new Error('Can’t reach the agent service.'); }
  if (response.status === 401) location.reload();
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(said(data, 'Can’t reach the agent service.')), { status: response.status });
  const closed = /^sessions\/([^/]+)\/close$/.exec(path); // every place that closes a chat comes through here
  if (closed) dropDraft(closed[1]);
  return data;
}

export function resetsIn(at, now) {
  const mins = Math.ceil((at - now) / 60_000);
  if (mins <= 0) return 'now';
  const days = Math.floor(mins / 1440), hours = Math.floor((mins % 1440) / 60);
  return days ? `${days}d ${hours}h` : hours ? `${hours}h ${mins % 60}m` : `${mins}m`;
}

export const eventsUrl = (id) => `/agents/api/chats/${id}/events`;

export function applyEvent(view, e) {
  if (e.type === 'snapshot') {
    // after a reconnect, older messages you had already fetched stay in front
    const first = e.items.find((i) => !i.parent)?.id;
    const from = view ? view.items.findIndex((i) => i.id === first) : -1;
    return { items: from > 0 ? [...view.items.slice(0, from), ...e.items] : e.items, older: from > 0 ? view.older : e.older || '',
      asks: e.asks, state: e.state, since: e.since || 0, mode: e.mode, queue: e.queue || [], account: e.account || '' };
  }
  if (view && e.type === 'queue') return { ...view, queue: e.queue };
  if (!view) return view;
  if (e.type === 'account') return { ...view, account: e.label };
  if (e.type === 'older') {
    const have = new Set(view.items.map((i) => i.id));
    return { ...view, items: [...e.items.filter((i) => !have.has(i.id)), ...view.items], older: e.older };
  }
  if (e.type === 'item') {
    const at = view.items.findIndex((i) => i.id === e.item.id);
    const had = view.items[at]?.inside;
    const item = had && !e.item.inside ? { ...e.item, inside: had } : e.item;
    return { ...view, items: at < 0 ? [...view.items, item] : view.items.with(at, item) };
  }
  // what a subagent did, fetched when its card was opened; what arrived live meanwhile is newer
  if (e.type === 'inside') {
    const here = new Map(view.items.filter((i) => i.parent === e.parent).map((i) => [i.id, i]));
    const fetched = e.items.map((i) => ({ ...i, ...here.get(i.id) }));
    for (const i of e.items) here.delete(i.id);
    const rest = view.items.filter((i) => i.parent !== e.parent).map((i) => (i.id === e.parent ? { ...i, inside: { ...i.inside, loaded: true } } : i));
    return { ...view, items: [...rest, ...fetched, ...here.values()] };
  }
  if (e.type === 'delta') return { ...view, items: view.items.map((i) => (i.id === e.id ? { ...i, text: i.text + e.text } : i)) };
  if (e.type === 'asks') return { ...view, asks: e.asks };
  // since: when this reply began, to say how long it has taken
  if (e.type === 'state') return { ...view, state: e.state, since: e.state !== 'working' ? 0 : view.since || Date.now() };
  return view;
}

// side chats are not agents of their own: they live in a sheet over their chat
export const agentsOf = (sessions) => sessions.filter((s) => !s.side).map((s) => ({
  key: s.id, session: s.id, agent: PROVIDERS[s.provider] || 'Ticket', label: s.name, state: STATE[s.state] || s.state, line: s.line, since: STATE[s.state] || s.state, chat: true,
}));

// "" for the library's own folder, null for a folder outside it
export function relOf(hostRoot, folder) {
  return (folder.replace(/\/+$/, '') === hostRoot.replace(/\/+$/, '') ? '' : libraryPath(hostRoot, folder));
}

export const projectFor = (projects, cwd) => projects.filter((p) => p.cwd && (cwd === p.cwd || cwd.startsWith(`${p.cwd.replace(/\/$/, '')}/`))).sort((a, b) => b.cwd.length - a.cwd.length)[0];

// test runs and scheduled jobs: kept, but out of the way. A project made inside /tmp keeps its own.
export const isClutter = (chat, projects) => chat.title?.startsWith('[cron:')
  || (/^\/tmp(\/|$)/.test(chat.cwd || '') && !projectFor(projects.filter((p) => p.cwd?.startsWith('/tmp/')), chat.cwd));

export function latestByProject(projects, chats) {
  const latest = new Map();
  for (const chat of [...chats].sort((a, b) => b.updated - a.updated)) {
    const id = !chat.archived && !isClutter(chat, projects) && projectFor(projects, chat.cwd)?.id;
    if (id && !latest.has(id)) latest.set(id, chat);
  }
  return latest;
}

// the order projects are shown in: favourites first, then your own order; hidden ones only when asked for
export const shownProjects = (projects, all = false) => [...projects.filter((p) => p.fav), ...projects.filter((p) => !p.fav)].filter((p) => all || !p.hidden);

// the list after `action` on one project: 'fav' and 'hide' toggle, 'up' and 'down' swap with the neighbour in the same group
export function arrange(projects, id, action) {
  const at = projects.findIndex((p) => p.id === id);
  if (at < 0) return projects;
  const flip = (key) => projects.map((p, i) => { if (i !== at) return p; const { [key]: was, ...rest } = p; return was ? rest : { ...rest, [key]: true }; });
  if (action === 'fav') return flip('fav');
  if (action === 'hide') return flip('hidden');
  const peers = projects.filter((p) => !p.hidden && !!p.fav === !!projects[at].fav);
  const to = projects.findIndex((p) => p.id === peers[peers.findIndex((q) => q.id === id) + (action === 'up' ? -1 : 1)]?.id);
  if (to < 0) return projects;
  const next = [...projects];
  [next[at], next[to]] = [next[to], next[at]];
  return next;
}

export function newProject(projects, label, cwd) {
  const base = label.toLowerCase().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 56) || 'project';
  let id = base;
  for (let n = 2; projects.some((p) => p.id === id); n++) id = `${base}-${n}`;
  return { id, label: label.trim(), cwd };
}

// where an agent's file sits in the library, or null if it is outside it
export function libraryPath(hostRoot, file, cwd = '') {
  const root = hostRoot.replace(/\/$/, '');
  const parts = [];
  for (const p of (file.startsWith('/') ? file : `${cwd}/${file}`).split('/')) {
    if (p === '..') parts.pop(); else if (p && p !== '.') parts.push(p);
  }
  const full = `/${parts.join('/')}`;
  return full.startsWith(`${root}/`) ? full.slice(root.length + 1) : null;
}

// where a show_image picture loads from: a small data: image as it is, a library file through /api/raw (which checks
// the path again), a web address only as a link; anything else ({}) is not shown
export function imageSource(hostRoot, src, cwd = '') {
  if (/^data:image\/(png|jpeg|gif|webp);base64,/.test(src)) return { url: src };
  if (/^https?:/i.test(src)) return { link: src };
  if (/^[a-z][\w+.-]*:/i.test(src)) return {};
  const rel = libraryPath(hostRoot, src, cwd);
  return rel ? { url: `/api/raw?path=${encodeURIComponent(rel)}` } : {};
}

// where a link in an agent's reply may lead
export function linkTarget(hostRoot, href, cwd = '', home = '') {
  if (/^(https?|mailto):/i.test(href)) return { url: href };
  if (!href || /^([a-z][\w+.-]*:\D|\/\/|#)/i.test(href)) return {};
  let name = href.replace(/#.*$/, '').replace(/(:\d+)+$/, '');
  try { name = decodeURIComponent(name); } catch {}
  if (name.startsWith('~/')) { if (!home) return {}; name = home + name.slice(1); }
  const file = libraryPath(hostRoot, name, cwd);
  return file ? { file } : {};
}

const FILE_NAME = /(\.(md|mdx|txt|rst|log|jsx?|mjs|cjs|tsx?|py|go|rs|java|kt|c|h|cpp|hpp|cs|php|rb|swift|sh|html?|css|scss|jsonc?|ya?ml|toml|xml|sql|ini|conf|env|lock|gradle|diff|patch|csv|tsv|ipynb|vue|svelte|pdf|png|jpe?g|gif|webp|svg|mp4|webm|mov|mp3|wav|m4a|apk|zip|gz|tar|docx|xlsx|pptx|service)|(^|\/)(Dockerfile|Makefile|Caddyfile|LICENSE|README))$/i;

// does this read as a file or folder on the server? (not a command, a web path or a package name)
export function pathLike(text) {
  const name = text.replace(/(:\d+)+$/, '');
  const rooted = /^(~\/|\/(?!\/))/.test(name);
  if (!name || /\n|:|^-|^\/\//.test(name) || (/\s/.test(name) && (!rooted || / -/.test(name)))) return false;
  if (/^(~\/|\/home\/)/.test(name)) return true;
  if (name.endsWith('/')) return /^[^@].*\/[^/]+\/$/.test(name);
  return FILE_NAME.test(name);
}

// in prose: something with a slash, standing on its own
const IN_TEXT = /(?<![^\s([{"'“])(?:~\/|\.{0,2}\/)?(?:[\w.@+-]+\/)+[\w.@+-]*(?::\d+)*|(?<![^\s([{"'“])\/home\/[\w.@+-]+/g;
const asLink = (url, child) => ({ type: 'link', url, children: [child] });
const bare = (path) => path.replace(/(:\d+)+$/, ''); // "a.js:12" would read as an address of kind "a.js:"

function split(value) {
  const out = [];
  let done = 0;
  for (const m of value.matchAll(IN_TEXT)) {
    const found = m[0].replace(/[.]+$/, '');
    if (!pathLike(found)) continue;
    if (m.index > done) out.push({ type: 'text', value: value.slice(done, m.index) });
    out.push(asLink(bare(found), { type: 'text', value: found }));
    done = m.index + found.length;
  }
  if (!out.length) return [{ type: 'text', value }];
  if (done < value.length) out.push({ type: 'text', value: value.slice(done) });
  return out;
}

// a remark plugin: paths and addresses an agent writes become links
export const linkPaths = () => function visit(node) {
  if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text') return split(child.value);
    if (child.type === 'inlineCode') {
      if (/^https?:\/\/\S+$/.test(child.value)) return [asLink(child.value, child)];
      return [pathLike(child.value) ? asLink(bare(child.value), child) : child];
    }
    visit(child);
    return [child];
  });
};

export function toolKind(name) {
  if (/^(Bash|Run|BashOutput|KillShell)$/.test(name)) return 'shell';
  if (/^(Edit|Write|MultiEdit|NotebookEdit|Edit files)$/.test(name)) return 'edit';
  if (/^(Read|NotebookRead)$/.test(name)) return 'read';
  if (/^(Grep|Glob|LS|ToolSearch)$/.test(name)) return 'search';
  if (/^(WebFetch|WebSearch|Web search)$/.test(name)) return 'web';
  if (/^(Task|Agent|TodoWrite|Skill)/.test(name)) return 'task';
  return /^mcp__|: /.test(name) ? 'mcp' : 'other';
}

// paths inside the chat's folder are shown from it, the home folder as ~
export function shortened(text, cwd) {
  const inside = cwd && cwd !== '/' ? text.split(`${cwd.replace(/\/$/, '')}/`).join('') : text;
  return inside.replace(/(^|[\s='"])\/home\/[^/\s'"]+(?=\/)/g, '$1~');
}

// the transcript as rows, in the order things happened: the steps between two messages (or elements) are one fold, where they ran
export function transcript(items, thinking) {
  const rows = [];
  const step = (i) => (i.kind === 'tool' && !i.agent) || i.kind === 'thinking'; // a subagent stays in view
  const shown = items.filter((i) => !i.parent && (thinking || i.kind !== 'thinking') && !(i.kind === 'assistant' && !i.text)).map(unmark);
  const add = (row) => { rows.push(row); fold = null; }; // what is shown ends the fold before it
  let fold = null;
  shown.forEach((i, at) => {
    if (!step(i)) add({ id: i.id, user: i.kind === 'user', item: i });
    else if (fold) fold.steps.push(i);
    else { add({ id: i.id, user: false, steps: [i] }); fold = rows.at(-1); }
    // what a show_* tool drew stays in view, where its step was (a refused call draws nothing)
    if (i.ui?.tool?.startsWith('show_') && i.status === 'ok') add({ id: `${i.id}:ui`, user: false, ui: i.ui });
    // an app being built or created shows while it runs, and how it ended
    if (i.ui?.tool?.startsWith('app_')) add({ id: `${i.id}:ui`, user: false, ui: { tool: i.ui.tool, data: { ...i.ui.data, status: i.status, output: i.output } } });
    // an ask_* element is open (answer null) until you send a message; that message answers it if the element sent it
    if (i.ui?.tool?.startsWith('ask_') && i.status === 'ok') {
      const next = shown.slice(at + 1).find((x) => x.kind === 'user');
      add({ id: `${i.id}:ui`, user: false, ui: i.ui, act: i.id, answer: !next ? null : next.answers === i.id ? { text: next.text } : { none: true } });
    }
  });
  return rows;
}

// a user message without its act element's mark, as { ...item, text, answers }; the same object each time, so its row is not redrawn
const unmarked = new WeakMap();
function unmark(i) {
  if (i.kind !== 'user') return i;
  if (!unmarked.has(i)) { const { text, answers } = splitAnswer(i.text || ''); unmarked.set(i, answers ? { ...i, text, answers } : i); }
  return unmarked.get(i);
}

// done once, done # times, under way, not allowed yet
const DID = {
  shell: ['ran a command', 'ran # commands', 'running a command', 'wants to run a command'], edit: ['edited a file', 'edited # files', 'editing a file', 'wants to edit a file'],
  read: ['read a file', 'read # files', 'reading a file', 'wants to read a file'], search: ['searched', 'searched # times', 'searching', 'wants to search'],
  web: ['looked online', 'looked online # times', 'looking online', 'wants to look online'], task: ['planned', 'planned', 'planning', 'wants to plan'],
  mcp: ['used a tool', 'used # tools', 'using a tool', 'wants to use a tool'], other: ['used a tool', 'used # tools', 'using a tool', 'wants to use a tool'],
};
// asking: a permission is waited for, so what has not ended has not happened either
export function stepSummary(items, asking = false) {
  const kinds = new Map(), now = new Set();
  for (const i of items) {
    if (i.kind !== 'tool') continue;
    const kind = toolKind(i.name);
    if (i.status === 'running') { now.add(DID[kind][asking ? 3 : 2]); continue; }
    // reading or editing the same file twice is still one file
    kinds.set(kind, (kinds.get(kind) || new Set()).add((kind === 'read' || kind === 'edit') && i.files?.[0] ? i.files[0] : i.id));
  }
  const text = [...[...kinds].map(([kind, seen]) => DID[kind][seen.size > 1 ? 1 : 0].replace('#', seen.size)), ...now].join(', ');
  if (!text && items.every((i) => i.kind === 'thinking')) return 'Thinking';
  return text ? text[0].toUpperCase() + text.slice(1) : `${items.length} ${items.length === 1 ? 'step' : 'steps'}`;
}

// A command that deletes, overwrites, becomes root or runs what it downloads: it is read in its chat before it is allowed, never from a list.
// shortcut: known shapes only, so a script that does the same is not seen; the chat's own card always shows the whole command.
const RISKY = [/\b(rm|rmdir|shred|sudo|doas|mkfs[.\w]*|dd|truncate|shutdown|reboot|unlink)\b/, /\|\s*(?:\w+=\S*\s+)*(?:\S*\/)?(?:ba|z|da|k|fi)?sh\b/, /\|\s*(?:\S*\/)?(?:python\d?|node|perl|ruby)\b/, /\b(?:ba|z|da)?sh\s+(?:-c\s+)?["']?(?:<\(|\$\()/, /\beval\b/,
  /\bfind\b.*-(?:delete|exec)\b/s, /\bgit\b.*(?:\bpush\b.*(?:--force|\s-f\b|--delete|\s\+)|reset\s+--hard|\bclean\b|checkout\s+--|\brestore\b|branch\s+-D)/s, /\b(?:drop|truncate)\s+(?:table|database|schema)\b|\bdelete\s+from\b/i,
  /\b(?:chmod|chown)\s+(?:-\w*R|--recursive)/, /\b(?:docker|podman)\b.*\b(?:rm|rmi|prune|down)\b/s, /\bkill(?:all)?\b|\bpkill\b/, /\bsystemctl\s+(?:stop|disable|mask)\b/, />\s*\/(?:dev\/(?!null\b|std)|etc\/)/];
export const risky = (command = '') => RISKY.some((shape) => shape.test(command));

// "2m", "3h": when a session last moved
export function ago(at, now) {
  if (!at) return '';
  const mins = Math.floor((now - at) / 60_000);
  return mins < 1 ? 'now' : mins < 60 ? `${mins}m` : mins < 1440 ? `${Math.floor(mins / 60)}h` : `${Math.floor(mins / 1440)}d`;
}

// what each subagent did, by the call that started it
export function insideOf(items) {
  const inside = new Map();
  for (const i of items) if (i.parent) inside.set(i.parent, [...(inside.get(i.parent) || []), i]);
  return inside;
}

// subagents and background commands, running ones first, newest first
export const tasksOf = (items) => items.filter((i) => i.agent || i.kind === 'task').reverse().sort((a, b) => (b.status === 'running') - (a.status === 'running'));

// the agent's own list of steps: written whole (TodoWrite) or built up (TaskCreate and TaskUpdate); else an approved plan
export function planOf(items) {
  let steps = [], text = '', made = new Map();
  for (const i of items) {
    if (i.parent) continue;
    if (i.todos) { steps = i.todos; made = new Map(); }
    if (i.plan) text = i.plan;
    if (i.todo && !i.todo.id) { const id = i.output?.match(/#(\d+)/)?.[1] || String(made.size + 1); made.set(id, { text: i.todo.subject, status: 'pending' }); }
    if (i.todo?.id && made.has(i.todo.id)) {
      if (i.todo.status === 'deleted') made.delete(i.todo.id);
      else made.set(i.todo.id, { text: i.todo.subject || made.get(i.todo.id).text, status: i.todo.status || made.get(i.todo.id).status });
    }
  }
  if (made.size) steps = [...made.values()];
  return { steps, text: steps.length ? '' : text };
}

export function agentStats(item, inside = []) {
  const tools = item.agent.tools ?? Math.max(item.inside?.tools || 0, inside.filter((i) => i.kind === 'tool').length);
  const seconds = item.agent.ms ? Math.round(item.agent.ms / 1000) : 0;
  return [`${tools} ${tools === 1 ? 'tool' : 'tools'}`, seconds && (seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`)].filter(Boolean).join(' · ');
}

export function changeCounts(changes) {
  const lines = (changes?.diff || '').split('\n');
  return { files: (changes?.status || '').split('\n').filter((l) => l && !l.startsWith('##')).length,
    added: lines.filter((l) => /^\+(?!\+\+)/.test(l)).length, removed: lines.filter((l) => /^-(?!--)/.test(l)).length };
}

// a command line as a shell would split it, without running one
export const splitCommand = (line) => [...line.matchAll(/(?:"([^"]*)"|'([^']*)'|[^\s"'])+/g)].map(([word]) => word.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));

// `/plugin …` and `/mcp …` belong to the terminal's own screens, which a chat does not have: Homebot does them.
// Returns null for anything the agent should get.
const PLUGIN_USE = 'Try /plugin install name@marketplace (or uninstall, enable, disable, update), or /plugin marketplace add owner/repo.';
const MCP_USE = 'Try /mcp add name -- command …, /mcp add --transport http name https://…, or /mcp remove name.';
// /ticket (New ticket): what the agent is asked, so it turns the chat into one ticket, which you then say yes to
export const TICKET = /^\/ticket(?:\s+([\s\S]*))?$/;
export const ticketAsk = (more) => `Turn this conversation into one well-formed ticket for this project's board. Work out what I want from what we said, then call ticket_create once, with a clear title, a description that says what it is, why, and what done looks like, a type, story points if the type uses them, and a priority. I will see the whole ticket and answer Create or No.${more ? `\n\nAlso: ${more}` : ''}`;

// whether a picture is attached that the chosen model cannot look at
export const noImages = (models = [], model, files) => models.find((m) => m.value === (model || ''))?.images === false && files.some((f) => /\.(png|jpe?g|gif|webp)$/i.test(f.name));

// /clear, /model, /effort and /rename change what Homebot shows, so Homebot does them: Claude's own would leave the picker or the
// name behind, and /clear would move the chat to a new transcript Homebot does not follow. null: send it to Claude.
// models: the catalog's ({ value, label, short, efforts }); model: the chat's current one ('' is the default)
export function sessionCommand(text, provider, models = [], model = '') {
  if (provider !== 'claude' && provider !== 'opencode') return null;
  const m = text.trim().match(/^\/(clear|new|reset|model|effort|rename|name)(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  const arg = (m[2] || '').trim();
  if (['clear', 'new', 'reset'].includes(m[1])) return { clear: arg };
  // Claude says what is set and takes what the picker does not list; OpenCode would hand the words to the model
  const pass = (error) => (provider === 'claude' ? null : { error });
  if (!arg) return pass(`Give a value after /${m[1]}, or use the controls below the message box.`);
  if (m[1] === 'rename' || m[1] === 'name') return { set: { name: arg } };
  const want = arg.toLowerCase();
  if (m[1] === 'model') {
    const found = models.find((x) => [x.value, x.short, x.label].some((n) => n && n.toLowerCase() === want)) || (want === 'default' ? models.find((x) => x.value === '') : null);
    return found ? { set: { model: found.value } } : pass('No model by that name. Pick one below the message box.'); // unlisted ones (opusplan, sonnet[1m]…) go to Claude
  }
  const efforts = models.find((x) => x.value === model)?.efforts || [];
  if (want === 'default') return { set: { effort: '' } };
  return efforts.includes(want) ? { set: { effort: want } } : { error: efforts.length ? `This model takes: ${efforts.join(', ')}, or default.` : 'This model has no effort levels.' };
}

export function homebotCommand(text, provider, cwd) {
  const m = text.trim().match(/^\/(plugins?|mcp)(?:\s+([\s\S]*))?$/);
  if (!m || (m[1] !== 'mcp' && provider !== 'claude') || provider === 'opencode') return null;
  const words = splitCommand(m[2] || '');
  const [verb, ...rest] = words;
  if (m[1] !== 'mcp') {
    if (!verb || verb === 'list') return { open: 'plugins' };
    if (['install', 'uninstall', 'enable', 'disable', 'update'].includes(verb)) return rest.length === 1 ? { plugin: { action: verb, id: rest[0] } } : { error: `Give the plugin’s name: /plugin ${verb} name@marketplace` };
    if (verb === 'marketplace') {
      const [what, arg] = rest;
      if (!what || what === 'list') return { open: 'plugins' };
      if (what === 'add' && arg) return { plugin: { action: 'marketplaceAdd', source: arg } };
      if ((what === 'remove' || what === 'update') && arg) return { plugin: { action: what === 'remove' ? 'marketplaceRemove' : 'marketplaceUpdate', id: arg } };
    }
    return { error: PLUGIN_USE };
  }
  if (!verb || verb === 'list') return { open: 'mcp' };
  if (verb === 'remove') return rest.length === 1 ? { mcpRemove: rest[0] } : { error: MCP_USE };
  if (verb !== 'add') return { error: MCP_USE };
  const env = {}, headers = {};
  let name = '', type = '', scope = 'local', tail = [];
  for (let at = 0; at < rest.length; at++) {
    const word = rest[at];
    if (word === '--') { tail = rest.slice(at + 1); break; }
    if (word.startsWith('-')) {
      const value = rest[++at] || '';
      if (word === '-t' || word === '--transport') type = value;
      else if (word === '-s' || word === '--scope') scope = value;
      else if (word === '-e' || word === '--env') Object.assign(env, pairs(value, '='));
      else if (word === '-H' || word === '--header') Object.assign(headers, pairs(value, ':'));
      else return { error: `Homebot does not know ${word}. ${MCP_USE}` };
    } else if (!name) name = word;
    else { tail = rest.slice(at); break; }
  }
  if (!name || !tail.length) return { error: MCP_USE };
  type ||= /^https?:\/\//.test(tail[0]) ? 'http' : 'stdio';
  const local = type === 'stdio';
  return { mcpAdd: { name, type, command: local ? tail[0] : '', args: local ? tail.slice(1) : [], url: local ? '' : tail[0], env, headers, agents: [provider], scope, cwd } };
}

// does what homebotCommand read, and says what happened
// what a chat does is your own, whatever workspace the screens show
export async function runHomebotCommand(c, provider, cwd, api = (path, body) => agentApi(path, body, '')) {
  const later = 'Open chats pick it up at your next message.';
  if (c.plugin) { await api('config/plugins', c.plugin); return `Done: plugin ${c.plugin.action}. ${later}`; }
  if (c.mcpAdd) { await api('config/mcp', c.mcpAdd); return `Added ${c.mcpAdd.name}. ${later}`; }
  const found = (await api('config/mcp')).servers.filter((s) => s.agent === provider && s.name === c.mcpRemove && (s.scope === 'user' || s.cwd === cwd));
  if (!found.length) throw new Error(`No server called ${c.mcpRemove} here.`);
  if (found.length > 1) throw new Error(`There is more than one ${c.mcpRemove}. Remove the one you mean on the Connectors page.`);
  const [{ agent, name, scope, cwd: folder }] = found;
  await api('config/mcp/remove', { agent, name, scope, cwd: folder });
  return `Removed ${name}. ${later}`;
}

// "NAME=value" or "Name: value", one per line
export const pairs = (text, mark) => Object.fromEntries(text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
  const at = l.indexOf(mark);
  return at < 0 ? [l, ''] : [l.slice(0, at).trim(), l.slice(at + 1).trim()];
}));
