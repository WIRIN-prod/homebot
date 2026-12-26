// The service's side of an agent's process in a workspace (runner.js `session`): the process as the SDK and the
// providers expect one, its local server asked like any other, and what it asks of Homebot handed to `back`.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { newTrace, span, within } from '../lib/trace.js';
import { fail } from './check.js';
import { chunks, messages, prove, same } from './runner.js';

const MOST = 30_000_000; // of one request from a workspace
const HELD = 90_000_000; // of all the requests one connection has in hand
const UNREAD = 64_000_000; // of an answer nobody is reading

// `connect`: a new stream to the runner. `back({ method, url, headers, body })` answers { status, headers, body }, the
// body a Buffer or a stream. A workspace is not trusted: whatever does not fit ends the connection.
export async function openPipe({ connect, key, back = async () => ({ status: 404 }) }) {
  const socket = await connect();
  const send = (m) => { if (!socket.destroyed) socket.write(`${JSON.stringify(m)}\n`); };
  const mine = crypto.randomBytes(16).toString('hex');
  const wanted = new Map(), coming = new Map(); // our requests of its server; its requests of us
  let theirs, step = 0, failed, url = '', proc = null, spawned = null, last = 0, told = null, held = 0;
  const over = () => !proc || proc.exitCode !== null || proc.signalCode !== null;

  const lost = () => failed?.status ? failed : fail(502, 'The connection to the workspace was lost.');
  let ready;
  const made = new Promise((ok, no) => { ready = { ok, no }; });
  const timer = setTimeout(() => socket.destroy(fail(504, 'The workspace did not answer in time.')), 60_000);

  const finish = (code, signal) => {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    proc.exitCode = signal ? null : code;
    proc.signalCode = signal || null;
    proc.stdout.end();
    proc.stderr.end();
    setImmediate(() => proc.emit('exit', proc.exitCode, proc.signalCode));
  };
  socket.on('error', (e) => { failed = e; }).on('close', () => {
    clearTimeout(timer);
    ready.no(lost());
    spawned?.no(lost());
    for (const w of wanted.values()) w.fail(lost());
    wanted.clear();
    for (const c of coming.values()) c.abort.abort();
    coming.clear();
    finish(1, null);
    told?.();
  });

  // `entry` stays, and counts, until its answer has gone: one that was given up on still holds its body
  async function answer(n, entry) {
    try { await handle(n, { ...entry.request, body: Buffer.concat(entry.parts.splice(0)), signal: entry.abort.signal }); } finally { forget(n, entry); }
  }
  const forget = (n, entry) => { if (coming.get(n) === entry) { coming.delete(n); held -= entry.size; } };

  async function handle(n, request) {
    let reply;
    try { reply = await within(newTrace(), () => span('runner request', {}, () => back(request), { kind: 'server' })); } catch (e) {
      if (!e.status) console.error(`workspace request: ${e.message}`);
      reply = { status: e.status || 502, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ error: e.status ? e.message : 'Homebot could not do that.' })) };
    }
    if (request.signal.aborted) return reply.body?.cancel?.().catch(() => {});
    send({ res: n, status: reply.status, headers: reply.headers || {} });
    try {
      const body = reply.body || [];
      for await (const part of Buffer.isBuffer(body) ? [body] : body) chunks(Buffer.from(part), (chunk) => send({ piece: n, chunk }));
    } catch {}
    send({ done: n });
  }

  messages(socket, { line: 1_000_000, total: Infinity }, (m) => {
    if (typeof m.error === 'string' && step < 2) return socket.destroy(Object.assign(new Error(m.error.slice(0, 2000)), { status: m.status >= 400 && m.status < 600 ? m.status : 502 }));
    if (step === 0) {
      theirs = String(m.nonce);
      step = 1;
      return send({ nonce: mine, proof: prove(key, 'service', theirs, mine) });
    }
    if (step === 1) {
      if (!same(m.proof, prove(key, 'runner', mine, theirs))) return socket.destroy(fail(502, 'The workspace does not hold its key.'));
      step = 2;
      return send({ op: 'session', args: [] });
    }
    if (m.ready && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(m.ready.url)) { url = m.ready.url; clearTimeout(timer); return ready.ok(); }
    if (m.spawned) return spawned?.ok();
    if (typeof m.out === 'string') {
      if (!over() && !proc.stdout.write(Buffer.from(m.out, 'base64'))) { socket.pause(); proc.stdout.once('drain', () => socket.resume()); }
      return;
    }
    // diagnostics only: what nobody takes up is dropped rather than held
    if (typeof m.err === 'string') return void (over() || proc.stderr.writableNeedDrain || proc.stderr.write(Buffer.from(m.err, 'base64')));
    if ('exit' in m) {
      spawned?.no(fail(502, `The agent did not start in the workspace: ${String(m.error || '').slice(0, 300)}`));
      return finish(Number.isInteger(m.exit) ? m.exit : 1, typeof m.signal === 'string' ? m.signal : null);
    }
    if (Number.isInteger(m.req)) {
      if (coming.size >= 100 || coming.has(m.req)) return socket.destroy(fail(502, 'The workspace asked for too much at once.'));
      const headers = Object.fromEntries(Object.entries(m.headers || {}).filter(([, v]) => typeof v === 'string'));
      return void coming.set(m.req, { request: { method: String(m.method), url: String(m.url), headers }, parts: [], size: 0, abort: new AbortController() });
    }
    const asked = coming.get(m.data ?? m.sent ?? m.gone);
    if (asked) {
      if (m.gone) { asked.abort.abort(); if (!asked.sent) forget(m.gone, asked); return; }
      if (asked.sent) return;
      if (m.data) {
        const part = Buffer.from(String(m.chunk), 'base64');
        asked.size += part.length;
        held += part.length;
        if (asked.size > MOST || held > HELD) return socket.destroy(fail(502, 'The workspace asked for too much at once.'));
        return void asked.parts.push(part);
      }
      asked.sent = true;
      return void answer(m.sent, asked);
    }
    const w = wanted.get(m.head ?? m.body ?? m.end);
    if (!w) return;
    if (m.head) return w.head(m);
    if (m.body) return w.body(Buffer.from(String(m.chunk), 'base64'));
    wanted.delete(m.end);
    w.end(m.error);
  });
  await made;

  return {
    url,
    get closed() { return socket.destroyed; },
    onClose(fn) { told = fn; if (socket.destroyed) fn(); },
    close() { socket.destroy(); },
    // { cmd, args, cwd, env, write }, as a child process; its end ends the connection
    spawn(what) {
      if (proc) throw new Error('One process for each connection.');
      proc = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null, killed: false,
        stdin: new Writable({
          write(data, _, done) { chunks(data, (part) => send({ in: part })); if (socket.writableNeedDrain) socket.once('drain', done); else done(); },
          final(done) { send({ eof: true }); done(); },
        }),
        kill() { proc.killed = true; send({ kill: true }); setTimeout(() => socket.destroy(), 3000).unref(); return true; },
      });
      for (const stream of [proc, proc.stdout, proc.stderr]) stream.on('error', () => {});
      proc.started = new Promise((ok, no) => { spawned = { ok, no }; });
      proc.started.catch(() => {});
      send({ spawn: what });
      return proc;
    },
    // `fetch` to the server the process listens with, on the port the runner gave it
    fetch(input, init) {
      const request = new Request(input, init);
      return new Promise((resolve, reject) => {
        const n = ++last, at = new URL(request.url);
        let body = null, answered = false;
        const stop = () => { send({ abort: n }); wanted.delete(n); give(request.signal.reason); };
        const give = (error) => { if (!answered) { answered = true; reject(error); } else { try { body?.error(error); } catch {} } };
        wanted.set(n, {
          head(m) {
            const stream = [204, 205, 304].includes(m.status) ? null
              : new ReadableStream({ start(c) { body = c; }, cancel() { send({ abort: n }); wanted.delete(n); } }, new ByteLengthQueuingStrategy({ highWaterMark: UNREAD }));
            // throws for a status or a header that cannot be, which ends the connection
            resolve(new Response(stream, { status: m.status, headers: Object.entries(m.headers || {}).filter(([, v]) => typeof v === 'string') }));
            answered = true;
          },
          body(part) {
            try { body?.enqueue(part); } catch {}
            if (body?.desiredSize <= 0) { send({ abort: n }); wanted.delete(n); give(new TypeError('The workspace’s server: more than was being read.')); }
          },
          end(error) { request.signal.removeEventListener('abort', stop); if (error || !answered) return give(new TypeError(`The workspace's server: ${error}`)); try { body?.close(); } catch {} },
          fail: give,
        });
        request.signal.addEventListener('abort', stop, { once: true });
        request.arrayBuffer().then((data) => {
          if (request.signal.aborted) return;
          if (socket.destroyed) return give(lost());
          send({ http: n, method: request.method, path: at.pathname + at.search, headers: Object.fromEntries(request.headers), body: Buffer.from(data).toString('base64') });
        }, give);
      });
    },
  };
}
