// Who may open an app at its own address. Caddy asks here before it passes anything to an app's container.
// An app has no sign-in of Homebot's: it gets a cookie for that one app, made from a one-use token. The cookie names the
// Homebot session it came from, and opens nothing once that session has ended or its person may no longer use the app.
// An app the owner opened to anyone on the network needs neither; the rule against foreign pages still holds.
import crypto from 'node:crypto';

const TOKEN_MS = 60_000;
const PER_SESSION = 20, TOKENS = 1000; // links under way at once; the oldest makes room
const APP_COOKIE = (id) => `__Host-homebot_app_${id}`;

const cookieOf = (headers, name) => (headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(`${name}=`))?.slice(name.length + 1) || '';
const local = (path) => (/^\/(?![/\\])[\x21-\x7e]*$/.test(path || '') ? path : '/'); // a path here, never another host

// Another port or sub-name of this host counts as the same site, so SameSite cookies do not protect: only the
// address's own page, and a plain page visit from elsewhere, get through. The Caddyfile holds Homebot to the same rule.
export function foreign(headers, method) {
  const { origin, 'sec-fetch-site': site, 'sec-fetch-mode': mode, 'sec-fetch-dest': dest } = headers;
  if (origin && origin !== `https://${headers['x-forwarded-host']}`) return true;
  return (site === 'same-site' || site === 'cross-site') && !(['GET', 'HEAD'].includes(method) && mode === 'navigate' && dest === 'document');
}

