import { hide } from './hide.js';

// What the page and the Android app should tell you, besides terminals changing state. Both poll this list and show each notice once per device.
// Each is for one person, or for the members of a team project (`by`, `team`); neither: for the owner of the install.
// shortcut: the newest 500 for everyone together; keep a number per person if a busy install drops them unread.
export function createNotices({ limit = 500, now = Date.now, initial = [], keep = null } = {}) {
  let list = initial, last = initial.at(-1)?.id || 0, whose = ({ to }) => (to ? { by: to } : {});
  return {
    // title: the whole headline; url: the Homebot link a tap opens, such as /?app=weather; session: the chat it is about, if any.
    // to: the person it is for; project: or the project it is about; app: or the app
    add({ kind, title, text = '', url, session, to, project, app }) {
      const at = now();
      last = Math.max(at, last + 1); // from the clock, so ids keep growing after a restart: devices remember the last one they showed
      list = [...list, { id: last, at, kind, title: hide(title), text: hide(text).slice(0, 300), url, ...(session ? { session } : {}), ...whose({ to, project, app }) }].slice(-limit);
      keep?.(list);
    },
    whose(fn) { whose = fn; },
    list: () => list,
    remove(test) { list = list.filter((n) => !test(n)); keep?.(list); },
  };
}
