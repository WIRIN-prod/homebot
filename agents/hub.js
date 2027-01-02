// The live chats. Providers own the history; this only holds what is running or waiting for you.
import { begin, current, within } from '../lib/trace.js';
import { cut } from '../lib/title.js';
import crypto from 'node:crypto';
import { fail } from './check.js';
import { NEEDS_YOU } from './terminal.js';
import { host } from './places.js';
import { ASKED, check, imagePaths } from './ui-tools.js';

const PAGE = 100; // messages and steps sent to a screen at a time
const KEEP_INSIDE = 200; // and of each subagent's own
const ASK_IN_LIST = 500; // a longer request is only answered in the chat, where all of it shows
// how far each mode lets an agent go, to tell a tightening
const REACH = { read: 0, ask: 1, edits: 2, auto: 3 };
// the terminal's line editor acts on these, and direction marks reorder what is shown: the card would not be what runs
const HIDDEN = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
// on an approval card, a mark that reorders text is shown as its code
const MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const visible = (v) => (typeof v === 'string' ? v.replace(MARKS, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
  : Array.isArray(v) ? v.map(visible) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, visible(x)])) : v);
const GONE = 'The original chat was deleted, so this copy can only be read.';

const firstWords = (chat) => cut([...chat.items.values()].find((i) => i.kind === 'user')?.text || '');
const byParent = (items) => {
  const inside = new Map();
  for (const i of items) if (i.parent) inside.set(i.parent, [...(inside.get(i.parent) || []), i]);
  return inside;
};
// a card says how much is inside it, which is only sent when it is opened
const counted = (item, inside) => {
  const own = inside.get(item.id);
  return own ? { ...item, inside: { steps: own.length, tools: own.filter((i) => i.kind === 'tool').length } } : item;
};

// one page of the conversation: the newest, or what came before `before`.
// Cards and background tasks inside a subagent come too, for the session panel
function page(items, before) {
  const inside = byParent(items);
  const tops = items.filter((i) => !i.parent);
  const end = before ? Math.max(tops.findIndex((i) => i.id === before), 0) : tops.length;
  const start = Math.max(end - PAGE, 0);
  const kept = new Set(tops.slice(start, end).map((i) => i.id));
  const walk = (id) => {
    for (const child of (inside.get(id) || []).slice(-KEEP_INSIDE)) {
      if (child.agent || child.kind === 'task') kept.add(child.id);
      walk(child.id);
    }
  };
  for (const id of [...kept]) walk(id);
  return { items: items.filter((i) => kept.has(i.id)).map((i) => counted(i, inside)), older: start ? tops[start].id : '' };
}

// what a list shows under a chat: the words, without the markdown around them
// a reply as one line for previews and phone notices: no code blocks or bullets, a heading ends with a colon
const flat = (text) => text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`#>\[\]]+/g, '').replace(/\s+/g, ' ').replace(/^:\s*/, '').trim();
export const plain = (text) => flat(text.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/^\s*#+\s+(.*?)[\s:.]*$/gm, '$1:').replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+/gm, ''))
  || flat(text.replace(/```\w*/g, ' ')); // a reply that is only code shows the code

// a tool's name on a span: only the agents' own and Homebot's; any other could be named after what it is for
const BUILTIN = new Set(['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Agent', 'Task', 'TodoWrite', 'Skill']);
const toolName = (name = '') => { const n = String(name).replace(/^homebot: /, 'mcp__homebot__'); return BUILTIN.has(n) || /^mcp__homebot__\w+$/.test(n) ? n : n.startsWith('mcp__') ? 'mcp' : 'other'; };

