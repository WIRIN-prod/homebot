// Which workspace the files and set-up screens show: your own (''), or a team project's (its id). One for the whole
// page, kept in this browser.
const KEY = 'homebot-space';
let chosen = null;
const listeners = new Set();
const stored = () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } };

export const space = () => (chosen ??= stored());
export function chooseSpace(id) {
  if (id === space()) return;
  chosen = id;
  try { localStorage.setItem(KEY, id); } catch {}
  for (const tell of listeners) tell();
}
export const onSpace = (tell) => { listeners.add(tell); return () => listeners.delete(tell); };

// the address with the workspace it is for; one that already names one (also your own: space=) is left alone
export const inSpace = (url, id = space()) => (!id || /[?&]space=/.test(url) ? url : `${url}${url.includes('?') ? '&' : '?'}space=${encodeURIComponent(id)}`);
