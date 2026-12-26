// The reader's part of a trace (lib/trace.js): one span for each request Caddy sends, and structured log lines. Only
// Caddy reaches the reader, and it drops any trace id a client sends, so the one here is the agent service's.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { subscribe } = await import('node:diagnostics_channel');
  const { begin, enter, parse, startTracing, structure, tracing } = await import('./lib/trace.js');
  startTracing({ service: 'homebot-reader' });
  structure('homebot-reader');
  subscribe('http.server.request.start', ({ request, response }) => {
    const parent = parse(request.headers.traceparent);
    if (!parent || !tracing()) return;
    const made = begin(`${request.method} page`, { 'http.request.method': request.method }, { parent, kind: 'server' });
    enter(made.ctx);
    response.once('close', () => { made.attrs['http.response.status_code'] = response.statusCode; made.end(); });
  });
}