export function createHub(providers, { idleMs = 600_000, cacheMs = 5000, uploads = '', store = null, quietMs = 120_000, terminal = host, bridge = null, notify = null, apps = null, away = false } = {}) {
  let forChat = null; // guardApps
  let gate = null; // before
  const lists = new Map();
  const listed = (name) => {
    const hit = lists.get(name);
    if (hit && Date.now() - hit.at < cacheMs) return hit.value;
    const value = providers[name].list();
    lists.set(name, { at: Date.now(), value });
    value.catch(() => lists.delete(name));
    return value;
  };
  const live = new Map(), watchers = new Map();
  const ended = new Map(); // how a chat's last reply ended: 'done' (until it is opened) or 'limited' (stopped by the usage limit, until the next message)
  let queued = 0;
  const answered = new Set(); // ask ids that got their answer, so a second one is told so
  const catalogs = new Map(), usages = new Map();
  const read = new Map(); // the last chats shown, newest last
  const takers = []; // who knows which chat ids are in use
  const taken = (key) => live.has(key) || takers.some((t) => t(key));
  const remember = (key, version, items) => { read.delete(key); read.set(key, { version, items }); if (read.size > 20) read.delete(read.keys().next().value); };
  let syncing = false;
  let known = () => undefined; // set by the workspace: the conversations that are open sessions
  const enders = []; // told how each reply ended: refused for the usage limit, failed with what error, or neither
  const tellers = []; // see onNews
  const askless = []; // see noAsks
  let spent = null; // see onUsage
  let charge = null; // see budget
  const unattended = (chat) => askless.some((f) => f(chat.key));
  const split = (key) => { const at = key.indexOf(':'); return [providers[key.slice(0, at)], key.slice(at + 1), key.slice(0, at)]; };
  const tell = (key, event) => { if (key) for (const fn of watchers.get(key) || []) fn(event); };
  const snapshot = (items, chat) => ({ type: 'snapshot', ...page(items), queue: chat?.queue || [], asks: chat ? [...chat.asks.values()].map((a) => a.ask) : [], state: chat?.working ? 'working' : 'idle', ...(chat?.working && chat.since ? { since: chat.since } : {}), mode: chat?.mode || 'ask', ...(chat?.account ? { account: chat.account } : {}) });
  const askList = (chat) => tell(chat.key, { type: 'asks', asks: [...chat.asks.values()].map((a) => a.ask) });

  async function info(key) {
    const [provider, id, name] = split(key);
    const pinned = provider && known(key);
    if (pinned) return { ...pinned, id, provider: name };
    const found = provider && (await provider.list()).find((c) => c.id === id);
    if (found) return { ...found, provider: name };
    const copy = provider && await db('chat', key); // older than the agent lists, or deleted by it
    if (!copy) throw fail(404, 'No such chat.');
    return { ...copy, provider: name, ...(copy.gone ? { archived: true } : {}) };
  }

  // without the database, or with it down, everything still comes from the agents' files
  async function db(what, ...args) {
    if (!store) return null;
    try { return await store[what](...args); }
    catch (e) { console.error(`database: ${e.message}`); return null; }
  }
  // which state the agent's own record is in: '' unknown, null deleted
  async function version(key) {
    const [provider, id] = split(key);
    try { return provider.version ? await provider.version(id) : ''; }
    catch { return ''; }
  }
  // a chat that is not running: from memory, then the database, then the agent's files
  async function history(key) {
    const now = await version(key);
    const cached = read.get(key);
    if (cached && now && cached.version === now) return cached.items;
    let copy = now !== '' && await db('load', key, now ?? undefined);
    if (copy && now === undefined && !copy.length) copy = null; // kept before its first reply ended: the agent has it
    if (copy) { remember(key, now, copy); return copy; }
    const [provider, id] = split(key);
    const items = await provider.history(id);
    remember(key, now, items);
    if (now && store) info(key).then((meta) => db('save', key, meta, now, items), () => {}); // not waited for
    return items;
  }
  const itemsOf = async (key) => {
    if (live.has(key)) return [...live.get(key).items.values()];
    if (read.has(key)) return read.get(key).items;
    await info(key);
    return history(key);
  };

  // for agents that do not read their files at every look (workspaces): what was said is kept as each reply ends
  function keep(chat) {
    const items = [...chat.items.values()];
    info(chat.key).then((meta) => db('save', chat.key, { ...meta, cwd: chat.cwd }, 'kept', items)).catch((e) => console.error(`copying ${chat.key}: ${e.message}`));
  }

  // what a turn holds of the budgets, given back when it is over
  function free(chat) { chat.turn++; chat.hold?.(); chat.hold = null; }
  async function hold(chat) {
    if (!charge) return;
    free(chat);
    const turn = chat.turn, release = await charge(chat, true);
    if (chat.turn === turn) chat.hold = release; else release?.(); // it ended while we asked
  }
  // stopped for a budget: what waits in the queue stays, and is refused in its turn
  function halt(chat, why) {
    if (chat.halted === chat.turn) return;
    chat.halted = chat.turn;
    note(chat, why);
    chat.session?.stop();
  }

  function settle(chat) {
    free(chat);
    chat.working = false;
    for (const a of chat.asks.values()) a.resolve({ decision: 'deny' });
    chat.asks.clear();
  }

  // an idle conversation that is not an open session gives its process back; the next message resumes it
  function rest(chat) {
    clearTimeout(chat.timer);
    if (known(chat.key)) return;
    chat.timer = setTimeout(() => { if (!chat.working && !chat.asks.size && !known(chat.key)) { chat.session?.close(); live.delete(chat.key); } }, idleMs);
    chat.timer.unref?.();
  }

  // puts a question to the person and waits for the answer
  function raise(chat, asked, signal) {
    const ask = asked.kind === 'permission' ? visible(asked) : asked;
    // an OpenCode step in Auto never waits: what is asked about whatever the mode (sudo, deleting an app) is refused there
    if (ask.stay && chat.provider === 'opencode' && chat.mode === 'auto' && unattended(chat)) return Promise.resolve({ decision: 'deny', message: 'Not allowed: this needs a person, and nobody watches a ticket’s step.' });
    return new Promise((resolve) => {
      const id = `ask-${crypto.randomUUID()}`; // unguessable and new after a restart, so an old button answers nothing else
      const answer = (reply) => { chat.asks.delete(id); resolve(reply); };
      chat.asks.set(id, { ask: { ...ask, id }, resolve: answer });
      signal?.addEventListener('abort', () => { answer({ decision: 'deny' }); askList(chat); }, { once: true });
      askList(chat);
      if (chat.asks.size === 1) tellPage(chat, 'blocked'); // more at once are one notice: the chat needs you
      tellPhone(chat, 'needs', ask.kind === 'question' ? (ask.questions?.[0]?.question || ask.title) : `${ask.title} ${ask.detail || ''}`.trim());
    });
  }
  // a message to your phone; never allowed to break the chat
  const tellPhone = (chat, kind, text) => { try { Promise.resolve(notify?.({ kind, chat: chat.key, title: chat.title || firstWords(chat) || 'Chat', text })).catch(() => {}); } catch {} };
  const tellPage = (chat, kind) => { for (const fn of tellers) fn(chat.key, kind); };
  const queueList = (chat) => tell(chat.key, { type: 'queue', queue: chat.queue });
  const note = (chat, text) => { const it = { id: `x${Date.now()}-${++queued}`, kind: 'note', text }; chat.items.set(it.id, it); tell(chat.key, { type: 'item', item: it }); };
  // what an agent process was started with; a difference means it has to be reopened
  const wanted = (chat) => ({ set: JSON.stringify([chat.mode, chat.model || '', chat.effort || '']), conf: providers[chat.provider].fingerprint?.(chat.cwd) || '' });
  const background = (item) => item.status === 'running' && (item.kind === 'task' || !!item.agent);
  // MCP servers and plugins are read when a process starts; one with work in the background is left alone
  function stale(chat) {
    const now = wanted(chat);
    if (chat.opened.set !== now.set) return 'settings';
    return chat.opened.conf !== now.conf && ![...chat.items.values()].some(background) ? 'config' : '';
  }
  // what ran inside a process ends with it
  function orphan(chat) {
    for (const item of chat.items.values()) {
      if (!background(item)) continue;
      const over = { ...item, status: 'error', output: item.output || 'Ended when the agent stopped.', ...(item.agent ? { agent: { ...item.agent, activity: '' } } : {}) };
      chat.items.set(over.id, over);
      tell(chat.key, { type: 'item', item: over });
    }
  }

  function drop(chat) {
    chat.gen++; // whatever the old process still says is ignored
    chat.session?.close();
    chat.session = null;
    orphan(chat);
  }

  // One span for each turn, with one inside for each tool. Its context is what the turn's own work and its tools'
  // calls of Homebot belong to (server.js), so it is kept after the turn ends.
  const sent = new WeakMap(); // a waiting message: the request that sent it
  function startTurn(chat, parent) {
    endTurn(chat);
    chat.traced = { turn: begin('agent.turn', { 'homebot.agent': chat.provider }, { parent }), tools: new Map() };
  }
  function endTurn(chat, error) {
    const t = chat.traced;
    if (!t) return;
    t.over = true;
    for (const tool of t.tools.values()) tool.end();
    t.tools.clear();
    t.turn.attrs['homebot.chat_id'] = chat.key;
    t.turn.end({ error });
  }
  function toolSpan(chat, item) {
    const t = chat.traced;
    if (!t || item.kind !== 'tool') return;
    let tool = t.tools.get(item.id);
    if (!tool) {
      if (item.status !== 'running') return;
      t.tools.set(item.id, tool = begin('agent.tool', { 'homebot.tool': toolName(item.name) }, { parent: t.turn.ctx }));
    } else if (item.status !== 'running') { tool.end(item.status === 'error' ? { error: { code: 'error' } } : {}); t.tools.delete(item.id); }
  }

  // hands one message to the agent, reopening it first if its settings changed
  async function dispatch(chat, message) {
    startTurn(chat, current());
    return within(chat.traced.turn.ctx, () => dispatchNow(chat, message));
  }
  async function dispatchNow(chat, { text, files, by }) {
    clearTimeout(chat.timer);
    chat.working = true; // claimed before any await, so two messages cannot both get through
    chat.since = Date.now();
    ended.delete(chat.key);
    chat.sender = by; // whose budget this turn is checked against and counted to; none: the chat's owner
    const message = chat.sending = { id: `q${++queued}`, text, files: files || [], ...(by ? { by } : {}) }; // until the agent has it, Stop takes it back
    try {
      const why = chat.session && stale(chat);
      if (why) {
        drop(chat);
        if (why === 'config') {
          catalogs.clear();
          await providers[chat.provider].reload?.(chat.cwd);
          note(chat, 'MCP servers or plugins changed, so the agent was restarted.');
        }
      }
      if (!chat.session) await connect(chat, split(chat.key)[1]).opened;
      await hold(chat); // before the mode is compared: nothing is awaited between that check and the send
      // the mode may have changed while the agent was starting: it must not get the message with the old one
      while (chat.session && chat.opened.set !== wanted(chat).set) { drop(chat); await connect(chat, split(chat.key)[1]).opened; }
      spent?.(chat, { rows: [] }); // whose it is, noted while its session is surely there
      if (chat.sending !== message) { endTurn(chat); free(chat); chat.working = false; tell(chat.key, { type: 'state', state: 'idle' }); return; }
      chat.sending = null;
      chat.session.send(text, files);
    } catch (e) { endTurn(chat, e); free(chat); chat.working = false; if (e.budget) rest(chat); throw e; }
  }

  function next(chat) {
    const message = chat.queue.shift();
    if (!message) return;
    queueList(chat);
    const failed = (e) => {
      if (e.budget) { chat.queue.unshift(message); queueList(chat); } // not lost: it goes after the next reply
      note(chat, e.message); tell(chat.key, { type: 'state', state: 'idle' });
    };
    const go = () => within(sent.get(message), () => dispatch(chat, message)); // not of the turn that just ended
    if (!gate) return void go().catch(failed);
    chat.working = true; // claimed while asking, as dispatch does
    Promise.resolve(gate(chat.key, message.by)).then(
      () => { chat.working = false; if (live.get(chat.key) === chat) return go(); },
      (e) => {
        chat.working = false;
        // that writer's messages are dropped; what others queued is asked about in turn
        chat.queue = e.status === 403 ? chat.queue.filter((q) => q.by !== message.by) : [];
        queueList(chat); failed(e);
        if (e.status === 403 && live.get(chat.key) === chat) next(chat);
      }).catch(failed);
  }

  function handlers(chat, identified) {
    const gen = chat.gen;
    const take = (event) => {
        // also from a process already dropped: what it used was used
        if (event.type === 'usage') { try { spent?.(chat, event); } catch (e) { console.error(`usage: ${e.message}`); } return; }
        if (gen !== chat.gen) return;
        if (event.type === 'id') {
          if (!chat.key) {
            const key = `${chat.provider}:${event.id}`;
            // what an agent says its new chat is called is not taken on its word
            if (taken(key)) { chat.gen++; chat.session?.close(); identified?.(null, 'The agent gave this chat an id another chat has.'); return; }
            chat.key = key; live.set(key, chat);
          }
          identified?.(chat.key);
          return;
        }
        if (event.type === 'account') { chat.account = event.label; chat.paid = { kind: event.kind, proxied: event.proxied || [] }; } // which account pays, shown with the chat
        if (event.type === 'limit') { chat.limit = { resets: event.resets }; return; }
        if (event.type === 'failed') { chat.failed = event.error; return; } // the turn ended in an error, said in its notes
        if (event.type === 'item') { toolSpan(chat, event.item); chat.items.set(event.item.id, { ...event.item }); }
        if (event.type === 'delta') { const it = chat.items.get(event.id); if (!it) return; it.text += event.text; }
        if (event.type === 'state') {
          // a turn the limit refused before it streamed (one Claude started by itself) never said working, but it ended too
          const finished = (chat.working || !!chat.limit) && event.state === 'idle';
          // a turn the agent started by itself is a new one too
          if (event.state === 'working' && !chat.working && !(chat.traced && !chat.traced.over)) startTurn(chat, null);
          if (event.state === 'working' && !chat.working && !chat.hold && chat.key) hold(chat).catch((e) => halt(chat, e.message));
          if (event.state === 'working' && !chat.working) chat.since = Date.now();
          chat.working = event.state === 'working';
          if (finished) {
            settle(chat); askList(chat);
            endTurn(chat, chat.failed ? { code: 'failed' } : undefined);
            const limit = chat.limit, failed = chat.failed || '';
            chat.limit = chat.failed = null;
            // a turn the usage limit refused never answered what was sent into it: it goes again when the chat continues
            const steered = chat.steered || []; chat.steered = [];
            if (limit && steered.length) { chat.queue.unshift(...steered); queueList(chat); }
            const step = unattended(chat); // asked first: an ender may finish the step
            for (const fn of enders) fn(chat.key, limit, failed);
            if (providers[chat.provider].copies) keep(chat);
            // what is queued would only be refused too: it waits and follows the next reply
            if (chat.queue.length && !limit) { chat.working = true; chat.updated = Date.now(); setImmediate(() => { chat.working = false; next(chat); }); return; }
            if (!limit) tellPage(chat, 'done'); // also when it is open somewhere: the page knows whether you are looking
            if (limit) ended.set(chat.key, 'limited');
            else if (watchers.get(chat.key)?.size) ended.delete(chat.key);
            else { ended.set(chat.key, 'done'); if (!step) tellPhone(chat, 'done', plain([...chat.items.values()].filter((i) => i.kind === 'agent' || i.kind === 'text').pop()?.text || '')); }
            rest(chat);
          }
        }
        if (event.type === 'closed') {
          chat.session = null;
          orphan(chat);
          if (event.error) { const it = { id: `x${Date.now()}`, kind: 'note', text: event.error }; chat.items.set(it.id, it); tell(chat.key, { type: 'item', item: it }); }
          const broke = chat.working;
          endTurn(chat, event.error ? { code: 'closed' } : undefined);
          settle(chat); askList(chat); tell(chat.key, { type: 'state', state: 'idle' });
          if (broke) tellPage(chat, 'done'); // the agent died while working: its last line says why
          identified?.(null, event.error);
          return;
        }
        chat.updated = Date.now();
        tell(chat.key, event);
    };
    return {
      // whatever context the agent's process was started in, what it says now belongs to the turn that is running
      emit: (event) => within(chat.traced?.turn.ctx, () => take(event)),
      ask(ask, signal) {
        if (gen !== chat.gen) return Promise.resolve({ decision: 'deny' });
        if (ask.kind === 'question' && unattended(chat)) return Promise.resolve({ decision: 'deny', message: 'Nobody answers here: this chat is a step of a ticket. If this step may ask the user, use ticket_ask. Otherwise make a sensible choice and say so in your report.' });
        return raise(chat, ask, signal);
      },
    };
  }

  // resolves once the agent has said which conversation this is; `opened` once it can take a message
  function connect(chat, id) {
    let identified;
    const known = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(fail(502, 'The agent did not start.')), 60_000);
      timer.unref?.();
      identified = (key, error) => { clearTimeout(timer); if (key) resolve(key); else reject(fail(502, error || 'The agent did not start.')); };
    });
    known.catch(() => {});
    chat.opened = wanted(chat);
    const gen = chat.gen;
    const opened = providers[chat.provider].open({ id, cwd: chat.cwd, mode: chat.mode, model: chat.model, effort: chat.effort, kind: chat.kind, setup: chat.setup, uploads, ...(chat.owner ? { owner: chat.owner } : {}), ...(bridge ? { terminal: { ...bridge, key: chat.pass, term: chat.tid } } : {}), ...handlers(chat, identified) })
      .then((session) => { if (gen === chat.gen) chat.session = session; else session.close(); }, (e) => { identified(null, e.message); throw fail(502, e.message); });
    return { opened, known };
  }

  // kind: 'workflow' is the chat that sets up a workflow, which has only the tools for that; setup: a board step's extra settings (tasks.js checkSetup)
  const blank = (provider, cwd, mode, model, effort = '', kind = '', setup = null) => ({ key: '', kind, setup, provider, cwd, mode, model, effort, queue: [], turn: 0, hold: null, gen: 0, opened: null, items: new Map(), asks: new Map(), working: false, title: '', created: Date.now(), updated: Date.now(), session: null, timer: null, tid: `hb-${Math.random().toString(36).slice(2, 10)}`,
    // the only thing this chat's tools are believed by; it goes when the chat stops running
    pass: crypto.randomBytes(32).toString('base64url') });

  async function load(key) {
    let chat = live.get(key);
    const found = await info(key);
    if (found.archived) throw fail(410, GONE);
    if (!chat) {
      chat = live.get(key) || blank(found.provider, found.cwd, found.mode || 'ask', found.model || '', found.effort || '', found.kind, found.setup || null);
      Object.assign(chat, { key, title: found.title, created: found.created });
      const items = await history(key);
      if (live.has(key)) chat = live.get(key); // another request got here first: share its chat
      else {
        for (const it of items) chat.items.set(it.id, { ...it });
        live.set(key, chat);
      }
    }
    // an open session's settings are the ones that count
    if (known(key)) Object.assign(chat, { mode: found.mode || chat.mode, model: found.model || '', effort: found.effort || '' });
    return chat;
  }

  // whose tool call this is: MCP tools say the chat's terminal id, OpenCode's plugin its session id
  const chatBy = (from) => [...live.values()].find((c) => c.tid === from || c.key === `opencode:${from}`);

  return {
    providers: Object.keys(providers),
    taken(fn) { takers.push(fn); },
    // who sent what the chat is answering now, where that was said
    senderOf: (key) => live.get(key)?.sender,
    // the chat moved: its process holds what the old place was given, so the next message starts another
    reopen(key) {
      const chat = live.get(key);
      if (!chat) return;
      delete chat.owner; delete chat.bill;
      if (chat.working || chat.asks.size) chat.opened = { ...chat.opened, set: '' };
      else drop(chat);
    },
    // an agent's chats as the database keeps them
    kept: async (provider) => (await db('listed', provider)) || [],
    info,
    use(lookup) { known = lookup; },
    onEnd(fn) { enders.push(fn); },
    // what a turn used (spend.js): fn(chat, event)
    onUsage(fn) { spent = fn; },
    traceOf: (key) => live.get(key)?.traced?.turn.ctx,
    // fn(chat, reserve) throws where a budget has no room, else returns what gives its hold back
    budget(fn) { charge = fn; },
    halt(key, why) { const chat = live.get(key); if (chat?.working) halt(chat, why); },
    // the chats of an agent that are replying now, for a request that does not say which it is from
    replying: (provider) => [...live.values()].filter((c) => c.provider === provider && c.working && c.key),
    // a chat needs you ('blocked') or finished ('done'): fn(key, kind)
    onNews(fn) { tellers.push(fn); },
    // chats where nobody answers an act element (a Tasks step): fn(key) says so
    noAsks(fn) { askless.push(fn); },
    // something it started still runs after its turn; it may go on by itself when that ends
    background(key) { const chat = live.get(key); return !!chat && [...chat.items.values()].some(background); },
    // what would be cut off if the service stopped now
    load() {
      const chats = [...live.values()];
      return { running: chats.filter((c) => c.working).length, waiting: chats.filter((c) => c.asks.size).length, queued: chats.reduce((n, c) => n + c.queue.length, 0) };
    },
    active() {
      return [...live.values()].filter((c) => c.working || c.asks.size || [...c.items.values()].some(background))
        .map((c) => ({ chat: c.key, title: c.title || firstWords(c) || 'New chat' }));
    },
    note(key, text) { const chat = live.get(key); if (chat) note(chat, text); },
    state(key) {
      const chat = live.get(key);
      if (!chat) return { state: ended.get(key) || 'idle', line: '' };
      const asking = chat.asks.values().next().value?.ask;
      const last = [...chat.items.values()].findLast((i) => (i.kind === 'assistant' || i.kind === 'note') && i.text && !i.parent);
      const ask = asking && (({ id, kind, title, detail = '', yes, no, app }) => ({ id, kind, title, ...(app || detail.length > ASK_IN_LIST ? { long: true } : { detail }), ...(yes ? { yes, no } : {}) }))(asking);
      const items = [...chat.items.values()].filter((i) => !i.parent);
      const failed = asking || chat.working ? 0 : items.slice(items.findLastIndex((i) => i.kind === 'user') + 1).filter((i) => i.kind === 'tool' && i.status === 'error').length;
      return { ...(failed ? { failed } : {}), state: asking ? 'needs' : chat.working ? 'working' : ended.get(key) || 'idle', line: (asking?.questions?.[0]?.question || asking?.detail || plain(last?.text || '')).slice(0, 140), updated: chat.updated, ...(ask ? { ask } : {}) };
    },
    // the newest thing the agent said, for showing where a chat stands without opening it
    async last(key) {
      await info(key);
      const items = live.has(key) ? [...live.get(key).items.values()] : await history(key);
      const said = items.findLast((i) => i.kind === 'assistant' && i.text && !i.parent);
      return plain(said?.text || '').slice(0, 240);
    },
    // other people's chats as the database shows them to `who`
    async others(who) {
      const found = await db('others', who);
      if (found === null) throw fail(503, 'Listing conversations needs the chat database, which is not answering.');
      return found.map(({ key, ...rest }) => ({ id: key, ...rest }));
    },
    async search(text, who = null, others = false) {
      const found = await db('search', text, who, others);
      if (found === null) throw fail(503, 'Searching conversations needs the chat database, which is not answering.');
      return found.map(({ key, ...rest }) => ({ id: key, ...rest }));
    },
    // deleted chats: stopped, and out of the lists at once
    forget(keys) {
      for (const key of keys) { this.release(key); ended.delete(key); read.delete(key); }
      lists.clear();
    },
    release(key) {
      const chat = live.get(key);
      if (!chat) return;
      clearTimeout(chat.timer);
      live.delete(key); ended.delete(key);
      chat.sending = null;
      lists.clear(); // so a closed session shows up in history at once
      const working = chat.working;
      settle(chat); askList(chat);
      if (working) chat.session?.stop();
      chat.session?.close();
      tell(key, { type: 'state', state: 'idle' });
    },
    async list() {
      const chats = new Map(), errors = [];
      await Promise.all(Object.keys(providers).map(async (name) => {
        try { for (const c of await listed(name)) chats.set(`${name}:${c.id}`, { ...c, id: `${name}:${c.id}`, provider: name, state: ended.get(`${name}:${c.id}`) || 'idle', line: '' }); }
        catch (e) { errors.push(`${name}: ${e.message}`); }
      }));
      for (const [key, chat] of live) {
        chats.set(key, { title: chat.title || firstWords(chat) || 'New chat', created: chat.created, ...chats.get(key), id: key, provider: chat.provider, cwd: chat.cwd, updated: chat.updated, ...this.state(key) });
      }
      for (const c of await db('archived') || []) {
        if (!chats.has(c.key) && providers[c.provider]) chats.set(c.key, { id: c.key, provider: c.provider, cwd: c.cwd, title: c.title, created: c.created, updated: c.created, archived: true, state: 'idle', line: '' });
      }
      // newest conversation first, by when it began: rows never move just because you opened one
      return { chats: [...chats.values()].sort((a, b) => b.created - a.created), errors };
    },
    async create({ provider, cwd, text, files, mode, model, effort, kind, setup, owner, by }) {
      const chat = blank(provider, cwd, mode, model, effort, kind, setup);
      chat.owner = owner; // whose it is, before there is a chat to look that up by
      chat.sender = by;
      await hold(chat);
      startTurn(chat, current());
      return within(chat.traced.turn.ctx, async () => {
        try {
          const { opened, known } = connect(chat);
          await opened;
          chat.session.send(text, files);
          return await known;
        } catch (e) { endTurn(chat, e); free(chat); throw e; }
      });
    },
    async send(key, text, mode, files, { steer = false, decline = false, answer = false, by } = {}) {
      const chat = await load(key);
      if (mode && REACH[mode] < REACH[chat.mode]) this.setMode(key, mode); // the reply under way must follow
      else if (mode) chat.mode = mode;
      // "decline with this": the answer is no, and what you typed is the reason
      const permission = decline && [...chat.asks.values()].find((a) => a.ask.kind === 'permission');
      if (permission) { permission.resolve({ decision: 'deny', message: text }); askList(chat); return { queued: false, declined: true }; }
      // into the turn that is running, where the agent can take it up
      // Claude and OpenCode take it into the turn that is running; Codex and a waiting question queue it
      // an act element's answer is not: Claude Code stores a steered message as an attachment, not as a user message, so it would not show as answered after a reload
      if (chat.provider !== 'codex' && chat.working && !chat.asks.size && chat.session && !answer) {
        await charge?.({ ...chat, sender: by }, false);
        chat.sender = by;
        chat.session.send(text, files);
        (chat.steered ||= []).push({ id: `q${++queued}`, text, files: files || [], ...(by ? { by } : {}) }); // kept until the turn ends, in case the limit refuses it
        return { queued: false, steered: true };
      }
      if (chat.working || chat.asks.size) {
        if (chat.queue.length >= 20) throw fail(409, 'Too many messages are waiting.');
        const waiting = { id: `q${++queued}`, text, files: files || [], ...(by ? { by } : {}) };
        sent.set(waiting, current());
        chat.queue.push(waiting);
        queueList(chat);
        return { queued: true };
      }
      await dispatch(chat, { text, files, by });
      return { queued: false };
    },
    unqueue(key, queueId) {
      const chat = live.get(key);
      if (!chat) return;
      chat.queue = chat.queue.filter((q) => q.id !== queueId);
      queueList(chat);
    },
    // returns what was still waiting, so the screen can put it back in the box
    stop(key) {
      const chat = live.get(key);
      if (!chat) throw fail(404, 'Nothing is running in that chat.');
      const waiting = chat.queue.splice(0);
      if (chat.sending) { waiting.unshift(chat.sending); chat.sending = null; }
      queueList(chat);
      for (const a of chat.asks.values()) a.resolve({ decision: 'deny' });
      askList(chat);
      chat.session?.stop();
      return { queued: waiting };
    },
    // a fresh agent process on the same conversation: skills, plugins, MCP servers and settings are read again
    async restart(key) {
      const chat = await load(key);
      const working = chat.working;
      chat.queue.length = 0; queueList(chat);
      settle(chat); askList(chat);
      if (working) chat.session?.stop();
      drop(chat);
      catalogs.clear();
      await providers[chat.provider].reload?.(chat.cwd);
      await connect(chat, split(key)[1]).opened;
      note(chat, 'Agent restarted. Skills, plugins, MCP servers and settings were read again.');
      tell(key, { type: 'state', state: 'idle' });
      rest(chat);
    },
    async control(key, action, args, by) {
      const chat = await load(key);
      if (chat.session && !chat.working && stale(chat)) drop(chat);
      if (!chat.session) await connect(chat, split(key)[1]).opened;
      rest(chat);
      if (!chat.session.control) throw fail(400, 'That is not supported here.');
      if (action === 'compact') { await charge?.({ ...chat, sender: by }, false); chat.sender = by; }
      try { return await chat.session.control(action, args || {}); }
      catch (e) { throw e.status ? e : fail(502, e.message); }
    },
    async fork(key, before) {
      const chat = await load(key);
      if (chat.working) throw fail(409, 'Wait for the reply to finish, or stop it.');
      const [provider, id, name] = split(key);
      let made;
      try { made = await provider.fork(id, before || '', chat.cwd); }
      catch (e) { throw e.status ? e : fail(502, e.message); }
      lists.clear();
      if (made && (taken(`${name}:${made}`) || await db('chat', `${name}:${made}`))) throw fail(502, 'The agent gave the copy an id another chat has.');
      return made ? `${name}:${made}` : '';
    },
    // asked at most once a minute, however many screens are open
    usage(provider, fresh = false, owner = undefined) {
      if (!providers[provider]) throw fail(400, 'Unknown agent.');
      const at = `${provider}\n${owner?.by || ''}`, hit = !fresh && usages.get(at);
      if (hit && Date.now() - hit.at < 60_000) return hit.value;
      const value = providers[provider].usage(owner).catch((e) => { usages.delete(at); throw e.status ? e : fail(502, e.message); });
      usages.set(at, { at: Date.now(), value });
      return value;
    },
    // skills and plugins again in every running agent, without restarting any
    // `of(key)`: only those chats
    async reload(of = () => true) {
      catalogs.clear();
      let done = 0;
      for (const chat of live.values()) {
        if (!chat.session?.control || !of(chat.key)) continue;
        try { await chat.session.control('reload'); done++; } catch (e) { note(chat, `Skills could not be reloaded: ${e.message}`); }
      }
      return done;
    },
    catalog(provider, cwd, owner = undefined) {
      if (!providers[provider]) throw fail(400, 'Unknown agent.');
      const at = `${provider}\n${cwd}\n${owner?.by || ''}`, hit = catalogs.get(at);
      // a provider that reads its own config afresh is asked every time, so a changed config shows
      if (hit && !providers[provider].uncached && Date.now() - hit.at < 300_000) return hit.value;
      const value = providers[provider].catalog(cwd, owner).catch((e) => { catalogs.delete(at); throw e.status ? e : fail(502, e.message); });
      catalogs.set(at, { at: Date.now(), value });
      return value;
    },
    // the agent's two terminal tools: `read` the screen, or `run` a command once the person has agreed where that is needed
    terminalId: (key) => live.get(key)?.tid,
    async terminal(from, op, { command = '', ask: confirm = false, at = terminal } = {}) { // `at`: the chat's workspace
      const chat = chatBy(from);
      if (!chat) throw fail(404, 'That chat is not running.');
      const { tid } = chat;
      if (op === 'read') return at.screen(tid).catch(() => 'The terminal has not been used yet.');
      if (!command.trim() || command.length > 4000) throw fail(400, 'Give a command.');
      if (HIDDEN.test(command)) return 'Not allowed: the command holds control characters (only new lines may be used).';
      if (chat.mode === 'read') return 'Not allowed: this chat is read-only.';
      if (chat.session?.denies?.(command)) return 'Not allowed: this step or your OpenCode settings deny this command.';
      if (chat.mode !== 'auto' || confirm || NEEDS_YOU.test(command)) {
        const reply = await raise(chat, { kind: 'permission', title: 'Run in the terminal?', detail: command, ...(confirm || NEEDS_YOU.test(command) ? { stay: true } : {}) });
        if (reply.decision === 'deny') return reply.message || 'The user said no.';
      }
      const r = await at.run(tid, chat.cwd, command);
      if (r.status === 'waiting') note(chat, `Waiting for you in the terminal “${tid}”: type the password there.`);
      if (r.status === 'done') return `${r.screen}\n[exit ${r.exit}]`;
      if (r.status === 'waiting') return `${r.screen}\n[Waiting for the user to type a secret in the terminal “${tid}”. Tell them, then call terminal_read once they have.]`;
      return `${r.screen}\n[Still running after a minute. Call terminal_read to check on it.]`;
    },
    // the UI tools: a show_* call is checked (pictures must sit in the chat folder or uploads) and the page draws it from the tool call
    async ui(tid, tool, args) {
      const chat = chatBy(tid);
      if (!chat) throw fail(404, 'That chat is not running.');
      if (tool.startsWith('ask_') && unattended(chat)) throw fail(400, 'Nobody answers questions in this chat: it is a step of a task, and the workflow moves on when your turn ends. Do not use the ask tools. If this step may ask the user, use ticket_ask; otherwise make a sensible choice and say so in your notes.');
      let r = check(tool, args);
      if (!r.error && tool === 'show_image') r = imagePaths(r.data, { cwd: chat.cwd, uploads, away });
      if (r.error) throw fail(400, r.error);
      // an ask_* element does not wait: the page sends the answer as the user's next message
      return tool.startsWith('ask_') ? ASKED : 'Shown to the user.';
    },
    // which chat an agent's tool call comes from, for tools that live elsewhere (the board's)
    chatOf(tid) {
      const chat = chatBy(tid);
      if (!chat) throw fail(404, 'That chat is not running.');
      return { key: chat.key, cwd: chat.cwd, mode: chat.mode, ask: (a) => raise(chat, a) }; // ask: puts a question to the person, for tools that need their yes
    },
    // a chat's own tool key, and the running chat a key belongs to
    toolKey: (key) => live.get(key)?.pass,
    keyed(given) {
      const hash = (s) => crypto.createHash('sha256').update(s).digest(), wanted = hash(given || '');
      const chat = [...live.values()].find((c) => crypto.timingSafeEqual(hash(c.pass), wanted));
      return chat && { key: chat.key, tid: chat.tid, mode: chat.mode, ...(chat.owner ? { owner: chat.owner } : {}) };
    },
    // fn(key, by) throws when a queued message may no longer go
    before(fn) { gate = fn; },
    // with accounts, the server says what each chat's person may see of the apps (app-owners.js)
    guardApps(fn) { forChat = fn; },
    // the agent's app tools. Reading and testing are free; changing or running an app needs the person's yes unless the chat is in auto mode
    async appTool(tid, tool, a = {}) {
      const chat = chatBy(tid);
      if (!chat) throw fail(404, 'That chat is not running.');
      if (!apps) return 'Apps are not available here.';
      let mine; // the apps as this chat's person may use them
      try { mine = forChat ? await forChat(chat.key) : apps; } catch (e) { return `Failed: ${e.message}`; }
      const page = a.files?.['ui/index.html'] !== undefined ? ' with its own page' : '';
      const crons = Object.values(a.schedules || {}).map((s) => s?.cron).filter(Boolean).join(', ');
      const change = { create: `Create the app “${a.id}”${page}${crons ? ` (runs ${crons})` : ''}?`, update: `Change the app “${a.id}”${page}?`, delete: `Delete the app “${a.id}”?`, run: `Run the app “${a.id}” now?` }[tool];
      if (tool === 'test' && chat.mode === 'read') return 'Not allowed: this chat is read-only.'; // a test runs the code it is given
      if (change) {
        if (chat.mode === 'read') return 'Not allowed: this chat is read-only.';
        if (chat.mode !== 'auto' || tool === 'delete') {
          // for a new app the card lists what the person is saying yes to (lib/app-state.js words it)
          const card = tool === 'create' ? { yes: 'Create it', no: 'Not yet', app: {
            description: String(a.description || a.name || ''), page: !!page, webhook: !!a.webhook, secrets: [a.secrets].flat().filter(Boolean).map(String),
            schedules: Object.values(a.schedules || {}).map((s) => ({ cron: String(s?.cron || ''), timezone: String(s?.timezone || '') })),
            claude: Object.entries(a.files || {}).some(([name, text]) => /^(main\.py|server\.js|flows\.py)$/.test(name) && /(from homebot import[^\n]*\bask\b|\bask\b[^\n]*from ['"]homebot['"])/.test(text)),
            access: [a.access].flat().filter(Boolean).map((x) => String(x).slice(0, 200)) } } : {};
          const reply = await raise(chat, { kind: 'permission', title: change, detail: tool === 'run' ? [a.reason, `Flow: ${a.flow || 'run'}`, `Parameters: ${JSON.stringify(a.parameters || {}, null, 2)}`].filter(Boolean).join('\n') : String(a.reason || a.description || a.name || a.id || ''), ...card, ...(tool === 'delete' ? { stay: true } : {}) });
          if (reply.decision === 'deny') return reply.message || 'The user said no.';
        }
      }
      // kept with the version, to get back to the chat that made it; never what the model says it is
      const from = chat.key ? { id: chat.key, title: chat.title || firstWords(chat) || 'Chat' } : undefined;
      const out = { guide: () => mine.guide(), test: () => mine.test(a), list: () => mine.list(), get: () => mine.get(a.id, { agent: true }), logs: () => mine.logs(a.id, a.run),
        secrets: () => mine.secrets(), create: () => mine.create({ ...a, chat: from }), update: () => mine.update({ ...a, chat: from }), delete: () => mine.remove(a.id), run: () => mine.run(a.id, a.parameters || {}, a.flow) }[tool];
      if (!out) throw fail(400, 'Unknown app tool.');
      try { const r = await out(); return typeof r === 'string' ? r : JSON.stringify(r ?? { ok: true }, null, 1).slice(0, tool === 'get' ? 100_000 : 12000); }
      catch (e) { return `Failed: ${e.message}`; }
    },
    // a new permission setting reaches the running agent now, not with the next message; Auto answers what is waiting
    setMode(key, mode) {
      const chat = live.get(key);
      if (!chat || chat.mode === mode) return;
      const tighter = REACH[mode] < REACH[chat.mode];
      chat.mode = mode;
      const session = chat.session;
      // an agent that cannot change a running reply (Codex) is stopped; the next message opens it with the new mode
      if (tighter && chat.working && session && !session.setMode) { note(chat, 'Stopped: the permissions were tightened.'); session.stop(); }
      session?.setMode?.(mode).then(() => { if (chat.session === session && chat.mode === mode) chat.opened = { ...chat.opened, set: wanted(chat).set }; }, () => {}); // else it reopens with the next message
      if (mode !== 'auto') return;
      for (const a of [...chat.asks.values()]) if (a.ask.kind === 'permission' && !a.ask.stay) a.resolve({ decision: 'allow' });
      askList(chat);
    },
    answer(key, askId, reply) {
      const chat = live.get(key);
      const waiting = chat?.asks.get(askId);
      if (!waiting) throw answered.has(askId) ? fail(409, 'That question was already answered.') : fail(404, 'That question is no longer waiting.');
      if (!['allow', 'always', 'deny'].includes(reply.decision)) throw fail(400, 'Bad answer.');
      answered.add(askId);
      waiting.resolve(reply);
      askList(chat);
    },
    // what one subagent did
    async inside(key, parent) {
      const inside = byParent(await itemsOf(key));
      return (inside.get(parent) || []).slice(-KEEP_INSIDE).map((i) => counted(i, inside));
    },
    async older(key, before) { return page(await itemsOf(key), before); },
    // copies into the database whatever is new or changed, one chat at a time; returns how many
    async sync() {
      if (!store || syncing) return 0;
      syncing = true;
      let copied = 0;
      try {
        const kept = await db('kept');
        if (!kept) return 0;
        const seen = new Set();
        for (const [name, provider] of Object.entries(providers)) {
          let chats;
          try { chats = await (provider.all ? provider.all() : provider.list()); }
          catch { continue; } // signed out, say
          for (const c of chats) {
            const key = `${name}:${c.id}`;
            seen.add(key);
            if (live.get(key)?.working || Date.now() - c.updated < quietMs) continue; // still being written
            try {
              const now = await version(key);
              if (!now || (await store.chat(key))?.version === now) continue;
              await store.save(key, { ...c, provider: name }, now, await provider.history(c.id));
              copied++;
            } catch (e) { console.error(`copying ${key}: ${e.message}`); }
          }
        }
        for (const key of kept) if (!seen.has(key) && split(key)[0] && await version(key) === null) await db('gone', key);
      } finally { syncing = false; }
      return copied;
    },
    // sends the current state, then every change; returns the way to stop
    // quiet: someone else is reading, so their looking is not the owner's having seen it
    async subscribe(key, fn, { quiet = false } = {}) {
      const chat = live.get(key);
      let first;
      if (chat) first = snapshot([...chat.items.values()], chat);
      else {
        await info(key);
        const items = await history(key);
        const now = live.get(key); // it may have started while we were reading
        first = snapshot(now ? [...now.items.values()] : items, now);
      }
      if (!quiet && ended.get(key) === 'done') ended.delete(key);
      if (!watchers.has(key)) watchers.set(key, new Set());
      fn(first);
      watchers.get(key).add(fn);
      return () => watchers.get(key)?.delete(fn);
    },
    close() {
      for (const chat of live.values()) { clearTimeout(chat.timer); chat.session?.close(); }
      live.clear();
      for (const p of Object.values(providers)) p.close?.();
    },
  };
}
