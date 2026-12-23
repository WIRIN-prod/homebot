// Locking the library: apps opened from this sign-in are ended, then the sign-in, then what it left in this browser.
const LEFT = /^homebot-(recent|tabs|panel|draft-.*)$/; // file paths, open tabs and unsent text

export function forget(storage) {
  try { for (const key of Object.keys(storage)) if (LEFT.test(key)) storage.removeItem(key); } catch {}
}

const posted = (fetcher, url) => fetcher(url, { method: 'POST', signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);

// '' when locked, else why not. anyway: lock even though open apps could not be ended
export async function lock({ anyway = false, fetcher = fetch, storage } = {}) {
  if (!await posted(fetcher, '/agents/api/signout') && !anyway) return 'apps';
  if (!await posted(fetcher, '/api/auth/logout')) return 'library';
  forget(storage);
  return '';
}
