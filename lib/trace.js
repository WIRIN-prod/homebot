// Tracing for Homebot's server side: W3C traceparent, spans sent as OTLP/HTTP JSON, and one id for a request. The
// trace id is that id: the error a person sees, the log lines and the audit row carry it, written as a uuid.
// Off (no OTEL_EXPORTER_OTLP_ENDPOINT) it only keeps the id. Nothing waits for the receiver.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import util from 'node:util';

// What may be on a span, and nothing else: ids and fixed words. Never a name, a message, a path or an address.
const ALLOWED = new Set(['http.request.method', 'http.route', 'http.response.status_code', 'db.system.name', 'db.operation.name', 'error.type',
  'homebot.request_id', 'homebot.org_id', 'homebot.user_id', 'homebot.chat_id', 'homebot.project_id', 'homebot.run_id', 'homebot.step_id',
  'homebot.workspace_id', 'homebot.agent', 'homebot.tool', 'homebot.operation']);
const PLAIN = /^[\w.:/{}*?-]{1,100}$/;
const MOST = 2000, BATCH = 200;

const store = new AsyncLocalStorage();
let url = '', service = '', queue = [], timer = null, sending = null;

export const tracing = () => !!url;
export function startTracing(options = {}) {
  const env = process.env;
  const at = options.endpoint ?? (env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT || '');
  service = options.service || env.OTEL_SERVICE_NAME || 'homebot';
  url = at && !/\/v1\/traces\/?$/.test(at) ? `${at.replace(/\/+$/, '')}/v1/traces` : at;
  queue = [];
  clearInterval(timer);
  timer = url ? setInterval(flush, 1000) : null;
  timer?.unref();
}
export function stopTracing() { url = ''; queue = []; clearInterval(timer); }

const hex = (bytes) => randomBytes(bytes).toString('hex');
export const newTrace = () => ({ trace: hex(16), span: '' });
export const current = () => store.getStore();
export const enter = (ctx) => store.enterWith(ctx);
export const within = (ctx, fn) => (ctx ? store.run(ctx, fn) : store.exit(fn));
export const uuidOf = (trace) => trace.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
export const requestId = () => { const c = current(); return c && uuidOf(c.trace); };

export function parse(header) {
  const [, trace, span] = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(header || '') || [];
  return trace && /[^0]/.test(trace) && /[^0]/.test(span) ? { trace, span } : null;
}
// what to send on to whoever does the next part
export const traceparent = (ctx = current()) => (url && ctx?.span ? `00-${ctx.trace}-${ctx.span}-01` : '');

const clean = (attrs) => Object.entries(attrs).flatMap(([key, v]) => {
  if (!ALLOWED.has(key)) return [];
  if (Number.isInteger(v)) return [{ key, value: { intValue: String(v) } }];
  return typeof v === 'string' && PLAIN.test(v) ? [{ key, value: { stringValue: v } }] : [];
});
export const now = () => performance.timeOrigin + performance.now();
const nanos = (ms) => `${BigInt(Math.round(ms * 1000)) * 1000n}`;
const KINDS = { internal: 1, server: 2, client: 3 };

// A span that ends when `end` is called. `ctx` is what its parts run within; `adopt` moves it (and them) under
// another trace, for a caller who is only known part of the way through.
export function begin(name, attrs = {}, { parent = current(), kind = 'internal', service: as, start = now() } = {}) {
  const ctx = { trace: parent?.trace || hex(16), span: hex(8) };
  let above = parent?.span || '', done = false;
  return {
    ctx, name, attrs: { ...attrs },
    adopt(other) { if (other) { ctx.trace = other.trace; above = other.span; } },
    end({ error, at = now() } = {}) {
      if (done || !url) return;
      done = true;
      const given = { ...this.attrs, ...(error ? { 'error.type': String(error.status || error.code || 'error') } : {}) };
      if (queue.length >= MOST) return;
      queue.push({ service: as || service, span: { traceId: ctx.trace, spanId: ctx.span, ...(above ? { parentSpanId: above } : {}), name: this.name, kind: KINDS[kind],
        startTimeUnixNano: nanos(start), endTimeUnixNano: nanos(at), attributes: clean(given), ...(error ? { status: { code: 2 } } : {}) } });
      if (queue.length >= BATCH) flush();
    },
  };
}

// runs `work` as one span; off, it only runs it
export function span(name, attrs, work, options) {
  if (!url) return work();
  const made = begin(name, attrs, options);
  const failed = (e) => { made.end({ error: e }); throw e; };
  try {
    const result = store.run(made.ctx, () => work(made));
    if (typeof result?.then !== 'function') { made.end(); return result; }
    return result.then((value) => { made.end(); return value; }, failed);
  } catch (e) { return failed(e); }
}

export function flush() {
  if (sending || !url || !queue.length) return sending || Promise.resolve();
  const batch = queue.splice(0, BATCH), by = Map.groupBy(batch, (x) => x.service);
  const body = JSON.stringify({ resourceSpans: [...by].map(([name, spans]) => ({
    resource: { attributes: [{ key: 'service.name', value: { stringValue: name } }] }, scopeSpans: [{ scope: { name: 'homebot' }, spans: spans.map((x) => x.span) }] })) });
  // what cannot be delivered is dropped: a trace is never worth memory or a wait
  sending = Promise.resolve().then(() => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(3000) }))
    .then((r) => r.body?.cancel()).catch(() => {}).finally(() => { sending = null; });
  return sending;
}

// every console line of a service as one JSON line that says which request it was part of
export function structure(name, { hide = (s) => s, console: to = console, write } = {}) {
  for (const level of ['log', 'info', 'warn', 'error']) {
    const out = write || ((line) => (level === 'warn' || level === 'error' ? process.stderr : process.stdout).write(line));
    to[level] = (...args) => out(`${JSON.stringify({ time: new Date().toISOString(), level: level === 'log' ? 'info' : level, service: name, request: requestId(), message: hide(util.format(...args)) })}\n`);
  }
}
