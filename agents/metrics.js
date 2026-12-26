// Counts and sizes of the service: read by Prometheus on this machine only, and sent as OTLP/HTTP JSON where a
// collector is set. A label is a fixed word or a route's pattern, never a person, a chat or a path.
import http from 'node:http';

const BOUNDS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];
const METRICS = {
  homebot_requests_total: ['counter', 'Requests answered'],
  homebot_request_duration_seconds: ['histogram', 'How long requests took'],
  homebot_signin_failures_total: ['counter', 'Sign-ins that were refused'],
  homebot_budget_stops_total: ['counter', 'Work refused or stopped by a budget'],
  homebot_agents: ['gauge', 'Agents running, or waiting for a person'],
  homebot_queue_length: ['gauge', 'Messages waiting for their turn'],
  homebot_workspaces: ['gauge', 'Workspaces'],
  homebot_workspace_memory_bytes: ['gauge', 'Memory the running workspaces use'],
  homebot_workspace_disk_bytes: ['gauge', 'Disk the workspaces’ files use, as last measured'],
  homebot_db_connections: ['gauge', 'Database connections'],
  homebot_check_ok: ['gauge', 'Whether each health check passed (1) or not (0)'],
};
const LABELS = ['route', 'method', 'status', 'state', 'check'];

const values = new Map(); // name: Map(labels as JSON: number, or a histogram)
const started = Date.now();
function series(name, labels, make) {
  if (!METRICS[name]) throw new Error(`no metric ${name}`);
  const key = JSON.stringify(LABELS.filter((l) => labels[l] !== undefined).map((l) => [l, String(labels[l])]));
  const of = values.get(name) || values.set(name, new Map()).get(name);
  if (!of.has(key)) of.set(key, make());
  return [of, key];
}
export function count(name, labels = {}, by = 1) { const [of, key] = series(name, labels, () => 0); of.set(key, of.get(key) + by); }
export function gauge(name, labels, value) { const [of, key] = series(name, labels, () => 0); of.set(key, value); }
export function observe(name, labels, seconds) {
  const [of, key] = series(name, labels, () => ({ buckets: Array(BOUNDS.length + 1).fill(0), sum: 0, count: 0 }));
  const h = of.get(key), at = BOUNDS.findIndex((b) => seconds <= b);
  h.buckets[at < 0 ? BOUNDS.length : at] += 1; h.sum += seconds; h.count += 1;
}
// what a metric adds up to, over the series `keep` picks
export const total = (name, keep = () => true) => [...values.get(name) || []].reduce((sum, [key, v]) => sum + (keep(Object.fromEntries(JSON.parse(key))) ? v : 0), 0);
count('homebot_signin_failures_total', {}, 0);
count('homebot_budget_stops_total', {}, 0);

const escape = (v) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
const braces = (pairs) => (pairs.length ? `{${pairs.map(([k, v]) => `${k}="${escape(v)}"`).join(',')}}` : '');
export function render() {
  const out = [];
  for (const [name, of] of values) {
    const [type, help] = METRICS[name];
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const [key, v] of of) {
      const labels = JSON.parse(key);
      if (type !== 'histogram') { out.push(`${name}${braces(labels)} ${v}`); continue; }
      let sum = 0;
      v.buckets.forEach((n, i) => out.push(`${name}_bucket${braces([...labels, ['le', String(BOUNDS[i] ?? '+Inf')]])} ${sum += n}`));
      out.push(`${name}_sum${braces(labels)} ${v.sum}`, `${name}_count${braces(labels)} ${v.count}`);
    }
  }
  return `${out.join('\n')}\n`;
}

export function otlp(service, now = Date.now()) {
  const nanos = (ms) => `${BigInt(ms) * 1_000_000n}`;
  const metrics = [...values].map(([name, of]) => {
    const type = METRICS[name][0];
    const dataPoints = [...of].map(([key, v]) => ({
      attributes: JSON.parse(key).map(([k, s]) => ({ key: k, value: { stringValue: s } })), startTimeUnixNano: nanos(started), timeUnixNano: nanos(now),
      ...(type === 'histogram' ? { count: String(v.count), sum: v.sum, bucketCounts: v.buckets.map(String), explicitBounds: BOUNDS } : { asDouble: v }),
    }));
    const data = type === 'gauge' ? { dataPoints } : { aggregationTemporality: 2, dataPoints, ...(type === 'counter' ? { isMonotonic: true } : {}) };
    return { name, [type === 'counter' ? 'sum' : type]: data };
  });
  return { resourceMetrics: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: service } }] }, scopeMetrics: [{ scope: { name: 'homebot' }, metrics }] }] };
}

// every minute to the collector the traces go to, if one is set; what cannot be delivered is dropped
export function exportMetrics(service, env = process.env, every = 60_000) {
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT, at = env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT || (base && `${base.replace(/\/+$/, '')}/v1/metrics`);
  if (!at) return;
  setInterval(() => fetch(at, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(otlp(service)), signal: AbortSignal.timeout(3000) })
    .then((r) => r.body?.cancel()).catch(() => {}), every).unref();
}

// Prometheus reads them here: its own port, bound to this machine, so nothing Caddy passes on can reach it
export function serveMetrics(port) {
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/metrics') { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
    res.end(render());
  });
  server.on('error', (e) => console.error(`metrics: ${e.message}`)); // a taken port must not stop the service
  server.listen(port, '127.0.0.1');
  return server;
}