const page = (status, title, text) => ({ status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'" },
  body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><h1>${title}</h1><p>${text}</p>` });
const to = (location, more = {}) => ({ status: 302, headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...more } });
// shown while a sleeping app starts; it reloads itself until the app answers
const starting = () => {
  const it = page(503, 'Starting…', 'This app was asleep. It will show in a moment.');
  return { ...it, headers: { ...it.headers, 'retry-after': '2' }, body: it.body.replace('<title>', '<meta http-equiv="refresh" content="2"><title>') };
};
const noApp = () => page(404, 'No such app', 'There is no app at this address.');

export function createGate({ box, key, auth, may = async () => true, sites = process.env.HOMEBOT_SITES || 'https://homebot.local:18443', appDomain = process.env.HOMEBOT_APP_DOMAIN || '', now = Date.now, hold = 2000 }) {
  // apps under a domain of their own share no cookie jar with Homebot: then only <app>.<domain> is an app's address
  const apart = appDomain ? new URL(`https://${appDomain}`) : null;
  const under = (a, b) => a === b || a.endsWith(`.${b}`);
  if (apart && sites.split(/[\s,]+/).filter(Boolean).some((s) => under(new URL(s).hostname, apart.hostname) || under(apart.hostname, new URL(s).hostname))) {
    throw new Error('HOMEBOT_APP_DOMAIN must not be a name Homebot itself answers on, nor one above or below it.');
  }
  const secret = crypto.createHmac('sha256', key || '').update('app cookies').digest();
  const sign = (...parts) => crypto.createHmac('sha256', secret).update(parts.join('\n')).digest('base64url');
  const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const seconds = () => Math.floor(now() / 1000);
  const tokens = new Map(); // token -> { app, sid, exp, until }; kept in memory, they live a minute

  // Homebot's port on this host name, for links that go by port
  const homePort = (hostname) => {
    const all = sites.split(/[\s,]+/).filter(Boolean).map((s) => new URL(s));
    return (all.find((u) => u.hostname === hostname) || all[0]).port;
  };
  const origin = (hostname, port) => `https://${hostname}${port && String(port) !== '443' ? `:${port}` : ''}`;

  // the app an address belongs to: a port of the app's own, or <app>.<Homebot name>
  function appAt(host) {
    let at; try { at = new URL(`https://${host}`); } catch { return null; }
    if (apart) {
      const id = at.hostname.endsWith(`.${apart.hostname}`) ? at.hostname.slice(0, -apart.hostname.length - 1) : '';
      const app = id && box.find({ id });
      return app ? { app, by: 'name', home: new URL(sites.split(/[\s,]+/).filter(Boolean)[0]).origin } : null;
    }
    const byPort = box.find({ port: Number(at.port || 443) });
    if (byPort) return { app: byPort, by: 'port', home: origin(at.hostname, homePort(at.hostname)) };
    const dot = at.hostname.indexOf('.');
    const app = dot > 0 ? box.find({ id: at.hostname.slice(0, dot) }) : null;
    return app && { app, by: 'name', home: origin(at.hostname.slice(dot + 1), at.port) };
  }

  async function signedIn(headers, id) {
    const [exp, sid, signature = ''] = cookieOf(headers, APP_COOKIE(id)).split('.');
    // asked at every request: a cookie does not outlive the person's right to the app
    return Number(exp) > seconds() && same(signature, sign(id, exp, sid)) && await auth.alive(sid) && may(sid, id);
  }

  async function enter({ id, anyone }, query) {
    const token = query.get('token') || '', entry = tokens.get(token);
    tokens.delete(token); // one use, right or wrong
    if (!entry || entry.app !== id || entry.until < now() || !await auth.alive(entry.sid) || (anyone !== true && !await may(entry.sid, id))) return page(403, 'This link no longer works', 'Open the app again.');
    const cookie = `${entry.exp}.${entry.sid}.${sign(id, entry.exp, entry.sid)}`;
    return to(local(query.get('to')), { 'set-cookie': `${APP_COOKIE(id)}=${cookie}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${entry.exp - seconds()}` });
  }

  return {
    // Caddy's forward_auth: 200 names the container to pass the request to; anything else is the visitor's answer
    async check(headers) {
      const method = headers['x-forwarded-method'] || 'GET';
      const found = appAt(headers['x-forwarded-host']);
      if (!found) return noApp();
      if (foreign(headers, method)) return page(403, 'Refused', 'That request did not come from this app.');
      const { id } = found.app;
      let url; try { url = new URL(`https://app${headers['x-forwarded-uri'] || '/'}`); } catch { return noApp(); }
      if (url.pathname === '/_homebot/enter') return enter(found.app, url.searchParams);
      const visit = method === 'GET' && [undefined, 'document'].includes(headers['sec-fetch-dest']);
      if (found.app.anyone !== true && !await signedIn(headers, id)) { // "anyone": the owner's switch for this one app
        if (!visit) return page(401, 'Sign in required', 'Open the app again.');
        return to(`${found.home}/open-app?${new URLSearchParams({ app: id, by: found.by, to: url.pathname + url.search })}`);
      }
      let address = await box.address(id);
      if (!address && box.find({ id })?.asleep) {
        // the request is held until the app is up; a page visit that takes longer gets the "starting" page instead
        const woken = box.wake(id).then(() => true, () => false);
        let timer;
        const up = await (visit ? Promise.race([woken, new Promise((done) => { timer = setTimeout(done, hold, 'still'); })]) : woken);
        clearTimeout(timer);
        if (up === 'still') return starting();
        if (up) address = await box.address(id);
      }
      if (!address) return page(503, 'This app is not running', 'Open Apps in Homebot to see why.');
      return { status: 200, headers: { 'x-homebot-upstream': address } };
    },

    // on Homebot's address, signed in: back to the app with a token. Where "back" is comes from the app and
    // Homebot's own name, never from the query, so a token cannot be sent anywhere else.
    async open(query, headers) {
      const app = box.find({ id: query.get('app') || '' }), who = app && await auth.who(headers);
      if (!app) return noApp();
      if (!who) return page(401, 'Sign in required', 'Sign in to Homebot, then open the app again.');
      if (app.anyone !== true && !await may(who.id, app.id)) return noApp(); // not theirs: as if it were not there
      const home = new URL(`https://${headers['x-forwarded-host']}`);
      const back = apart ? origin(`${app.id}.${apart.hostname}`, apart.port)
        : query.get('by') === 'port' ? origin(home.hostname, app.port) : origin(`${app.id}.${home.hostname}`, home.port);
      // kept in the order made, so the old ones are at the front
      for (const [t, e] of tokens) { if (e.until >= now() && tokens.size < TOKENS) break; tokens.delete(t); }
      const theirs = [...tokens].filter(([, e]) => e.sid === who.id);
      for (const [t] of theirs.slice(0, Math.max(0, theirs.length - PER_SESSION + 1))) tokens.delete(t);
      const token = crypto.randomBytes(32).toString('base64url');
      tokens.set(token, { app: app.id, sid: who.id, exp: who.expires, until: now() + TOKEN_MS });
      return to(`${back}/_homebot/enter?${new URLSearchParams({ token, to: local(query.get('to')) })}`);
    },
  };
}
