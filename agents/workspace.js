// Projects and open sessions, kept in one small file. A session stays until you close it; its conversation
// belongs to Claude, Codex or OpenCode, so closing one only removes it from here.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { QUICK_MAX, quickProblem } from '../lib/quick.js';
import { cut } from '../lib/title.js';
import { runTests } from './branch-check.js';
import { CHAT_RE, EFFORT_RE, fail, isFolder, modeFits, MODEL_RE } from './check.js';
import { pathProblem } from './setup.js';

const ID_RE = /^[\w.-]{1,64}$/;
const LABELS = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };
// a saved list of quick commands with one added, or changed when it names one
function withQuick(list, { id, label, kind, text }) {
  const wrong = quickProblem({ label, kind, text });
  if (wrong) throw fail(400, wrong);
  if (id && !list.some((c) => c.id === id)) throw fail(404, 'That command is not there any more.');
  if (!id && list.length >= QUICK_MAX) throw fail(400, `A list holds at most ${QUICK_MAX}. Remove one first.`);
  const made = { id: id || `q_${crypto.randomBytes(5).toString('hex')}`, label: label.trim(), kind, text };
  return id ? list.map((c) => (c.id === id ? made : c)) : [...list, made];
}
const withoutQuick = (list, id) => { if (!list.some((c) => c.id === id)) throw fail(404, 'That command is not there any more.'); return list.filter((c) => c.id !== id); };
// ---- repeats by the calendar, in the time zone of whoever set them ----
const clockIn = (zone) => new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
const knownZone = (zone) => { try { return typeof zone === 'string' && !!zone && !!clockIn(zone); } catch { return false; } };
// what the clock and calendar there read at `t`, written as if it were UTC
function wall(t, zone) {
  const p = Object.fromEntries(clockIn(zone).formatToParts(t).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
const instant = (read, zone) => read - (wall(read - (wall(read, zone) - read), zone) - (read - (wall(read, zone) - read)));
const weekend = (read) => [0, 6].includes(new Date(read).getUTCDay());
// the first time after `after`, on a later date than `sc.at`, that falls on one of its days, at its time of day.
// The day and time are kept on the schedule, so a retry or a change of the clocks does not move later runs
function nextDay(sc, after) {
  let date = Math.floor(wall(sc.at, sc.zone) / 86_400_000) * 86_400_000, at;
  do {
    date += 86_400_000;
    at = instant(date + sc.clock, sc.zone);
  } while (at <= after || (sc.repeat === 'weekly' ? new Date(date).getUTCDay() !== sc.weekday : weekend(date)));
  return at;
}
const title = (s) => cut(s); // a chat's name
export const asStored = (p) => ({ id: p.id, label: p.label.trim(), cwd: p.cwd || '', ...(p.app ? { app: p.app } : {}), ...(p.build ? { build: String(p.build).trim() } : {}), ...(p.test ? { test: p.test.trim() } : {}), ...(p.copy?.trim() ? { copy: p.copy.trim() } : {}), ...(p.setup?.trim() ? { setup: p.setup.trim() } : {}), ...(p.commands?.length ? { commands: p.commands } : {}), ...(p.fav ? { fav: true } : {}), ...(p.hidden ? { hidden: true } : {}), ...(p.by ? { by: p.by } : {}), ...(p.team ? { team: p.team } : {}) });
// where the app runs is a link you will be sent to, so only a web address
const webAddress = (s) => { try { return ['http:', 'https:'].includes(new URL(s).protocol) && s.length <= 300; } catch { return false; } };
// sent when the limit has reset: the conversation is still there, so it carries on rather than starting over
export const CONTINUE = 'The usage limit has reset. Continue where you left off. Check what is already done before repeating any step.';
const TRIES = 10;
// the chats that set up a workflow or a new ticket have only the tools for that
const kindOf = (s) => (s.workflow ? { kind: 'workflow' } : s.newTicket ? { kind: 'ticket' } : {});
export const wellFormed = (p) => p && typeof p.id === 'string' && ID_RE.test(p.id) && typeof p.label === 'string' && p.label.trim() && p.label.trim().length <= 40
  && (!p.app || webAddress(p.app)) && (!p.build || (typeof p.build === 'string' && p.build.length <= 300)) && (!p.test || (typeof p.test === 'string' && p.test.length <= 500 && !/[\r\n]/.test(p.test)))
  && (!p.copy || (typeof p.copy === 'string' && p.copy.length <= 4000 && !pathProblem(p.copy))) && (!p.setup || (typeof p.setup === 'string' && p.setup.length <= 500 && !/[\r\n]/.test(p.setup)))
  && (!p.commands || (Array.isArray(p.commands) && p.commands.length <= QUICK_MAX && p.commands.every((c) => c && typeof c.id === 'string' && !quickProblem(c))));

function read(file, seed) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    let projects = [];
    try { projects = JSON.parse(fs.readFileSync(seed, 'utf8')).filter(wellFormed).map(asStored); } catch {} // tmuxlab's, once
    return { projects, sessions: [], schedules: [] };
  }
  try {
    const data = JSON.parse(text);
    if (Array.isArray(data.projects) && Array.isArray(data.sessions)) return { schedules: [], ...data };
  } catch {}
  throw new Error(`${file} is damaged. Fix or move it; it will not be overwritten.`);
}

