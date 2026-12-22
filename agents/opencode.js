// OpenCode chats, through the server that opencode-server.js runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { clip, imageFiles, summarize } from './claude.js';
import { fail } from './check.js';
import { toolsFor } from './homebot-tools.js';
import { UI_NAMES } from './ui-tools.js';

const NAMES = { shell: 'Bash', edit: 'Edit', write: 'Write', patch: 'Edit', read: 'Read', grep: 'Grep', glob: 'Glob', subagent: 'Agent', webfetch: 'WebFetch', websearch: 'WebSearch' };

// ---- what keys never get out through: a provider's error can repeat the one it was sent ----
const KEYLIKE = /\b(?:sk|pk|rk|key|gsk|xai)[-_][\w*-]{8,}|\beyJ[\w-]{10,}\.[\w-]+\.[\w-]*|\bgh[opsur]_\w{20,}|\bya29\.[\w-]{20,}|\bAIza[\w-]{20,}|\bBearer\s+[\w.*=-]{8,}/g;
export const scrubber = (secrets = []) => {
  const known = secrets.filter((s) => typeof s === 'string' && s.length >= 6).sort((a, b) => b.length - a.length);
  return (text) => known.reduce((t, s) => t.split(s).join('[key]'), String(text ?? '')).replace(KEYLIKE, '[key]');
};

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
  // Homebot's tools are named as Codex names them, which the page already knows
  const own = c.name.startsWith('homebot_') && c.name.slice(8);
  return { ...(UI_NAMES.has(own) ? { ui: { tool: own, data: args } } : {}), id: `${messageId}:${c.id}`, kind: 'tool', name: own ? `homebot: ${own}` : NAMES[c.name] || c.name, summary: Object.keys(args).length ? summarize(args) : '',
    files: changed.map((f) => path.resolve(cwd, f)), status: status === 'completed' ? 'ok' : status === 'error' ? 'error' : 'running', output: clip(output), ...(diff ? { diff: clip(diff, 8000) } : {}) };
}

// ---- permissions ----
const rule = (action, resource, effect) => ({ action, resource, effect });
const same = (a) => (b) => a.action === b.action && a.resource === b.resource && a.effect === b.effect;

// the tools of the New ticket and workflow chats, which no other chat has
const OTHERS = ['homebot_workflow_*', 'homebot_ticket_draft', 'homebot_ticket_propose'].map((a) => rule(a, '*', 'deny'));
// the file with the key Homebot's plugin uses (homebot-tools.js writeBridge). A shell command can still read it.
const CLOSED = [rule('read', '*opencode-bridge/tools.json', 'deny'), rule('edit', '*opencode-bridge/tools.json', 'deny'), rule('external_directory', '*/opencode-bridge/*', 'deny')];

// The last matching rule wins and session rules beat the config, so what the user configured is said again after the mode's rules.
export function sessionRules(mode, configured, always = [], uploads = '', kind = '') {
  const denies = configured.filter((r) => r.effect === 'deny');
  const env = (effect) => [rule('read', '*.env', effect), rule('read', '*.env.*', effect), rule('read', '*.env.example', 'allow')];
  const files = uploads ? [rule('external_directory', `${uploads}/*`, 'allow')] : [];
  // these two chats have their own tools and nothing else; the New ticket chat may also read the code
  if (kind) return [rule('*', '*', 'deny'), ...toolsFor(kind).map((t) => rule(`homebot_${t.name}`, '*', 'allow')),
    ...(kind === 'ticket' ? [...['read', 'glob', 'grep'].map((a) => rule(a, '*', 'allow')), ...env('deny'), ...files] : []), ...denies, ...CLOSED];
  // Homebot asks by itself where its tools need it
  const homebot = [rule('homebot_*', '*', 'allow'), ...OTHERS];
  if (mode === 'auto') return [rule('*', '*', 'allow'), ...configured.map((r) => (r.effect === 'ask' ? { ...r, effect: 'allow' } : r)), ...OTHERS, ...CLOSED];
  const own = [rule('*', '*', 'ask'), ...['read', 'glob', 'grep', 'question', 'skill'].map((a) => rule(a, '*', 'allow')),
    ...env('ask'), ...files, ...(mode === 'edits' ? [rule('edit', '*', 'allow')] : mode === 'read' ? [rule('edit', '*', 'deny')] : [])];
  const kept = mode === 'read' ? denies : configured;
  const mine = always.filter((r) => mode !== 'read' || r.action !== 'edit');
  // what was allowed "always" sits above the configured asks, and below the denies and their exceptions
  const from = kept.findIndex((r) => r.effect === 'deny');
  const after = from < 0 ? [] : kept.slice(from).filter((r) => r.effect !== 'ask');
  return [...own, ...kept, ...homebot, ...after.filter((r) => /^(\*|homebot)/.test(r.action)), ...(mine.length ? [...mine, ...after] : []), ...CLOSED];
}

