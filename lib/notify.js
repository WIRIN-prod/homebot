// What a system notification says, and whether this device wants them (localStorage `homebot-notify`).
export const headline = (n) => `${n.kind === 'blocked' ? 'Needs you' : 'Done'}: ${n.label || n.session}`;

// in the Android app they are on unless turned off; a browser has to opt in
export const notifyOn = ({ inApp, stored }) => (inApp ? stored !== 'off' : stored === 'on');

// The service's notices this device has not shown yet. last: the newest id it knows, null before its first look (what was already there is not news).
export const unshown = (last, notices) => ({
  fresh: last === null ? [] : notices.filter((n) => n.id > last),
  last: Math.max(last || 0, ...notices.map((n) => n.id)),
});

// Its channel in the Android app (MainActivity.java). A server notice may name one as its kind: usage, board, apps.
export const channelOf = ({ kind, key }) => ({ blocked: 'needs_you', done: /^t_/.test(key) ? 'board' : 'finished', failed: 'apps' })[kind] || kind;
