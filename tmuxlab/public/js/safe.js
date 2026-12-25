// Input checks shared by the pages and the CLI. No DOM here.

// Fields the pages show as numbers or states: replies are typed once, here.
// A plain object under one of these names is left alone: sessions are looked up by name, and a session may be called "add".
const NUMERIC = new Set(['index', 'ahead', 'behind', 'changed', 'add', 'del', 'port', 'cores', 'attached', 'w', 'length']);
const STATES = ['blocked', 'working', 'done', 'idle'];
export const parseReply = (text) => JSON.parse(text, (k, v) => {
  if (v === null || (typeof v === 'object' && !Array.isArray(v))) return v;
  if (NUMERIC.has(k)) return Number(v);
  if (k === 'state') return STATES.includes(v) ? v : 'idle';
  return v;
});
export const httpUrl = (u) => /^https?:\/\//i.test(u) ? String(u) : '';

// ---------- where a token may go ----------
// Plain http is protected only on this device and inside Tailscale (100.64/10, fd7a:115c:a1e0::/48, *.ts.net).
const TAILSCALE = /^(100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[fd7a:115c:a1e0:[0-9a-f:]*\]|.+\.ts\.net)$/;
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;
export function protectedAddr(a) {
  const u = new URL(a);
  return u.protocol === 'https:' || LOOPBACK.test(u.hostname) || TAILSCALE.test(u.hostname);
}
// the address the user added, or one that is encrypted. Never a learned loopback one: on a phone that is the phone.
export function keyMayGoTo(a, base) {
  if (a === base) return true;
  try { return protectedAddr(a) && !LOOPBACK.test(new URL(a).hostname); } catch { return false; }
}

// SHA-256 and HMAC by hand: crypto.subtle does not exist on plain-http pages
const primes = []; for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
const frac = (x) => ((x % 1) * 2 ** 32) | 0;
const K = primes.map((p) => frac(Math.cbrt(p)));
const H0 = primes.slice(0, 8).map((p) => frac(Math.sqrt(p)));
const rot = (x, n) => (x >>> n) | (x << (32 - n));
function sha256(bytes) {
  const data = new Uint8Array((bytes.length + 72) >> 6 << 6);
  data.set(bytes); data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(data.length - 4, bytes.length * 8);
  const h = [...H0], w = new Int32Array(64);
  for (let o = 0; o < data.length; o += 64) {
    for (let i = 0; i < 64; i++) {
      w[i] = i < 16 ? view.getInt32(o + i * 4) : (rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10)) + w[i - 7]
        + (rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3)) + w[i - 16];
    }
    let [a, b, c, d, e, f, g, x] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (x + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      x = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, x].forEach((v, i) => { h[i] = (h[i] + v) | 0; });
  }
  const out = new DataView(new ArrayBuffer(32));
  h.forEach((v, i) => out.setInt32(i * 4, v));
  return new Uint8Array(out.buffer);
}
const utf8 = (s) => new TextEncoder().encode(s);
const b64url = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const sha256b64 = (s) => b64url(sha256(utf8(s)));
export function hmac(key, msg) {
  let k = utf8(key);
  if (k.length > 64) k = sha256(k);
  const pad = (x, tail) => { const b = new Uint8Array(64 + tail.length).fill(x); for (let i = 0; i < k.length; i++) b[i] ^= k[i]; b.set(tail, 64); return b; };
  return b64url(sha256(pad(0x5c, sha256(pad(0x36, utf8(msg))))));
}

// Does the server at `base` know this token? Asked before the token is sent. The server keeps only the token's
// hash, so both sides key on that. `port`, when given, must be the one the server says it listens on.
export async function proves(base, token, { port, timeout = 4000 } = {}) {
  const key = sha256b64(token), nonce = b64url(crypto.getRandomValues(new Uint8Array(18)));
  const r = await fetch(`${base}/api/proof?id=${hmac(key, 'tmuxlab-id')}&nonce=${nonce}`, { signal: AbortSignal.timeout(timeout) });
  const j = r.ok ? await r.json() : {};
  return j.mac === hmac(key, `tmuxlab-proof:${j.port}:${j.addr}:${nonce}`) && (!port || j.port === port) && reachedAt(base, j.addr);
}
// Over https the certificate names the server. Over plain http the address the server was reached on must be the one
// that was dialled, or something in between is passing the question on.
export function reachedAt(base, addr) {
  const u = new URL(base);
  if (u.protocol === 'https:') return true;
  const h = u.hostname.replace(/^\[|\]$/g, ''), got = String(addr).includes(':') ? `[${addr}]` : String(addr);
  if (h === 'localhost') return LOOPBACK.test(got);
  if (h.endsWith('.ts.net')) return TAILSCALE.test(got);
  return h === addr;
}

// ---------- what gets typed into a terminal ----------
// pasted text is text: tab and newline are the only control characters kept
export const cleanPaste = (t) => String(t).replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
export const shellPath = (p) => /^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, "'\\''")}'`;

// a #token= link: which saved machine it is for, and whether to ask before using it
export function linkTarget(machines, base, token) {
  const i = machines.findIndex((m) => m.base === base);
  return { i, ask: i >= 0 && machines[i].token !== token };
}

// What a phone keyboard did to the text box, from what it held to what it holds: DELs for what was removed, then the new
// text without control characters. `paste` marks text of several lines or with tabs, which goes in as a paste.
export function keyboardEdit(prev, next) {
  let k = 0; while (k < next.length && k < prev.length && next[k] === prev[k]) k++;
  const added = next.slice(k), text = cleanPaste(added);
  const paste = text.length > 1 && /[\n\t]/.test(text);
  return { dels: '\x7f'.repeat(prev.length - k), text: paste ? text : text.replace(/\n/g, '\r'), paste };
}
