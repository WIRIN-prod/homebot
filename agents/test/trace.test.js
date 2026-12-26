// The tracing core (lib/trace.js): what goes out, what never does, and that nothing waits on the receiver.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { receiver } from './receiver.js';
import { createAskServer, runKey } from '../ask.js';
import util from 'node:util';
import { begin, flush, parse, requestId, span, startTracing, stopTracing, structure, traceparent, within, newTrace } from '../../lib/trace.js';

test('off: work runs, there is still a request id, and nothing is sent', async () => {
  stopTracing();
  await within(newTrace(), () => span('x', {}, async () => {
    assert.match(requestId(), /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.equal(traceparent(), '');
  }));
});

test('spans nest in one trace; only listed attributes with id-like values go out', async () => {
  const got = await receiver();
  startTracing({ service: 'svc', endpoint: got.url });
  let header;
  await within(newTrace(), () => span('outer', { 'homebot.chat_id': 'claude:abc-1', message: 'MARK', 'homebot.tool': 'me@example.com', 'homebot.run_id': '/home/a/b c' }, async () => {
    header = traceparent();
    await assert.rejects(span('inner', { 'homebot.workspace_id': 'u-1' }, async () => { throw Object.assign(new Error('MARK in the message'), { status: 409 }); }));
  }));
  await flush();
  const [inner, outer] = ['inner', 'outer'].map((n) => got.spans.find((s) => s.name === n));
  assert.equal(inner.traceId, outer.traceId);
  assert.equal(inner.parentSpanId, outer.spanId);
  assert.equal(parse(header).span, outer.spanId);
  assert.equal(outer.service, 'svc');
  assert.deepEqual(outer.attrs, { 'homebot.chat_id': 'claude:abc-1' });
  assert.equal(inner.attrs['error.type'], '409');
  assert.equal(inner.status.code, 2);
  assert.doesNotMatch(got.bodies.join(), /MARK|example\.com|\/home\//);
  await got.close();
});

test('a receiver that is down or silent holds nothing up', async () => {
  const silent = http.createServer(() => {});
  await new Promise((ok) => silent.listen(0, '127.0.0.1', ok));
  for (const endpoint of ['http://127.0.0.1:1', `http://127.0.0.1:${silent.address().port}`, 'not an address']) {
    startTracing({ service: 'svc', endpoint });
    const began = Date.now();
    for (let i = 0; i < 3000; i++) begin('x').end();
    assert.ok(Date.now() - began < 500);
  }
  silent.closeAllConnections();
  silent.close();
  stopTracing();
});

test('a traceparent that is not one is refused', () => {
  for (const bad of [undefined, '', 'x', `00-${'0'.repeat(32)}-${'1'.repeat(16)}-01`, `00-${'a'.repeat(32)}-${'0'.repeat(16)}-01`]) assert.equal(parse(bad), null);
  assert.deepEqual(parse(`00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`), { trace: 'a'.repeat(32), span: 'b'.repeat(16) });
});

test('log lines are structured, carry the request id, and are cleaned', () => {
  const lines = [], console_ = {};
  for (const m of ['log', 'info', 'warn', 'error']) console_[m] = () => {};
  structure('svc', { console: console_, hide: (s) => s.replaceAll('SECRET', '•••'), write: (l) => lines.push(JSON.parse(l)) });
  const ctx = newTrace();
  within(ctx, () => console_.error(util.format('%s', 'a SECRET'), { n: 1 }));
  assert.equal(lines[0].level, 'error');
  assert.equal(lines[0].service, 'svc');
  assert.equal(lines[0].request.replaceAll('-', ''), ctx.trace);
  assert.equal(lines[0].message, 'a ••• { n: 1 }');
});

test('a board run’s calls join the trace it was started in, only past the run’s own key', async (t) => {
  const got = await receiver();
  startTracing({ service: 'svc', endpoint: got.url });
  const key = 'k'.repeat(20), tasks = { runId: () => 'r1', order: async () => ({ steps: [] }) };
  const server = createAskServer({ key, tasks, run: async () => '' });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(async () => { server.close(); stopTracing(); await got.close(); });
  const call = (auth, trace) => fetch(`http://127.0.0.1:${server.address().port}/task/order`, { method: 'POST', body: JSON.stringify({ task: 't_1' }),
    headers: { authorization: `Bearer ${auth}`, traceparent: `00-${trace}-${'b'.repeat(16)}-01` } });
  assert.equal((await call(runKey(key, 't_1', 'r1'), 'a'.repeat(32))).status, 200);
  assert.equal((await call('wrong', 'c'.repeat(32))).status, 401);
  await flush();
  assert.deepEqual(got.spans.map((s) => [s.name, s.traceId]), [['task.order', 'a'.repeat(32)]]);
});
