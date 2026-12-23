// Who may reach the terminal. Browsers send Origin on writes and WebSocket handshakes, so another site (or another
// port on this host, which SameSite cookies treat as the same site) is refused.
export function sameOrigin(origin, host) {
  try { return Boolean(host) && new URL(origin).host === host; } catch { return false; }
}

// A request body of up to `max` bytes as text, or null when it is longer: no more than that is held.
export async function readCapped(request, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

export function terminalAccess({ signedIn, password, uri, method, origin, host }) {
  if (!signedIn) return { status: 401, error: 'Sign in required.' };
  if ((password || '').length < 16) return { status: 403, error: 'Set a passphrase of at least 16 characters to use chats and the terminal.' };
  const needsOrigin = uri.startsWith('/ws') || !['GET', 'HEAD'].includes(method);
  if (origin ? !sameOrigin(origin, host) : needsOrigin) return { status: 403, error: 'That request did not come from Homebot.' };
  return { status: 200 };
}