// whether your shell rules deny a command. OpenCode applies them to its own shell only, not to Homebot's shared terminal.
// shortcut: splits on the usual separators rather than parsing the shell, so quoting can fool it; parse it if that matters
export function denied(rules, command) {
  const wild = (pattern, value) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/ \*$/, '( .*)?').replace(/\*/g, '.*')}$`, 's').test(value);
  const shell = rules.filter((r) => wild(r.action, 'shell'));
  return [command, ...command.split(/&&|\|\||[;|&\n()]/)].some((part) => shell.findLast((r) => wild(r.resource, part.trim()))?.effect === 'deny');
}

// a project's config is loaded in the background when it is first asked about; until then it has no rules and no models
export async function loaded(c, location) {
  for (const until = Date.now() + 15_000; ;) {
    if ((await c.plugin.list({ location })).data.some((p) => p.id === 'opencode.config.policy')) return;
    if (Date.now() > until) throw fail(503, 'OpenCode did not load this folder’s settings.');
    await new Promise((r) => setTimeout(r, 100));
  }
}

const documents = async (c, location) => (await c.config.get({ location })).filter((e) => e.type === 'document').map((e) => e.info);
const HOME_PATHS = new Set(['external_directory', 'read', 'edit']);

// the rules the user set for this agent: from the config files, and denies that only OpenCode knows of (an agent written as markdown)
async function configuredRules(c, location, agent) {
  await loaded(c, location);
  const docs = await documents(c, location);
  const id = agent || docs.findLast((d) => d.default_agent)?.default_agent || 'build';
  const written = [...docs.flatMap((d) => d.permissions || []), ...docs.flatMap((d) => d.agents?.[id]?.permissions || [])];
  const known = (await c.agent.list({ location })).data.find((a) => a.id === id)?.permissions || [];
  // a blanket deny is how a built-in agent says "only these tools": replayed alone it would take those away too
  const extra = known.filter((r) => r.effect === 'deny' && !(r.action === '*' && r.resource === '*') && !written.some(same(r)));
  // OpenCode expands ~ in its config, not in session rules
  return [...written, ...extra].map((r) => (HOME_PATHS.has(r.action) ? { ...r, resource: r.resource.replace(/^(~|\$HOME)(?=\/|$)/, os.homedir()) } : r));
}

async function secrets(c, location) {
  const found = [];
  try { for (const k of await c.credential.list()) found.push(k.value?.key, k.value?.access, k.value?.refresh); } catch {}
  try {
    for (const d of await documents(c, location)) for (const p of Object.values(d.providers || {})) found.push(p.settings?.apiKey, ...Object.values(p.headers || {}));
  } catch {}
  return found;
}

// ---- models ----
const named = (value) => { const at = value.indexOf('/'); return at < 0 ? null : { providerID: value.slice(0, at), id: value.slice(at + 1) }; };
async function chosen(c, location, model, effort) {
  if (model && !named(model)) throw fail(400, 'Choose an OpenCode model, such as provider/model.');
  let ref = model ? named(model) : null;
  if (!ref) {
    await loaded(c, location);
    const d = (await c.model.default({ location })).data;
    ref = d ? { providerID: d.providerID, id: d.id } : null;
  }
  return ref && { ...ref, ...(effort ? { variant: effort } : {}) };
}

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

  return {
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
        return `1:${s.time.updated}:${s.time.idle || 0}:${s.tokens?.output || 0}`;
      } catch (e) { if (gone(e)) return null; throw e; }
    },
    async history(id) {
      const c = await oc.client();
      const { location } = await c.session.get({ sessionID: id });
      const how = { cwd: location.directory, scrub: scrubber(await secrets(c, location)) };
      return (await messages(c, id)).flatMap((m) => messageItems(m, how));
    },
    async usage() { return []; }, // no subscription, so no limit bar
    async catalog(cwd) {
      const c = await oc.client(), location = { directory: cwd };
      await loaded(c, location);
      const [{ data: models }, { data: usual }, providers] = await Promise.all([c.model.list({ location }), c.model.default({ location }),
        c.provider?.list({ location }).then((r) => r.data, () => [])]);
      const group = (m) => providers?.find((p) => p.id === m.providerID)?.name || m.providerID;
      const efforts = (m) => (m?.variants || []).map((v) => v.id);
      const found = models.filter((m) => m.enabled !== false);
      const first = usual && found.find((m) => m.providerID === usual.providerID && m.id === usual.id);
      return {
        models: [{ value: '', label: first ? `${first.name} (default)` : 'Default', short: first?.name || 'Default', efforts: efforts(first) },
          ...found.map((m) => ({ value: `${m.providerID}/${m.id}`, label: m.name, group: group(m), efforts: efforts(m) }))],
        commands: [],
      };
    },
    async open({ id, cwd, mode, model, effort, kind, setup, uploads, emit, ask }) {
      let c = await oc.client();
      let location = { directory: cwd }, session, sessionID = id;
      let current = mode, always = [], metadata = {};
      if (id) {
        try { session = await c.session.get({ sessionID: id }); }
        catch (e) { throw gone(e) ? fail(404, 'That conversation is no longer in OpenCode.') : e; }
        ({ location, metadata = {} } = session);
        always = metadata.homebot?.always || [];
        const want = await chosen(c, location, model, effort);
        const has = session.model;
        if (want && (model || effort || has) && (has?.providerID !== want.providerID || has?.id !== want.id || (has?.variant || '') !== (want.variant || ''))) await c.session.switchModel({ sessionID: id, model: want });
      }
      let configured = [];
      const rules = async () => sessionRules(current, configured = await configuredRules(c, location, session?.agent), always, uploads, kind);
      if (!id) {
        const ref = model || effort ? await chosen(c, location, model, effort) : null;
        session = await c.session.create({ location, permissions: await rules(), ...(ref ? { model: ref } : {}) });
        sessionID = session.id;
      }

      const running = new Set(), children = new Map(); // child session -> its agent
      const msgs = new Map(), asks = new Map();
      let busy = false, stopping = false, closed = false, failure = '', timer = null;
      let scrub = scrubber(await secrets(c, location));
      const how = () => ({ cwd: location.directory, scrub });
      const mine = (sid) => sid === sessionID || children.has(sid);
      const item = (it) => emit({ type: 'item', item: it });
      const say = (text) => item({ id: `n:${Date.now()}`, kind: 'note', text: clip(scrub(text)) });
      const idle = () => { busy = false; emit({ type: 'state', state: 'idle' }); };

      // a child's rules are the chat's, plus what its own agent is denied
      async function childRules(agent, base) {
        const own = agent ? (await configuredRules(c, location, agent)).filter((r) => r.effect === 'deny') : [];
        return [...base, ...own];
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
        const reply = await ask({ kind: 'permission', title: `Allow ${NAMES[r.action] || r.action}?`, detail: clip(r.resources.join('\n')), canAlways: !!r.save?.length }, over.signal);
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
        const over = new AbortController();
        asks.set(f.id, over);
        const options = (field) => (field.type === 'boolean' ? [{ value: true, label: 'Yes' }, { value: false, label: 'No' }] : field.options || []);
        const reply = await ask({ kind: 'question', title: 'OpenCode has a question', questions: f.fields.map((x) => ({ key: x.key, header: x.title || '', question: x.description || x.title || x.key,
          options: options(x).map(({ label, description }) => ({ label, description })), multiSelect: x.type === 'multiselect' })) }, over.signal);
        if (!asks.delete(f.id) || closed || stopping) return;
        const form = { sessionID: f.sessionID, formID: f.id };
        if (reply.decision === 'deny') return c.session.form.cancel({ ...form, message: reply.message || 'The user did not answer.' });
        const answer = Object.fromEntries(f.fields.flatMap((x) => {
          const said = (reply.answers?.[x.key] || []).map((v) => { const o = options(x).find((y) => y.label === v); return o ? o.value : v; });
          if (!said.length) return [];
          return [[x.key, x.type === 'multiselect' ? said : x.type === 'number' || x.type === 'integer' ? Number(said[0]) : said[0]]];
        }));
        return c.session.form.reply({ ...form, answer }).catch((e) => { say(`The answer was not accepted: ${e.message}`); return c.session.form.cancel(form); });
      }
      const raise = (what, value) => what(value).catch((e) => say(e.message));

      async function waiting() {
        for (const sid of [sessionID, ...children.keys()]) {
          for (const r of await c.permission.list({ sessionID: sid })) raise(permission, r);
          for (const f of await c.session.form.list({ sessionID: sid })) raise(question, f);
        }
      }

      // the stored messages of the last turn, for its closing note and for whatever the event stream lost
      async function reconcile() {
        const { data } = await c.message.list({ sessionID, order: 'desc', limit: 100 });
        const turn = data.slice(0, data.findIndex((m) => m.type === 'user') + 1 || data.length).reverse();
        for (const m of turn) {
          if (m.type === 'assistant') msgs.set(m.id, structuredClone(m));
          for (const it of messageItems(m, how())) item(it);
        }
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
        for (const sid of [sessionID, ...children.keys()]) if (active[sid]) running.add(sid);
        if (running.size) { await reconcile(); await waiting(); }
        else if (busy && had) await finish({ lost: true });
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
      function tool(data, state) {
        const all = content(data.assistantMessageID);
        let found = all.find((p) => p.type === 'tool' && p.id === data.id);
        if (!found) all.push(found = { type: 'tool', id: data.id, name: data.name, state: { status: 'streaming', input: '' } });
        found.state = { ...found.state, ...state };
        item(toolItem(data.assistantMessageID, found, location.directory, scrub));
      }

      function on({ type, data = {} }) {
        if (type === 'homebot.reconnected') return void resync().catch((e) => say(e.message));
        const sid = data.sessionID || data.form?.sessionID;
        if (type === 'session.created' && data.parentID && mine(data.parentID)) {
          children.set(sid, data.agent || '');
          return void apply().catch((e) => say(e.message));
        }
        if (!mine(sid)) return;
        if (type === 'permission.asked') return raise(permission, data);
        if (type === 'form.created') return raise(question, data.form);
        if (['permission.replied', 'form.replied', 'form.cancelled'].includes(type)) {
          const key = data.requestID || data.id, over = asks.get(key);
          if (over) { asks.delete(key); over.abort(); }
          return;
        }
        if (type === 'session.execution.started') {
          running.add(sid);
          clearTimeout(timer);
          if (!busy) { busy = true; stopping = false; emit({ type: 'state', state: 'working' }); } // it can start by itself, when a subagent finishes
          return;
        }
        if (/^session\.execution\.(succeeded|failed|interrupted)$/.test(type)) {
          running.delete(sid);
          if (sid === sessionID && type.endsWith('failed')) failure = scrub(data.error?.message || 'OpenCode could not finish.');
          if (running.size) return;
          // after its last subagent the chat starts again by itself with the result; give it that long
          if (sid === sessionID) finish().catch((e) => say(e.message));
          else timer = setTimeout(() => finish().catch((e) => say(e.message)), settle);
          return;
        }
        if (sid !== sessionID) return;
        const message = data.assistantMessageID;
        if (type === 'session.inbox.enqueued' && data.item.type === 'user') item({ id: data.inboxID, kind: 'user', text: data.item.payload.text });
        if (type === 'session.text.started') { part(message, 'text', data.ordinal); item({ id: `${message}:t${data.ordinal}`, kind: 'assistant', text: '' }); }
        if (type === 'session.text.delta') { part(message, 'text', data.ordinal).text += data.delta; emit({ type: 'delta', id: `${message}:t${data.ordinal}`, text: data.delta }); }
        if (type === 'session.text.ended') { part(message, 'text', data.ordinal).text = data.text; item({ id: `${message}:t${data.ordinal}`, kind: 'assistant', text: data.text }); }
        if (type === 'session.reasoning.ended' && data.text.trim()) { part(message, 'reasoning', data.ordinal).text = data.text; item({ id: `${message}:r${data.ordinal}`, kind: 'thinking', text: clip(data.text) }); }
        if (type === 'session.tool.input.started') tool(data, {});
        if (type === 'session.tool.called') tool(data, { status: 'running', input: data.input });
        if (type === 'session.tool.success') tool(data, { status: 'completed', content: data.content, metadata: data.metadata });
        if (type === 'session.tool.failed') tool(data, { status: 'error', error: data.error, content: data.content, metadata: data.metadata });
      }

      const unsubscribe = oc.subscribe((e) => { try { on(e); } catch (err) { console.error(`OpenCode event ${e.type}: ${err.message}`); } });
      try {
        if (id) {
          for (const s of (await c.session.list({ parentID: id, limit: 100 })).data) children.set(s.id, s.agent || '');
          await apply();
          await waiting();
        }
        if (setup?.system) await c.experimental.session.instructions.entry.put({ sessionID, key: 'homebot', value: setup.system });
      } catch (e) { unsubscribe(); throw e; }
      emit({ type: 'id', id: sessionID });

      return {
        send(text, files) {
          busy = true; stopping = false; failure = '';
          emit({ type: 'state', state: 'working' });
          (async () => {
            await apply(); // the config may have changed since the last message; without its rules nothing is sent
            scrub = scrubber(await secrets(c, location));
            if (stopping || closed) return idle();
            const images = imageFiles(files).filter((f) => fs.existsSync(f)).map((f) => ({ uri: pathToFileURL(f).href, name: path.basename(f) }));
            await c.session.prompt({ sessionID, text, ...(images.length ? { files: images } : {}) });
          })().catch((e) => {
            const why = clip(scrub(e.message));
            say(why);
            emit({ type: 'failed', error: why });
            idle();
          });
        },
        setMode(next) { current = next; return apply(); },
        denies: (command) => denied(configured, command),
        async stop() {
          stopping = true;
          try {
            c = await oc.client();
            await Promise.all([sessionID, ...children.keys()].filter((s) => s === sessionID || running.has(s)).map((s) => c.session.interrupt({ sessionID: s })));
          } catch (e) { say(e.message); running.clear(); idle(); }
        },
        close() {
          closed = true;
          clearTimeout(timer);
          unsubscribe();
          for (const over of asks.values()) over.abort();
          asks.clear();
        },
      };
    },
  };
}
