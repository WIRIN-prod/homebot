import { hide } from './hide.js';

// What the page and the Android app should tell you, besides terminals changing state. Both poll this list and show each notice once per device.
// Each is for one person, or for the members of a team project (`by`, `team`); neither: for the owner of the install.
// The newest 500 are kept for each person or team they are for, so one's activity drops nobody else's.
export function createNotices({ limit = 500, now = Date.now, initial = [], keep = null } = {}) {
  let list = initial, last = initial.at(-1)?.id || 0, whose = ({ to }) => (to ? { by: to } : {});
  return {
    // title: the whole headline; url: the Homebot link a tap opens, such as /?app=weather; session: the chat it is about, if any.
    // to: the person it is for; project: or the project it is about; app: or the app
    add({ kind, title, text = '', url, session, to, project, app }) {
      const at = now();
      last = Math.max(at, last + 1); // from the clock, so ids keep growing after a restart: devices remember the last one they showed
      const n = { id: last, at, kind, title: hide(title), text: hide(text).slice(0, 300), url, ...(session ? { session } : {}), ...whose({ to, project, app }) };
      const theirs = (x) => x.team === n.team && (!!n.team || x.by === n.by);
      let over = list.filter(theirs).length + 1 - limit;
      list = [...list.filter((x) => !(over > 0 && theirs(x) && over--)), n];
      keep?.(list);
    },
    whose(fn) { whose = fn; },
    list: () => list,
    remove(test) { list = list.filter((n) => !test(n)); keep?.(list); },
  };
}
