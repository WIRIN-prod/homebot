// Home's and the phone Overview's list: every chat, ticket and terminal, grouped by what it is doing.
import { DAY } from './seen.js';

const GROUPS = [['needs', 'Needs you'], ['finished', 'Finished'], ['working', 'Running'], ['idle', 'Idle']];
const newest = (a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0);

// steps: the chats of tickets and of the board's forms; termGroup(terminal): 'needs' | 'working' | 'quiet'
// seen: what this device has opened (lib/seen.js)
export function overviewGroups({ sessions, steps = [], tickets = [], terminals = [] }, termGroup, { seen = {}, now = Date.now() } = {}) {
  const of = (state) => (state === 'needs' || state === 'working' ? state : 'idle'); // done, settled and snoozed are idle
  // a ticket is listed once: of its run's chats only those that ask, which carry the answer buttons
  const listed = new Set(tickets.filter((t) => t.state === 'needs' || t.state === 'running').map((t) => t.id));
  // finished steps are history, on the board
  const live = steps.filter((s) => s.ticket && of(s.state) !== 'idle' && (s.state === 'needs' || !listed.has(s.ticket)));
  const chats = [...sessions, ...live].filter((s) => !s.side);
  const said = new Set(chats.filter((s) => s.state === 'needs').map((s) => s.ticket));
  const row = (id, at, it) => ({ id, at, unread: !((seen[id] || 0) >= at), ...it });
  // state 'done' ends once opened anywhere, so a chat stays here by its time, not by that
  const finished = [
    ...sessions.filter((s) => !s.side && s.chat && (s.state === 'done' || s.state === 'idle') && !s.settled && !(s.snooze > now) && !s.waiting && !s.resume && now - s.updated < DAY)
      .map((s) => row(s.id, s.updated, { chat: s })),
    ...tickets.filter((t) => t.state === 'finished' && now - t.finished < DAY && !said.has(t.id)).map((t) => row(t.id, t.finished, { ticket: t })),
  ].sort((a, b) => b.at - a.at);
  const done = new Set(finished.map((r) => r.id));
  const ticketsIn = { needs: 'needs', working: 'running' };
  return GROUPS.map(([key, label]) => {
    const mine = key === 'finished' ? [] : chats.filter((s) => of(s.state) === key && !done.has(s.id));
    return { key, label, chats: key === 'idle' ? mine.sort(newest) : mine,
      rows: key === 'finished' ? finished : [],
      tickets: tickets.filter((t) => t.state === ticketsIn[key] && !said.has(t.id)),
      terminals: key === 'finished' ? [] : terminals.filter((t) => of(termGroup(t)) === key) };
  }).filter((g) => g.chats.length || g.rows.length || g.tickets.length || g.terminals.length);
}
