// Every way to a terminal passes through here: /terminal/api/… and /terminal/ws, or /terminal/p/<project>/… for a team
// project's workspace. Caddy adds tmuxlab's key; who is asking, and whether they may, is decided here, and which
// terminal server they reach follows from that alone. A WebSocket is closed when the person's session ends.
import http from 'node:http';
import net from 'node:net';
import { sameOrigin, terminalAccess } from '../lib/guard.js';

// tmuxlab's own ways in know nothing of accounts
const OFF = /^\/api\/(devices|share|token|proof)(\/|$)/;
const fail = (status, message) => Object.assign(new Error(message), { status });
const AWAKE = 60_000;

// `spaceFor(who, project)`: the workspace whose terminals these are, or null for this server's
export function terminalProxy({ at, auth, live, trusted, allowed, spaceFor = async () => null, record = async () => {} }) {
  const [host, port] = [at.slice(0, at.lastIndexOf(':')), Number(at.slice(at.lastIndexOf(':') + 1))];
  const here = () => net.connect(port, host);

  // who, and to where; throws what to answer instead. `entry` is what to write in the audit log, when anything
  async function open(req, upgrade) {
    const url = new URL(req.url, 'http://agents');
    const found = url.pathname.match(/^\/terminal(?:\/p\/([\w.-]{1,64}))?(\/.*)$/);
    const [, project, path] = found || [];
    if (!auth || !found || (upgrade ? path !== '/ws' : !path.startsWith('/api/'))) throw fail(404, 'Not found.');
    if (!trusted(req.headers['x-homebot-key'])) throw fail(401, 'Unauthorized.');
    const who = await auth.who(req.headers);
    const from = { signedIn: !!who, uri: path, method: req.method, origin: req.headers.origin, host: req.headers['x-forwarded-host'] ?? req.headers.host };
    const { status, error } = terminalAccess(from);
    if (error) throw fail(status, error);
    // a WebSocket always says where it is from
    if (upgrade && !sameOrigin(from.origin, from.host)) throw fail(403, 'That request did not come from Homebot.');
    const entry = { user: who.user, org: who.org, session: who.id, address: String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() };
    const target = upgrade ? (url.searchParams.get('s') ? `session=${url.searchParams.get('s')}` : '') : `${req.method} /tmux${url.pathname.slice('/terminal'.length)}`;
    const action = upgrade ? 'terminal.open' : 'terminal.request', refusal = upgrade ? action : 'refused'; // as the routes record one
    if (!await allowed(who)) {
      await record({ ...entry, action: refusal, target, result: 'refused' }).catch(() => {});
      throw fail(403, 'You may not use terminals.');
    }
    const space = await spaceFor(who, project);
    if (OFF.test(path)) throw fail(403, 'You are signed in through Homebot, so device keys and share links are off here.');
    if (space && /^\/api\/ports\//.test(path)) throw fail(403, 'A port in a workspace cannot be opened from outside it.');
    // everything that changes something (not scrolling, looking, or the ticket a page takes to open a terminal)
    if (upgrade || (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !/\/(scroll|select|unread|ws-ticket)$/.test(path))) await record({ ...entry, action, target });
    return { who, space, path, query: url.search };
  }

  // the headers to send on: never the cookie or Homebot's key, and to a workspace its own terminal key
  const headers = (req, space) => {
    const out = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i].toLowerCase();
      if (['cookie', 'x-homebot-key'].includes(name) || (space && name === 'authorization')) continue;
      out.push([req.rawHeaders[i], req.rawHeaders[i + 1]]);
    }
    if (space) out.push(['Authorization', `Bearer ${space.terminalKey}`]);
    return out;
  };

  async function request(req, res) {
    const answer = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    try {
      const { space, path, query } = await open(req, false);
      // the app's own question: are these terminals a workspace's, which sleeps?
      if (path === '/api/workspace') return answer(200, { workspace: !!space });
      let stream = null;
      if (space) {
        // the list is asked for every few seconds: that neither wakes a workspace nor keeps one awake
        const wake = !(req.method === 'GET' && path === '/api/sessions');
        try { stream = await space.terminals({ wake }); } catch (e) {
          if (!wake && e.status === 409) return answer(200, []);
          throw e;
        }
      }
      const up = http.request({ createConnection: () => stream || here(), method: req.method, path: `${path}${query}`,
        headers: Object.fromEntries([...headers(req, space), ['Connection', 'close']]) }, (from) => {
        // our key is wrong, not the person signed out: passing a 401 on would reload their page for ever
        if (from.statusCode === 401) { from.resume(); return answer(403, { error: 'The terminal server refused Homebot’s key. Check TMUXLAB_KEY.' }); }
        res.writeHead(from.statusCode, { 'content-type': from.headers['content-type'] || 'application/json', 'cache-control': 'no-store' });
        from.pipe(res);
      });
      up.on('error', (e) => {
        console.error(`terminal server: ${e.message}`);
        if (res.headersSent) res.destroy(); else answer(502, { error: 'Can’t reach the terminal server.' });
      });
      res.on('close', () => up.destroy());
      req.pipe(up);
    } catch (e) {
      if (!e.status) console.error(`terminal server: ${e.message}`);
      answer(e.status || 503, { error: e.status ? e.message : 'The terminal cannot be reached just now.' });
    }
  }

  async function upgrade(req, socket, head) {
    const refuse = (status) => socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.on('error', () => socket.destroy());
    let who, space, query, upstream;
    try {
      ({ who, space, query } = await open(req, true));
      upstream = space ? await space.terminals() : here();
    } catch (e) {
      if (!e.status) console.error(`terminal server: ${e.message}`);
      return refuse(e.status || 503);
    }
    if (socket.destroyed) return upstream.destroy(); // gone while the workspace woke
    const end = () => { socket.destroy(); upstream.destroy(); };
    const release = live.hold(who, end, { still: () => allowed(who) });
    // an open terminal is in use
    const awake = space && setInterval(() => space.awake().catch((e) => console.error(`terminal server: ${e.message}`)), AWAKE);
    socket.on('close', () => { clearInterval(awake); release(); upstream.destroy(); });
    upstream.on('close', () => socket.destroy());
    upstream.on('error', (e) => { console.error(`terminal server: ${e.message}`); refuse(502); });
    const send = () => {
      upstream.write(`GET /ws${query} HTTP/1.1\r\n${headers(req, space).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    };
    if (space) send(); else upstream.once('connect', send);
  }

  return { request, upgrade };
}
