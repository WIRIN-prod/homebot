// A stand-in OTLP receiver: what it was sent, as spans.
import http from 'node:http';

export async function receiver() {
  const spans = [], bodies = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8').on('data', (d) => { raw += d; }).on('end', () => {
      if (req.method !== 'POST') return res.end(); // something on a server may look at every new port
      bodies.push(raw);
      for (const r of JSON.parse(raw).resourceSpans || []) for (const s of r.scopeSpans) spans.push(...s.spans.map((x) => ({ ...x, service: r.resource.attributes[0].value.stringValue, attrs: Object.fromEntries(x.attributes.map((a) => [a.key, Object.values(a.value)[0]])) })));
      res.end('{}');
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { spans, bodies, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((ok) => { server.closeAllConnections(); server.close(ok); }) };
}