// tables: where it is kept once there are accounts (tables.js), and `initial` what they hold. owners: whose each chat is,
// and record(key, owner, chat) to keep that
export function createWorkspace({ hub, file, seed = '', notices = null, now = Date.now, every = 30_000, tables = null, initial = null, owners = [], record = null, first = '', appOwner = () => undefined, away = false, checkMs = 60_000 }) {
  const state = initial || read(file, seed);
  const busy = new Set(); // sessions whose first message is on its way
  const chats = new Map(owners), recorded = new Set(chats.keys());
  // an id an agent reports for a new chat must not be one of these
  hub.taken?.((key) => chats.has(key) || state.sessions.some((s) => s.chat === key));
  let recording = Promise.resolve();
  // a chat stays its person's after it is closed
  // a board's chat in a team's project runs in that project's workspace
  const workOf = (s) => ((s.ticket || s.workflow || s.newTicket) && s.team && s.project) || '';
  const projectOf = (id) => state.projects.find((p) => p.id === id);
  const keepOwner = (s, from) => {
    if (!s.chat || (!s.by && !chats.has(s.chat))) return;
    const work = workOf(s) || chats.get(s.chat)?.work;
    // the project it is in, and whose team's: that team's lead may read it
    const placed = 'project' in s ? { project: s.project, lead: projectOf(s.project)?.team } : chats.get(s.chat);
    const owner = { ...(s.by ? { by: s.by } : {}), ...(s.team ? { team: s.team } : {}), ...(work ? { work } : {}), ...(placed?.project ? { project: placed.project, lead: placed.lead } : {}) };
    chats.set(s.chat, owner);
    if (record) recording = recording.then(() => record(s.chat, owner, { provider: s.provider, cwd: s.cwd, title: s.name, created: s.created }, from)).then(() => recorded.add(s.chat), (e) => console.error(`database: ${e.message}`));
  };
  const writeFile = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };
  const keep = tables?.keeper('workspace.json');
  const save = () => (keep ? keep(state, writeFile) : writeFile());
  save();
  for (const s of state.sessions) keepOwner(s); // those opened before chats had a lasting owner
  // away: chats work in workspaces, where only the runner can look for a folder
  const there = away ? (p) => typeof p === 'string' && path.isAbsolute(p) : isFolder;
  // whose a board or a draft is: a team's id, a person's, or '' for the first owner (and where there are no accounts)
  const personKey = (user) => (user && user !== first ? user : '');
  notices?.whose(({ to, project, app }) => {
    const owner = app && appOwner(app);
    if (owner) return { by: owner.user, ...(owner.team ? { team: owner.team } : {}) };
    const p = !to && projectOf(project);
    const by = to || p?.by;
    return { ...(by ? { by } : {}), ...(p?.team ? { team: p.team } : {}) };
  });

  let permit = null; // guard
  let afford = null; // budget
  let line = null; // queue
  let check = (sc, ms) => runTests(sc.check, sc.cwd, { ms }); // a schedule's check command; with accounts the server says where
  const get = (id) => { const s = state.sessions.find((x) => x.id === id); if (!s) throw fail(404, 'That session is closed.'); return s; };
  // a team chat is written in by more than its starter: what waited is asked again about whoever wrote it, as they stand now
  const writer = async (s, by) => { if (by && by !== (s.by || first)) await permit?.({ by, project: s.project, into: s.chat, ticket: s.ticket }); };
  const projectId = (id) => { if (id && !state.projects.some((p) => p.id === id)) throw fail(400, 'No such project.'); return id || ''; };
  let usable = null; // placing
  // the project a chat is in: the one kept for it, else the deepest one over its folder that its owner may use
  const holding = async (cwd, chat) => {
    const owner = chats.get(chat), kept = owner?.project;
    if (kept && projectOf(kept)) return kept;
    const may = usable ? await usable(owner?.by || first) : () => true;
    return state.projects.filter((p) => p.cwd && (cwd === p.cwd || cwd.startsWith(`${p.cwd.replace(/\/$/, '')}/`)) && may(p)).sort((a, b) => b.cwd.length - a.cwd.length)[0]?.id || '';
  };
  const add = (fields) => {
    const s = { id: `s_${crypto.randomBytes(6).toString('hex')}`, project: '', mode: 'ask', model: '', effort: '', chat: '', named: false, created: Date.now(), ...fields };
    state.sessions.push(s);
    save();
    keepOwner(s);
    return s;
  };
  // the hub keeps these conversations running, and knows them even when they drop off the recent list
  hub.use((key) => { const s = state.sessions.find((x) => x.chat === key); return s && { cwd: s.cwd, title: s.name, created: s.created, mode: s.mode, model: s.model, effort: s.effort, ...kindOf(s), ...(s.setup ? { setup: s.setup } : {}) }; });

  // side chats stay quiet, and a ticket's steps are told by the ticket
  hub.onNews((chat, kind) => {
    const s = state.sessions.find((x) => x.chat === chat);
    if (s && !s.side && !s.ticket && !s.newTicket) notices?.add({ kind, title: `${kind === 'blocked' ? 'Needs you' : 'Done'}: ${s.name}`, text: hub.state(chat).line, url: `/?s=${s.id}`, session: s.id, to: s.by });
  });

  // ---- carrying on after a usage limit ----
  const backoff = (tries) => now() + Math.min(3_600_000, 300_000 * 2 ** tries);
  // when the limits that are used up start again; 0 when none is (or nobody can say)
  async function fullUntil(provider, by) {
    try {
      const windows = await hub.usage(provider, true, by ? { by } : undefined);
      return Math.max(0, ...windows.filter((w) => w.used >= 100 && w.resets > now() && !w.label.includes('·')).map((w) => w.resets));
    } catch { return 0; }
  }
  function schedule(s, at) {
    if ((s.tries || 0) >= TRIES) {
      delete s.resume;
      hub.note(s.chat, 'The usage limit is still in the way after ten tries. Send a message when you want to try again.');
    } else s.resume = { at };
    save();
  }
  // ---- telling you the usage is back: one wait per provider, kept apart from the chats, so cancelling or closing one changes nothing ----
  const checking = new Set(); // providers being asked right now
  function awaitReset(provider, resets, by = '') {
    const who = [...new Set([...(state.limits?.[provider]?.who || []), by])];
    if (state.limits?.[provider]) state.limits[provider].who = who;
    const at = resets > now() ? resets + 60_000 : backoff(0); // no reset time: the first check finds it
    const waiting = state.limits?.[provider];
    // the earliest check is enough: one that finds it still full moves on to the later reset
    if (waiting && waiting.at <= at && !checking.has(provider)) return;
    (state.limits ||= {})[provider] = { at, tries: 0, who };
    save();
  }
  async function checkReset(provider) {
    const waiting = state.limits[provider];
    checking.add(provider);
    try {
      const by = waiting.who?.find(Boolean) || first;
      const windows = (await hub.usage(provider, true, by ? { by } : undefined).catch(() => [])).filter((w) => !w.label.includes('·'));
      if (state.limits[provider] !== waiting) return; // refused again meanwhile: that wait counts
      const full = windows.filter((w) => w.used >= 100);
      if (!windows.length || full.length) { // still full, or nobody can say
        const until = Math.max(0, ...full.map((w) => w.resets || 0));
        state.limits[provider] = { ...(until > now() ? { at: until + 60_000, tries: 0 } : { at: backoff(waiting.tries), tries: waiting.tries + 1 }), who: waiting.who };
        return save();
      }
      delete state.limits[provider];
      save();
      for (const to of waiting.who || ['']) notices?.add({ kind: 'usage', title: `${LABELS[provider]} usage is back`, text: 'The usage limit has reset.', url: '/', to: to || undefined });
    } finally { checking.delete(provider); }
  }
  hub.onEnd((chat, limit) => {
    const s = state.sessions.find((x) => x.chat === chat);
    if (limit) awaitReset(chat.split(':')[0], limit.resets, s?.by);
    if (!s) return;
    if (!limit) { if (s.tries) { s.tries = 0; save(); } return; }
    hub.note(chat, 'Usage limit reached. This chat will continue by itself when the limit resets.');
    const given = limit.resets > now() ? limit.resets + 60_000 : 0; // a minute's grace
    schedule(s, given || backoff(s.tries || 0));
    if (!given && s.resume) fullUntil(s.provider, s.by || first).then((until) => { if (until && s.resume) schedule(s, until + 60_000); });
  });
  async function carryOn(s, forced) {
    delete s.resume;
    busy.add(s.id);
    let release;
    try {
      const until = forced ? 0 : await fullUntil(s.provider, s.by || first);
      if (!state.sessions.includes(s)) return;
      if (until) return schedule(s, until + 60_000);
      release = line ? line.claim({ ...jobOf(s), first: false, start: () => carryOn(s, false) }) : () => {};
      if (!release) { s.resume = { at: now() + 30_000 }; return save(); } // waits in line, and survives a restart
      try { await permit?.(s); await writer(s, hub.senderOf?.(s.chat)); } catch (e) {
        if (e.status !== 403) throw e;
        hub.note(s.chat, e.message);
        return save();
      }
      s.tries = (s.tries || 0) + 1;
      save();
      await hub.send(s.chat, CONTINUE, s.mode, [], { by: hub.senderOf?.(s.chat) });
    } catch (e) {
      if (e.budget) { hub.note(s.chat, e.message); s.tries--; s.resume = { at: now() + 3_600_000 }; return save(); }
      console.error(e);
      schedule(s, backoff(s.tries || 0));
    } finally { busy.delete(s.id); release?.(); }
  }
  // ---- waiting for a free agent (queue.js). The message is kept with its chat until it is its turn ----
  const HELD = 3_600_000, WAITING = 200_000, WAITING_FILES = 20;
  const jobOf = (s) => ({ id: `chat:${s.id}`, kind: 'agents', person: s.by || first, team: projectOf(s.project)?.team || '', first: !s.waiting?.background, since: s.waiting?.since, start: () => deliver(s) });
  async function deliver(s) {
    const w = s.waiting;
    if (!w || !state.sessions.includes(s) || busy.has(s.id)) return;
    const release = line.claim(jobOf(s));
    if (!release) return;
    delete s.waiting;
    save();
    try {
      await api.saved(); // written first: a restart must not send it a second time
      await api.send(s.id, { text: w.text, files: w.files, answers: w.answers, decline: w.decline, by: w.by, admitted: true });
    } catch (e) {
      // kept, and tried again in an hour where a budget was the reason; else only you can send or drop it
      s.waiting = { ...w, error: e.message, at: e.budget ? now() + HELD : null };
      save();
      if (s.chat) hub.note(s.chat, e.message);
    } finally { release(); }
  }
  // ---- messages set for later ----
  const DAY = 86_400_000, HOUR = 3_600_000;
  const running = new Set();
  // the next one, not every one that was missed. A one-off stays where it is
  function advance(sc) {
    delete sc.moved;
    if (sc.repeat === 'daily') sc.at += DAY * Math.ceil((now() - sc.at + 1) / DAY);
    else if (sc.repeat !== 'once') sc.at = nextDay(sc, now());
  }
  async function runSchedule(sc) {
    running.add(sc.id);
    try {
      // `into`: the chat it writes to, which its author may since have lost
      await permit?.(sc.chat ? { ...sc, into: sc.chat } : sc); // before anything is opened for it
      await afford?.(sc);
      // a retry or a late start must not land a weekday message on a weekend
      if (sc.repeat === 'weekdays' && weekend(wall(now(), sc.zone))) { sc.at = nextDay(sc, now()); return; }
      if (sc.check) {
        const result = await check(sc, checkMs);
        if (!state.schedules.includes(sc) || sc.failed) return; // cancelled or stopped while it ran
        if (!result.passed) {
          sc.skipped = { at: now(), why: result.timedOut ? `the check did not finish in ${Math.round(checkMs / 1000)} seconds` : 'the check command failed' };
          sc.tries = 0; delete sc.error; advance(sc);
          return;
        }
      }
      let s = sc.chat && state.sessions.find((x) => x.chat === sc.chat);
      if (sc.chat) s ||= await api.reopen(sc.chat);
      else s = api.createSession({ provider: sc.provider, cwd: sc.cwd, project: sc.project, mode: sc.mode, name: sc.text, by: sc.by });
      if (sc.by) api.own(s.id, sc.by);
      if (['working', 'needs'].includes(hub.state(s.chat).state)) { sc.at = now() + 600_000; save(); return; } // it is in the middle of something
      await api.send(s.id, { text: sc.text, background: true });
      sc.last = now(); sc.tries = 0; delete sc.error; delete sc.skipped;
      if (sc.repeat === 'once') state.schedules = state.schedules.filter((x) => x !== sc);
      else advance(sc);
    } catch (e) {
      if (e.budget) { sc.error = e.message; sc.at = now() + HOUR; return; } // waits for room, however long
      sc.error = e.message; sc.tries = (sc.tries || 0) + 1;
      if (sc.tries >= 3) { sc.failed = true; } else sc.at = now() + HOUR;
    } finally { running.delete(sc.id); save(); }
  }
  const tick = () => Promise.all([
    ...state.sessions.filter((s) => s.resume && s.resume.at <= now() && !busy.has(s.id)).map((s) => carryOn(s, false)),
    ...state.sessions.filter((s) => line && s.waiting && !line.has(`chat:${s.id}`) && (!s.waiting.error || (s.waiting.at && s.waiting.at <= now()))).map(deliver),
    ...state.schedules.filter((sc) => sc.at <= now() && !sc.failed && !(sc.skipped && sc.repeat === 'once') && !running.has(sc.id)).map(runSchedule),
    ...Object.keys(state.limits || {}).filter((p) => state.limits[p].at <= now() && !checking.has(p)).map(checkReset),
  ]);
  if (every) setInterval(tick, every).unref();

  const checkMode = (provider, mode) => { if (!modeFits(provider, mode)) throw fail(400, 'Unknown permission setting.'); };
  const checkModel = (model) => { if (model && !MODEL_RE.test(model)) throw fail(400, 'Model names use letters, digits, dots, dashes and colons.'); };
  const checkEffort = (effort) => { if (!EFFORT_RE.test(effort)) throw fail(400, 'Unknown effort level.'); };

  const api = {
    tick,
    queueWith(queue) { line = queue; },
    cancelWaiting(id) {
      const s = get(id);
      line?.cancel(`chat:${s.id}`);
      delete s.waiting;
      save();
    },
    // fn(schedule) throws where a budget has no room, before anything is opened for it
    budget(fn) { afford = fn; },
    // with accounts: fn(schedule, ms) runs its check where that person's commands run, and throws when they may not
    checker(fn) { check = fn; },
    // with accounts: fn(user) says which projects a chat of that person's may be filed under
    placing(fn) { usable = fn; },
    // with accounts: fn({ by, project, mode }) throws when that person may not have an agent work there
    guard(fn) {
      permit = fn;
      hub.before?.(async (chat, by) => { const s = api.sessionOf(chat); if (s) { await fn(s); await writer(s, by); } });
    },
    personKey,
    setFirst: (user) => { first = user || ''; },
    firstUser: () => first,
    boardOf: (id) => { const p = projectOf(id); return p?.team || personKey(p?.by); },
    isTeam: (scope) => state.projects.some((p) => p.team === scope),
    async resume(id, action) {
      const s = get(id);
      if (!s.resume) throw fail(409, 'This chat is not waiting for a limit.');
      if (action === 'now') return carryOn(s, true);
      delete s.resume;
      s.tries = 0;
      save();
    },
    // `chat` carries on that conversation; without it a new one starts in the project
    async addSchedule({ replaces = '', project: id, provider, chat = '', text, at, repeat, zone, check: command = '', mode = 'ask', by = '' }) {
      // each person's own count
      const full = () => { if (state.schedules.filter((x) => (x.by || '') === by && x.id !== replaces).length >= 50) throw fail(400, 'That is a lot of scheduled messages. Cancel some first.'); };
      full();
      if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw fail(400, 'Write the message to send, up to 4000 characters.');
      if (!['once', 'daily', 'weekdays', 'weekly'].includes(repeat)) throw fail(400, 'Choose once, every day, weekdays or every week.');
      const calendar = repeat === 'weekdays' || repeat === 'weekly';
      if (calendar && !knownZone(zone)) throw fail(400, 'Your time zone is not known, so the days cannot be worked out.');
      if (typeof command !== 'string' || command.length > 500 || /[\r\n\0]/.test(command)) throw fail(400, 'A check command is one line, up to 500 characters.');
      if (!Number.isFinite(at) || at < now() - 60_000 || at > now() + 366 * DAY) throw fail(400, 'Choose a time within the next year.');
      const sc = { id: `r_${crypto.randomBytes(5).toString('hex')}`, text: text.trim(), at: Math.round(at), repeat, created: now(), ...(command.trim() ? { check: command.trim() } : {}), ...(by ? { by } : {}) };
      if (calendar) {
        const read = wall(sc.at, zone);
        Object.assign(sc, { zone, clock: ((read % DAY) + DAY) % DAY }, repeat === 'weekly' ? { weekday: new Date(read).getUTCDay() } : {});
        if (repeat === 'weekdays' && weekend(read)) Object.assign(sc, { at: nextDay(sc, sc.at), moved: true });
      }
      if (chat) {
        if (!CHAT_RE.test(chat)) throw fail(400, 'Bad request.');
        const found = await hub.info(chat);
        Object.assign(sc, { chat, provider: found.provider, cwd: found.cwd, project: await holding(found.cwd, chat), title: title(found.title || '') });
      } else {
        const p = state.projects.find((x) => x.id === id && x.cwd);
        if (!p) throw fail(400, 'Choose a project that has a folder.');
        if (!hub.providers.includes(provider)) throw fail(400, 'Unknown agent.');
        checkMode(provider, mode);
        Object.assign(sc, { provider, cwd: p.cwd, project: p.id, mode, title: p.label });
      }
      full(); // others may have been added while the chat was looked up
      if (replaces && !state.schedules.some((x) => x.id === replaces)) throw fail(404, 'That is not scheduled any more.'); // it was sent or cancelled meanwhile
      state.schedules = [...state.schedules.filter((x) => x.id !== replaces), sc]; save();
      return sc;
    },
    // whose an open chat is: whoever it was started by, or first taken up by
    own(id, by) { const s = get(id); if (s.by) return; s.by = by; save(); keepOwner(s); },
    // shared: its team project's members may read it
    share(id, on) {
      const s = get(id), team = projectOf(s.project)?.team;
      if (on && !team) throw fail(400, 'Only a chat in a team’s project can be shared with the team.');
      if (on) s.team = team; else delete s.team;
      save(); keepOwner(s);
    },
    sessionOf: (chat) => (chat ? state.sessions.find((s) => s.chat === chat) : undefined),
    // an open session does not say which team workspace its chat runs in: the chat's own record does
    chatOwner: (chat) => { const s = api.sessionOf(chat), work = chats.get(chat)?.work; return s ? (work ? { ...s, work } : s) : chats.get(chat) || {}; },
    stored: (chat) => recorded.has(chat),
    saved: async () => { if (tables && !tables.holds?.('workspace.json')) save(); await recording; await tables?.saved(); }, // only what changed is written
    // the same, but only for whose things are: what a permission check waits for
    filed: async () => { if (tables && !tables.holds?.('workspace.json')) save(); await recording; await tables?.filed(); },
    // until the database holds every notice: asked only where notices are listed, as their writes are the slowest to wait for
    noticesFiled: () => tables?.noticed(),
    ownSchedule(id, by) { const sc = state.schedules.find((x) => x.id === id); if (sc) { sc.by = by; save(); } },
    // how many of their chats are answering or waiting for them: what stopFor would end
    running: (user) => state.sessions.filter((s) => s.by === user && s.chat && (['working', 'needs'].includes(hub.state(s.chat).state) || hub.background?.(s.chat))).length,
    // a removed or suspended person: their replies and waits end, and their scheduled messages stay but do not run
    stopFor(user, why = 'Its owner was removed or suspended.') {
      for (const sc of state.schedules) if (sc.by === user && !sc.failed) Object.assign(sc, { failed: true, off: true, error: why });
      for (const s of state.sessions.filter((x) => x.by === user)) {
        delete s.resume;
        delete s.waiting;
        if (busy.has(s.id)) api.closeSession(s.id); // still starting: closing is what stops it from arriving
        else if (s.chat && (['working', 'needs'].includes(hub.state(s.chat).state) || hub.background?.(s.chat))) hub.release(s.chat); // the agent's process ends
      }
      save();
    },
    resumeFor(user) {
      for (const sc of state.schedules) if (sc.by === user && sc.off) { delete sc.failed; delete sc.off; delete sc.error; sc.tries = 0; }
      save();
    },
    owned: (user) => api.quickOf(user).length + [...state.sessions, ...state.schedules, ...state.projects.filter((p) => !p.team)].filter((x) => x.by === user).length,
    handOver(user, to) {
      // another person's instructions never run as the new owner by themselves
      for (const sc of state.schedules) if (sc.by === user) { delete sc.off; Object.assign(sc, { failed: true, mode: 'ask', error: 'Handed over to you. Check it, then cancel it and schedule it again if you want it.' }); }
      for (const x of [...state.sessions, ...state.schedules, ...state.projects]) if (x.by === user) x.by = to;
      for (const x of Object.values(state.retired || {})) if (x.by === user) x.by = to;
      if (state.quick?.[user]) { state.quick[to] = [...api.quickOf(to), ...state.quick[user]]; delete state.quick[user]; }
      for (const [chat, owner] of chats) if (owner.by === user) keepOwner({ ...owner, by: to, chat, provider: chat.split(':')[0], cwd: '', name: '' }, user);
      save();
    },
    // deleted for good (data-delete.js): what was one person's alone, or one team's, and the chats named
    purge({ user, team, projects, gone = [] }) {
      // with neither named, only what `gone` names: a record without an owner is nobody's in particular
      const theirs = (x) => (team ? x.team === team : !!user && x.by === user && !x.team);
      for (const id of state.sessions.filter((x) => theirs(x) || gone.includes(x.chat)).map((x) => x.id)) if (state.sessions.some((x) => x.id === id)) api.closeSession(id);
      state.schedules = state.schedules.filter((x) => !(projects.has(x.project) || (user && x.by === user) || gone.includes(x.chat)));
      state.projects = state.projects.filter((p) => !projects.has(p.id));
      if (user) delete state.quick?.[user];
      for (const s of state.sessions) if (projects.has(s.project)) s.project = '';
      for (const [chat, owner] of chats) if (theirs(owner) || gone.includes(chat)) { chats.delete(chat); recorded.delete(chat); }
      save();
    },
    removeSchedule(id) {
      if (!state.schedules.some((x) => x.id === id)) throw fail(404, 'That is not scheduled any more.');
      state.schedules = state.schedules.filter((x) => x.id !== id); save();
    },
    // the list alone: what the queue's counters read. view() asks the queue for its lines, so they must not build it
    projects: () => state.projects,
    sessions: () => state.sessions, // as they are kept: view() adds what each is doing now
    view() {
      const queued = (s) => { const why = s.waiting.error || line?.say(`chat:${s.id}`) || 'Waiting to start.'; return { line: why, waiting: { text: s.waiting.text, why, stuck: !!s.waiting.error } }; };
      return { schedules: state.schedules, projects: state.projects, sessions: state.sessions.map((s) => ({ ...s, ...(busy.has(s.id) ? { state: 'working', line: '' } : hub.state(s.chat)), ...(s.resume ? { line: line?.say(`chat:${s.id}`) || 'Waiting for the usage limit to reset' } : {}), ...(s.waiting ? queued(s) : {}) })) };
    },
    saveProjects(list) {
      // an unsafe path is said as such, before the general refusal
      const unsafe = Array.isArray(list) && list.map((p) => typeof p?.copy === 'string' && pathProblem(p.copy)).find(Boolean);
      if (unsafe) throw fail(400, unsafe);
      // the limit is each person's own
      const owned = new Map();
      for (const p of Array.isArray(list) ? list : []) owned.set(p?.by, (owned.get(p?.by) || 0) + 1);
      if (!Array.isArray(list) || Math.max(0, ...owned.values()) > 200 || !list.every(wellFormed)) throw fail(400, 'Give each project a name of up to 40 characters, and a web address for its app.');
      if (new Set(list.map((p) => p.id)).size !== list.length) throw fail(400, 'Two projects share an id.');
      // quick commands change only through their own route, so a screen's old copy of the list cannot undo them
      const next = list.map((p) => asStored({ ...p, commands: state.projects.find((o) => o.id === p.id)?.commands }));
      // an unchanged folder may have vanished since; only new or changed ones must exist
      for (const p of next) if (p.cwd && state.projects.find((o) => o.id === p.id)?.cwd !== p.cwd && !there(p.cwd)) throw fail(400, `That folder does not exist: ${p.cwd}`);
      // a removed project's workspace, tickets and pipelines stay, so its id is only for whose it was
      const retired = { ...state.retired };
      for (const p of next) {
        const was = !state.projects.some((o) => o.id === p.id) && Object.hasOwn(retired, p.id) && retired[p.id];
        if (was && (was.team ? p.team !== was.team : p.team || (p.by || first) !== was.by)) throw fail(409, 'That project id is taken. Give it another name.');
        delete retired[p.id];
      }
      for (const p of state.projects) if (!next.some((n) => n.id === p.id)) Object.defineProperty(retired, p.id, { value: p.team ? { team: p.team } : { by: p.by || first }, enumerable: true, writable: true, configurable: true });
      if (Object.keys(retired).length) state.retired = retired; else delete state.retired;
      const teams = new Map(state.projects.map((p) => [p.id, p.team]));
      state.projects = next;
      for (const s of state.sessions) if (!next.some((p) => p.id === s.project)) s.project = '';
      save();
      // who leads a chat's project may read it: kept with the chat, so said again when a project changes team
      for (const s of state.sessions) if (teams.get(s.project) !== projectOf(s.project)?.team) keepOwner(s);
    },
    // quick commands: a project's stay on its record, a person's own (no project) are theirs alone
    quickOf: (user) => state.quick?.[user || ''] || [],
    saveQuick({ user, project: id, ...entry }) { api.changeQuick(user, id, (list) => withQuick(list, entry)); },
    removeQuick({ user, project: id, id: entry }) { api.changeQuick(user, id, (list) => withoutQuick(list, entry)); },
    changeQuick(user, id, change) {
      if (id) {
        const p = projectOf(id);
        if (!p) throw fail(404, 'No such project.');
        p.commands = change(p.commands || []);
        if (!p.commands.length) delete p.commands;
      } else (state.quick ||= {})[user || ''] = change(api.quickOf(user));
      save();
    },
    createSession({ provider, cwd, project: id, name, mode = 'ask', model = '', effort = '', ticket = '', workflow = '', newTicket = '', setup = null, by = '' }) {
      if (!hub.providers.includes(provider)) throw fail(400, 'Unknown agent.');
      if (!there(cwd)) throw fail(400, 'That folder does not exist.');
      checkMode(provider, mode); checkModel(model); checkEffort(effort);
      const team = ticket && projectOf(id)?.team; // a ticket's chats are its project team's; a draft's are one person's
      return add({ ...(by ? { by } : {}), ...(team ? { team } : {}), provider, cwd, project: projectId(id), mode, model, effort, name: title(name || '') || LABELS[provider], named: !!title(name || ''), ...(ticket ? { ticket } : {}), ...(workflow ? { workflow } : {}), ...(newTicket ? { newTicket } : {}), ...(setup ? { setup } : {}) }); // ticket: a step of that ticket's run; workflow: the chat that sets one up; newTicket: the chat beside the New ticket form (its project). All are reached from the board only
    },
    claim(id, ticket) {
      const s = state.sessions.find((x) => x.id === id);
      if (!s || s.ticket === ticket) return;
      s.ticket = ticket;
      const team = projectOf(s.project)?.team;
      if (team) s.team = team;
      save(); keepOwner(s);
    },
    async reopen(chat) {
      const open = state.sessions.find((s) => s.chat === chat);
      if (open) return open;
      const found = await hub.info(chat);
      if (found.archived) throw fail(410, 'The original chat was deleted, so this copy can only be read.');
      const project = await holding(found.cwd, chat);
      return state.sessions.find((s) => s.chat === chat) || add({ ...chats.get(chat), provider: found.provider, cwd: found.cwd, chat, project, name: title(found.title) || LABELS[found.provider], named: true });
    },
    updateSession(id, { name, project: to, mode, model, effort, pinned, settled, snooze }) {
      const s = get(id);
      for (const [k, v] of Object.entries({ pinned, settled })) if (v !== undefined) { if (typeof v !== 'boolean') throw fail(400, 'Bad request.'); if (v) s[k] = true; else delete s[k]; }
      if (snooze !== undefined) { if (!Number.isFinite(snooze) || snooze < 0) throw fail(400, 'Bad request.'); if (snooze) s.snooze = snooze; else delete s.snooze; }
      const moved = to !== undefined && projectId(to) !== s.project;
      if (moved) { s.project = projectId(to); if (!(s.ticket || s.workflow || s.newTicket)) delete s.team; } // shared with the old project's team, not the new one
      if (name !== undefined) { if (!title(name)) throw fail(400, 'Give it a name.'); s.name = title(name); s.named = true; }
      // check everything before changing anything
      if (mode !== undefined) checkMode(s.provider, mode);
      if (model !== undefined) checkModel(model);
      if (effort !== undefined) checkEffort(effort);
      for (const [key, value] of Object.entries({ mode, model, effort })) if (value !== undefined) s[key] = value;
      save();
      if (moved) keepOwner(s);
      if (mode !== undefined && s.chat) hub.setMode?.(s.chat, mode);
      return s;
    },
    async send(id, { text, mode, files = [], steer = false, decline = false, answers, background = false, admitted = false, by }) {
      const s = get(id);
      // whoever the chat is, as they stand now: a step, a schedule or an answer starts nothing they may not
      if (permit) await permit({ by: s.by, project: s.project, mode: mode || s.mode });
      await writer(s, by);
      if (!there(s.cwd)) throw fail(409, `The folder this chat worked in is gone (${s.cwd}), so it can be read but not continued. A sub-ticket’s folder goes once its work is on the ticket’s branch.`);
      if (busy.has(id)) throw fail(409, 'It is still starting.');
      if (mode && mode !== s.mode) { checkMode(s.provider, mode); s.mode = mode; save(); if (s.chat) hub.setMode?.(s.chat, mode); }
      // writing yourself takes over from the wait
      if (s.resume) { delete s.resume; s.tries = 0; save(); }
      // A new turn waits its turn (queue.js). What goes into a running one does not, nor the board's chats: a step is
      // let in by tasks.js before its chat starts.
      let release = null;
      const running = s.chat && ['working', 'needs'].includes(hub.state(s.chat).state);
      if (line && !admitted && !running && !(s.ticket || s.workflow || s.newTicket)) {
        const before = s.waiting; // what already waits goes with it, first
        if (before) {
          text = `${before.text}\n\n${text}`; files = [...before.files, ...files]; answers ||= before.answers;
          if (text.length > WAITING || files.length > WAITING_FILES) throw fail(400, 'Too much is already waiting in this chat. Wait for it to be sent, or drop it.');
        }
        by ||= before?.by;
        const wait = { text, files, answers, decline, ...(by ? { by } : {}), since: before?.since ?? now(), ...(background && (!before || before.background) ? { background: true } : {}) };
        s.waiting = wait;
        release = line.claim(jobOf(s));
        if (release) delete s.waiting;
        else {
          try { await afford?.(by ? { ...s, by } : s); } catch (e) { api.cancelWaiting(id); if (before) s.waiting = before; throw e; }
          save();
          return { chat: s.chat, queued: true, waiting: true };
        }
        if (before) save();
      }
      try {
      let full = files.length ? `${text}\n\nAttached files:\n${files.join('\n')}` : text;
      // a message sent by an act element says which one, last, so the chat shows it answered also after a reload (read back by lib/chat.js splitAnswer)
      // a tapped answer is words, never a command: the agent wrote its label
      if (answers && /^\s*[/!]/.test(full)) full = `Answer: ${full}`;
      if (answers) full += `\n\n<answer-to>${answers}</answer-to>`;
      if (s.chat) { const { queued, ...more } = await hub.send(s.chat, full, s.mode, files, { steer, decline, answer: !!answers, by }); return { chat: s.chat, queued, ...more }; }
      busy.add(id);
      try {
        const owner = { by: s.by || first, project: s.project, work: workOf(s) };
        const chat = await hub.create({ owner, by, provider: s.provider, cwd: s.cwd, text: full, files, mode: s.mode, model: s.model, effort: s.effort, ...kindOf(s), ...(s.setup ? { setup: s.setup } : {}) });
        if (!state.sessions.includes(s)) { hub.release(chat); throw fail(404, 'That session is closed.'); }
        s.chat = chat;
        keepOwner(s);
        hub.setMode?.(chat, s.mode); // it may have been changed while the chat was starting
        if (!s.named) { s.name = title(text); s.named = true; }
        save();
        return { chat, queued: false };
      } finally { busy.delete(id); }
      } finally { release?.(); }
    },
    // a copy of the conversation up to `before` (all of it without), as a new session; the original is untouched
    async fork(id, { before, side, by }) {
      const s = get(id);
      if (!s.chat) throw fail(400, 'There is nothing to fork yet.');
      const chat = await hub.fork(s.chat, before);
      // only your own: others may have a side chat beside the same one
      if (side) for (const old of state.sessions.filter((x) => x.side === s.id && (x.by || first) === (by || s.by || first))) this.closeSession(old.id); // a page reload can leave one behind
      return add({ provider: s.provider, cwd: s.cwd, project: s.project, mode: s.mode, model: s.model, effort: s.effort, chat, ...(by || s.by ? { by: by || s.by } : {}),...(s.setup ? { setup: s.setup } : {}), // a step's blocked tools stay blocked
        name: title(`${s.name} (${side ? 'side chat' : 'fork'})`), named: true, ...(side ? { side: s.id } : {}) });
    },
    closeSession(id) {
      const gone = [get(id), ...state.sessions.filter((x) => x.side === id)];
      for (const s of gone) line?.cancel(`chat:${s.id}`);
      state.sessions = state.sessions.filter((x) => !gone.includes(x));
      save();
      for (const s of gone) if (s.chat) hub.release(s.chat);
    },
  };
  return api;
}
