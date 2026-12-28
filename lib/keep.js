// Your place, kept for this browser tab: where a list was scrolled to, and what was typed to filter it.
const PREFIX = 'homebot-kept:';
const USED = ['wheel', 'touchstart', 'pointerdown', 'keydown']; // you have taken over

export function read(name, storage) {
  try { return JSON.parse((storage || sessionStorage).getItem(PREFIX + name)); } catch { return null; }
}
export function write(name, value, storage) {
  try { (storage || sessionStorage).setItem(PREFIX + name, JSON.stringify(value)); } catch {}
}
export function forgetKept(storage) {
  try { for (const key of Object.keys(storage || sessionStorage)) if (key.startsWith(PREFIX)) (storage || sessionStorage).removeItem(key); } catch {}
}

// Puts el back where `name` was (the top, for a new one), as soon as what is in it is long enough, then remembers where it goes.
// Returns how to stop.
export function keepScroll(el, name, { storage, wait = 5000 } = {}) {
  const [top, left] = read(`scroll:${name}`, storage) || [0, 0];
  let waiting = true; // meanwhile a half-filled list is not where you were, so nothing is saved
  // rows rise into place (.stagger), and the browser would move the scroll along with them: not while it is being put back
  el.style.overflowAnchor = 'none';
  let settled;
  const done = () => {
    waiting = false; observer.disconnect(); clearTimeout(timer); clearTimeout(settled);
    settled = setTimeout(() => { el.style.overflowAnchor = ''; }, 500);
    USED.forEach((type) => el.removeEventListener(type, done));
  };
  // a place past the end (a ticket gone since) stops at the end: the browser sees to that
  const put = () => {
    el.scrollTo({ top, left, behavior: 'instant' });
    if (Math.abs(el.scrollTop - top) < 1 && Math.abs(el.scrollLeft - left) < 1) done();
  };
  const save = () => { if (!waiting) write(`scroll:${name}`, [el.scrollTop, el.scrollLeft], storage); };
  const observer = new MutationObserver(put);
  const timer = setTimeout(done, wait);
  observer.observe(el, { childList: true, subtree: true });
  USED.forEach((type) => el.addEventListener(type, done, { passive: true }));
  el.addEventListener('scroll', save, { passive: true });
  put();
  return () => { done(); el.removeEventListener('scroll', save); };
}

// ref={keptScroll(name)}: one callback a name, so React attaches it once and not on every render. No name, nothing kept.
const refs = new Map();
export function keptScroll(name) {
  if (!name) return null;
  if (!refs.has(name)) refs.set(name, (el) => (el ? keepScroll(el, name) : undefined));
  return refs.get(name);
}
