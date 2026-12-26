import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createAskServer, notifyKey, taskKey } from '../ask.js';

test('the ask endpoint answers only with the right key and a valid question', async (t) => {
  const calls = [];
  const server = createAskServer({ key: 'k'.repeat(20), run: async (p, m, s) => { calls.push([p, m, s]); return 'answer'; } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const post = (body, key = 'k'.repeat(20), path = '/ask') => fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  assert.equal((await post({ prompt: 'hi' }, 'wrong-key-wrong-key-x')).status, 401);
  assert.equal((await post({ prompt: 'hi' }, '')).status, 401);
  assert.equal((await post({ prompt: '' })).status, 400);
  assert.equal((await post({ prompt: 'hi', model: 'gpt' })).status, 400);
  assert.equal((await post('not json')).status, 400);
  assert.equal((await post({ prompt: 'hi' }, undefined, '/other')).status, 404);
  const ok = await post({ prompt: 'hi', system: 'be brief', model: 'haiku' });
  assert.deepEqual(await ok.json(), { text: 'answer' });
  assert.deepEqual(calls, [['hi', 'haiku', 'be brief']]);
});

test('an app’s own key opens /notify and /ask for that app only, never /ask or the tasks', async (t) => {
  const key = 'k'.repeat(20), calls = [];
  const apps = {
    notify: (id) => ({ sent: true, id }),
    useClaude: (id) => { if (id !== 'todo') throw Object.assign(new Error('Claude is off for this app.'), { status: 403 }); calls.push('counted'); },
  };
  const server = createAskServer({ key, apps, tasks: { order: () => 'order' }, run: async (p) => { calls.push(p); return 'four'; } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const post = (path, use, body = { prompt: '2+2?' }) => fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${use}` }, body: JSON.stringify(body) });
  const mine = notifyKey(key, 'todo');
  assert.deepEqual(await (await post('/ask/todo', mine)).json(), { text: 'four' });
  assert.deepEqual(calls, ['counted', '2+2?']);
  assert.equal((await post('/ask/todo', mine, { prompt: '' })).status, 400);
  assert.equal((await post('/notify/todo', mine, { title: 'x' })).status, 200);
  for (const [path, use] of [['/ask/other', mine], ['/notify/other', mine], ['/ask', mine], ['/task/order', mine], ['/task/start', mine], ['/task/status', mine], ['/ask/todo', key], ['/ask/todo', notifyKey(key, 'other')]]) {
    assert.equal((await post(path, use)).status, 401, path);
  }
  const off = await post('/ask/other', notifyKey(key, 'other'));
  assert.equal(off.status, 403);
  assert.match((await off.json()).error, /off/);
  assert.deepEqual(calls, ['counted', '2+2?'], 'nothing refused is counted or asked');
});

test('a run’s report is taken with the app’s own key only, and whole also when it arrives in pieces', async (t) => {
  const key = 'k'.repeat(20), got = [];
  const server = createAskServer({ key, apps: { record: (id, report) => { if (id !== 'todo') throw Object.assign(new Error('There is no app.'), { status: 404 }); got.push(report); } } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const post = (path, use, parts) => new Promise((done, fail) => {
    const req = http.request({ port: server.address().port, host: '127.0.0.1', method: 'POST', path, headers: { authorization: `Bearer ${use}` } }, (res) => { res.resume(); res.on('end', () => done(res.statusCode)); });
    req.on('error', fail);
    const write = () => { if (!parts.length) return req.end(); req.write(parts.shift()); setTimeout(write, 20); };
    write();
  });
  const body = Buffer.from(JSON.stringify({ name: 'é' })), at = body.indexOf(0xc3) + 1; // cut inside the é
  assert.equal(await post('/record/todo', notifyKey(key, 'todo'), [body.subarray(0, at), body.subarray(at)]), 200);
  assert.deepEqual(got, [{ name: 'é' }]);
  assert.equal(await post('/record/todo', key, [body]), 401);
  assert.equal(await post('/record/todo', notifyKey(key, 'other'), [body]), 401);
  assert.equal(await post('/record/other', notifyKey(key, 'other'), [body]), 404);
});

const up = async (t, options) => {
  const server = createAskServer({ key: 'k'.repeat(20), run: async () => 'x', ...options });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  return server.address().port;
};

test('an odd header or a body that is not an object is refused, and the endpoint keeps answering', async (t) => {
  const key = 'k'.repeat(20), port = await up(t, {});
  const post = (authorization, body) => fetch(`http://127.0.0.1:${port}/ask`, { method: 'POST', headers: { authorization }, body }).then((r) => r.status);
  assert.equal(await post(`Bearer ${'\u00ff'.repeat(20)}`, '{}'), 401);
  for (const body of ['null', '5', '"x"', '[]']) assert.equal(await post(`Bearer ${key}`, body), 400, body);
  assert.equal(await post(`Bearer ${key}`, '{"prompt":"hi"}'), 200);
});

test('the task flow’s key opens the task routes only', async (t) => {
  const key = 'k'.repeat(20), port = await up(t, { tasks: { order: () => 'o', start: () => 's', status: () => 's' }, apps: { notify: () => ({}), useClaude: () => {}, record: () => {} } });
  const post = (path) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${taskKey(key)}` }, body: '{"prompt":"hi","task":"t","step":"s"}' }).then((r) => r.status);
  for (const path of ['/task/order', '/task/start', '/task/status']) assert.equal(await post(path), 200, path);
  for (const path of ['/ask', '/ask/todo', '/notify/todo', '/record/todo']) assert.equal(await post(path), 401, path);
});

test('the shared key asks a model only while an app from before keys of their own is there', async (t) => {
  let old = true;
  const port = await up(t, { legacy: () => old });
  const ask = () => fetch(`http://127.0.0.1:${port}/ask`, { method: 'POST', headers: { authorization: `Bearer ${'k'.repeat(20)}` }, body: JSON.stringify({ prompt: 'hi' }) }).then((r) => r.status);
  assert.equal(await ask(), 200);
  old = false;
  assert.equal(await ask(), 401);
});
