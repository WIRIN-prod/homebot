// What the page should tell you besides chats and terminals changing state. The page polls this list and shows each notice once per device.
// shortcut: in memory, so a restart drops what no device has fetched yet; keep it in a file if that starts to matter.
export function createNotices({ limit = 20, now = Date.now } = {}) {
  let list = [], last = 0;
  return {
    // title: the whole headline; url: the Homebot link a tap opens, such as /?app=weather
    add({ kind, title, text = '', url }) {
      const at = now();
      last = Math.max(at, last + 1); // from the clock, so ids keep growing after a restart: devices remember the last one they showed
      list = [...list, { id: last, at, kind, title, text: String(text).slice(0, 300), url }].slice(-limit);
    },
    list: () => list,
  };
}
