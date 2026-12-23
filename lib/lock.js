// Locking the library: the sign-in is ended (and with it every app opened from it), then what it left in this browser.
const LEFT = /^homebot-(recent|tabs|panel|draft-.*)$/; // file paths, open tabs and unsent text

export function forget(storage) {
  try { for (const key of Object.keys(storage)) if (LEFT.test(key)) storage.removeItem(key); } catch {}
}

const posted = (fetcher, url) => fetcher(url, { method: 'POST', signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);

// false when the sign-in could not be ended, and so nothing was forgotten
export async function lock({ fetcher = fetch, storage } = {}) {
  const ended = await fetcher('/api/auth/logout', { method: 'POST', signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
  if (ended) forget(storage);
  return ended;
}
