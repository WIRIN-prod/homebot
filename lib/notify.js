// What a system notification says, and whether this device wants them (localStorage `homebot-notify`).
export const headline = (n) => `${n.kind === 'blocked' ? 'Needs you' : 'Done'}: ${n.label || n.session}`;

// in the Android app they are on unless turned off; a browser has to opt in
export const notifyOn = ({ inApp, stored }) => (inApp ? stored !== 'off' : stored === 'on');

// The service's notices this device has not shown yet. last: the newest id it knows, null before its first look (what was already there is not news).
export const unshown = (last, notices) => ({
  fresh: last === null ? [] : notices.filter((n) => n.id > last),
  last: Math.max(last || 0, ...notices.map((n) => n.id)),
});

// Whether a notice is still worth showing: not for a chat or terminal you are looking at or that is closed, nor a question already answered.
// One about neither (no session) always is.
export function current(notice, agents, watching) {
  if (!notice.session) return true;
  const now = agents.find((a) => a.key === notice.key);
  return !!now && notice.session !== watching && (notice.kind !== 'blocked' || now.state === 'blocked');
}

// One notification per chat or ticket, so a newer one replaces it; anything else has its own.
export const tagOf = (notice) => notice.session || `notice:${notice.id}`;

// Its channel in the Android app (MainActivity.java). A server notice may name one as its kind (usage, board, apps).
export const channelOf = ({ kind }) => ({ blocked: 'needs_you', done: 'finished', failed: 'apps' })[kind] || kind;

// The kinds Settings has a switch for, by channel. off: the ones turned off on this device (localStorage `homebot-notify-off`, comma-separated).
export const KINDS = [['finished', 'Finished'], ['needs_you', 'Needs you'], ['usage', 'Usage restored'], ['board', 'Ticket done'], ['apps', 'Apps']];
export const wanted = ({ on, off }, notice) => on && !off.includes(channelOf(notice));

// What the Android app's own look gets (KeepAlive.java), ready to post. after: the newest id it knows, or null; off: as above; agents: chats and tickets as { key, state }.
export function forApp({ after, off }, notices, agents) {
  const { fresh, last } = unshown(after, notices);
  return { last, notices: fresh.map((n) => ({ ...n, key: tagOf(n) })).filter((n) => wanted({ on: true, off }, n) && current(n, agents, ''))
    .map((n) => ({ id: n.id, channel: channelOf(n), title: n.title, text: n.text.slice(0, 140), tag: n.key, url: n.url })) };
}
