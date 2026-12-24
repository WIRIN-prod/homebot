// A terminal's WebSocket passes through here on its way to tmuxlab, so that it can be closed when the person's
// session ends. Caddy adds tmuxlab's key to the request; it is passed on, and the cookie and Homebot's key are not.
import net from 'node:net';
import { sameOrigin } from '../lib/guard.js';

export function terminalProxy({ at, auth, live, trusted, allowed, record = async () => {} }) {
  const [host, port] = [at.slice(0, at.lastIndexOf(':')), Number(at.slice(at.lastIndexOf(':') + 1))];
  const refuse = (socket, status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);

  return async (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const url = new URL(req.url, 'http://agents');
    if (url.pathname !== '/terminal/ws' || !auth) return refuse(socket, '404 Not Found');
    if (!trusted(req.headers['x-homebot-key'])) return refuse(socket, '401 Unauthorized');
    if (!sameOrigin(req.headers.origin, req.headers['x-forwarded-host'] ?? req.headers.host)) return refuse(socket, '403 Forbidden');
    let who, may;
    try { who = await auth.who(req.headers); may = who && await allowed(who); } catch { return refuse(socket, '503 Service Unavailable'); }
    if (!who) return refuse(socket, '401 Unauthorized');
    const entry = { action: 'terminal.open', user: who.user, org: who.org, session: who.id, address: String(req.headers['x-forwarded-for'] || '').split(',')[0].trim(), target: url.searchParams.get('session') ? `session=${url.searchParams.get('session')}` : '' };
    if (!may) { await record({ ...entry, result: 'refused' }).catch(() => {}); return refuse(socket, '403 Forbidden'); }
    try { await record(entry); } catch { return refuse(socket, '503 Service Unavailable'); }
    const upstream = net.connect(port, host);
    const end = () => { socket.destroy(); upstream.destroy(); };
    const release = live.hold(who, end, { still: () => allowed(who) });
    socket.on('close', () => { release(); upstream.destroy(); });
    upstream.on('close', () => socket.destroy());
    upstream.on('error', (e) => { console.error(`terminal server: ${e.message}`); refuse(socket, '502 Bad Gateway'); });
    upstream.once('connect', () => {
      const headers = [];
      for (let i = 0; i < req.rawHeaders.length; i += 2) if (!['cookie', 'x-homebot-key'].includes(req.rawHeaders[i].toLowerCase())) headers.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      upstream.write(`GET /ws${url.search} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`);
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
  };
}
