import test from 'node:test';
import assert from 'node:assert/strict';
import { createAskServer } from '../ask.js';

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
