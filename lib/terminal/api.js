// The tmuxlab server, reached through Homebot's proxy at /tmux. Caddy adds the key, so the browser never has it.
export class TmuxError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
const down = () => new TmuxError('Can’t reach the terminal server.', 502);

import { said } from '../said.js';

export async function tmux(path, { method = 'GET', body, onUnauthorized = () => location.reload() } = {}) {
  let response;
  try {
    response = await fetch(`/tmux${path}`, {
      method, cache: 'no-store', signal: AbortSignal.timeout(15000),
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw down(); }
  if (response.status === 401) { onUnauthorized(); throw new TmuxError('Sign in required.', 401); }
  if ([502, 503, 504].includes(response.status)) throw down();
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new TmuxError(said(data, `HTTP ${response.status}`), response.status);
  return data;
}

export const wsUrl = (loc, params) => `${loc.protocol === 'https:' ? 'wss:' : 'ws:'}//${loc.host}/tmux/ws?${new URLSearchParams(params)}`;
export const hostPath = (root, rel) => (rel ? `${root.replace(/\/$/, '')}/${rel}` : root);
export const W = (session, window) => `/api/windows/${encodeURIComponent(session)}/${window}`;
