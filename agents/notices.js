// What the page and the Android app should tell you, besides terminals changing state. Both poll this list and show each notice once per device.
// shortcut: in memory, so a restart drops what no device has fetched yet; keep it in a file if that starts to matter.
export function createNotices({ limit = 50, now = Date.now } = {}) {
  let list = [], last = 0;
  return {
    // title: the whole headline; url: the Homebot link a tap opens, such as /?app=weather; session: the chat it is about, if any
    add({ kind, title, text = '', url, session }) {
      const at = now();
      last = Math.max(at, last + 1); // from the clock, so ids keep growing after a restart: devices remember the last one they showed
      list = [...list, { id: last, at, kind, title, text: String(text).slice(0, 300), url, ...(session ? { session } : {}) }].slice(-limit);
    },
    list: () => list,
  };
}
