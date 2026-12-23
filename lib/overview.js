// The phone's Overview: every open session, grouped by what it is doing.
const GROUPS = [['needs', 'Needs you'], ['working', 'Working'], ['idle', 'Idle']];
const newest = (a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0);

// steps: the chats of tickets and of the board's forms; termGroup(terminal): 'needs' | 'working' | 'quiet'
export function overviewGroups({ sessions, steps = [], tickets = [], terminals = [] }, termGroup) {
  const of = (state) => (state === 'needs' || state === 'working' ? state : 'idle'); // done, settled and snoozed are idle
  // of a ticket's chats only the live ones: finished steps are history, on the board
  const chats = [...sessions, ...steps.filter((s) => s.ticket && of(s.state) !== 'idle')].filter((s) => !s.side);
  const said = new Set(chats.filter((s) => s.state === 'needs').map((s) => s.ticket));
  // a ticket that waits for you with no chat saying so: questions, an OK to start, a failure
  const waiting = tickets.filter((t) => t.state === 'needs' && !said.has(t.id));
  return GROUPS.map(([key, label]) => {
    const mine = chats.filter((s) => of(s.state) === key);
    return { key, label, chats: key === 'idle' ? mine.sort(newest) : mine,
      tickets: key === 'needs' ? waiting : [],
      terminals: terminals.filter((t) => of(termGroup(t)) === key) };
  }).filter((g) => g.chats.length || g.tickets.length || g.terminals.length);
}
