import test from 'node:test';
import assert from 'node:assert/strict';
import { createSignins } from '../opencode-signin.js';

const LOOPBACK = 'https://auth.example/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A4444%2Fcallback&state=s';
const CODE = 'PASTEDCODE123456', PASTED = `http://127.0.0.1:4444/callback?code=${CODE}&state=s`;
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';

// a stand-in for OpenCode's integration API, answering as 2.6.6 does
function setup() {
  const calls = [], attempts = new Map();
  let n = 0;
  const methods = [
    { type: 'oauth', id: 'browser', label: 'Browser' },
    { type: 'oauth', id: 'device', label: 'Device code', form: [
      { key: 'kind', type: 'string', title: 'Deployment', required: true, options: [{ value: 'public', label: 'Public' }, { value: 'own', label: 'Own' }] },
      { key: 'url', type: 'string', title: 'Server URL', required: true, when: [{ key: 'kind', op: 'eq', value: 'own' }] },
      { key: 'secret', type: 'string', hidden: true, default: 'x' }] },
    { type: 'command', id: 'cli', label: 'Company login', command: ['corp', 'login', '--web'] },
    { type: 'external', id: 'gcloud', label: 'gcloud' },
    { type: 'key' }, { type: 'env', names: ['X'] },
  ];
  const attempt = (input, more) => {
    const attemptID = `con_${++n}`;
    attempts.set(attemptID, { status: 'pending' });
    calls.push(['connect', input.methodID, input.answer, input.label]);
    return { data: { attemptID, time: { created: 1, expires: 2 }, ...more } };
  };
  const look = ({ attemptID }) => {
    if (!attempts.has(attemptID)) throw new Error(`OAuth attempt not found: ${attemptID}`);
    return { data: attempts.get(attemptID) };
  };
  const drop = (kind) => async (at) => { look(at); attempts.delete(at.attemptID); calls.push([`${kind}.cancel`, at.attemptID]); };
  const client = {
    integration: {
      list: async () => ({ data: [{ id: 'acme', name: 'Acme', methods }] }),
      oauth: {
        connect: async (i) => (i.methodID === 'device' ? attempt(i, { url: 'https://auth.example/device', instructions: 'Enter code: AB12-CD34', mode: 'auto' })
          : attempt(i, { url: LOOPBACK, instructions: 'Complete authorization in your browser.', mode: 'auto', paste: true, notice: 'They read it.' })),
        status: async (at) => look(at),
        complete: async ({ attemptID, code }) => {
          calls.push(['complete', code]);
          if (!code.startsWith('http')) throw new Error(`Paste the full URL, not ${code}`);
          attempts.set(attemptID, { status: 'failed', message: `Exchange failed for ${CODE}, got ${TOKEN}` });
        },
        cancel: drop('oauth'),
      },
      command: { connect: async (i) => attempt(i, {}), status: async (at) => ({ data: { ...look(at).data, message: 'Open https://corp.example/x' } }), cancel: drop('command') },
      connect: { external: async (i) => { calls.push(['external', i.methodID]); } },
    },
    credential: {
      activate: async (i) => calls.push(['activate', i.credentialID]),
      remove: async (i) => calls.push(['remove', i.credentialID]),
      list: async () => [{ id: 'cred_1', integrationID: 'acme', label: 'Work', active: false, value: { type: 'oauth', access: TOKEN, refresh: 'r' } }],
    },
  };
  const signins = createSignins({ open: async () => client, location: () => ({ directory: '/h' }), shown: async () => {} });
  return { signins, calls, attempts };
}
const at = (a) => ({ provider: 'acme', attemptID: a.attemptID, type: a.type });

test('device code comes first, with its link and code, and finishes by itself', async () => {
  const s = setup();
  const offered = s.signins.methods({ methods: [{ type: 'oauth', id: 'browser', label: 'Browser' }, { type: 'key' }, { type: 'env' }, { type: 'oauth', id: 'x-headless', label: 'No browser' }] });
  assert.deepEqual(offered.map((m) => m.id), ['x-headless', 'browser']);

  const a = await s.signins.start({ provider: 'acme', method: 'device', answers: { kind: 'public' }, label: 'Work' });
  assert.deepEqual([a.url, a.instructions, a.mode, a.paste, a.serverOnly], ['https://auth.example/device', 'Enter code: AB12-CD34', 'auto', false, false]);
  assert.equal((await s.signins.status(at(a))).status, 'pending');
  s.attempts.set(a.attemptID, { status: 'complete' });
  assert.equal((await s.signins.status(at(a))).status, 'complete');
});

test('a needed form is checked, and only what it asks for is passed on', async () => {
  const s = setup();
  const start = (answers) => s.signins.start({ provider: 'acme', method: 'device', answers });
  await assert.rejects(start({}), /Deployment/);
  await assert.rejects(start({ kind: 'own' }), /Server URL/);
  await start({ kind: 'public', url: 'ignored: hidden by its condition', secret: 'no', other: 'no' });
  await start({ kind: 'own', url: ' https://own.example ' });
  assert.deepEqual(s.calls.map((c) => c[2]), [{ kind: 'public' }, { kind: 'own', url: 'https://own.example' }]);
});

test('a pasted address finishes a browser sign-in, and never comes back in an error or a message', async () => {
  const s = setup();
  const a = await s.signins.start({ provider: 'acme', method: 'browser' });
  assert.deepEqual([a.paste, a.serverOnly, a.notice], [true, false, 'They read it.']);
  await assert.rejects(s.signins.complete({ ...at(a), code: CODE }), (e) => e.status === 400 && /full URL/.test(e.message) && !e.message.includes(CODE));
  await s.signins.complete({ ...at(a), code: ` ${PASTED} ` });
  assert.equal(s.calls.at(-1)[1], PASTED);
  const after = await s.signins.status(at(a));
  assert.equal(after.status, 'failed', 'refused by the provider');
  assert.match(after.message, /Exchange failed/);
  assert.doesNotMatch(after.message, new RegExp(`${CODE}|eyJ`));
});

test('expired and cancelled sign-ins say so', async () => {
  const s = setup();
  const a = await s.signins.start({ provider: 'acme', method: 'browser' });
  s.attempts.set(a.attemptID, { status: 'expired' });
  assert.deepEqual(await s.signins.status(at(a)), { status: 'expired', message: 'The sign-in took too long. Start it again.' });
  const b = await s.signins.start({ provider: 'acme', method: 'browser' });
  await s.signins.cancel(at(b));
  assert.deepEqual(s.calls.at(-1), ['oauth.cancel', b.attemptID]);
  assert.equal((await s.signins.status(at(b))).status, 'failed', 'gone: cancelled elsewhere, or the service restarted');
  await s.signins.cancel(at(b)); // twice is fine
});

test('a command is run only after it was shown and agreed to', async () => {
  const s = setup();
  const form = { provider: 'acme', method: 'cli' };
  await assert.rejects(s.signins.start(form), /command/i);
  await assert.rejects(s.signins.start({ ...form, command: ['corp', 'login'] }), /command/i);
  assert.equal(s.calls.length, 0);
  const a = await s.signins.start({ ...form, command: ['corp', 'login', '--web'] });
  assert.equal(a.type, 'command');
  assert.equal((await s.signins.status(at(a))).message, 'Open https://corp.example/x');
  await s.signins.cancel(at(a));
  assert.equal(s.calls.at(-1)[0], 'command.cancel');
});

test('a sign-in from the server itself, unknown methods, and switching or removing accounts', async () => {
  const s = setup();
  assert.deepEqual(await s.signins.start({ provider: 'acme', method: 'gcloud' }), { done: true });
  await assert.rejects(s.signins.start({ provider: 'acme', method: 'nope' }), /sign-in/i);
  await assert.rejects(s.signins.start({ provider: 'nope', method: 'device' }), /sign-in/i);
  await s.signins.activate('cred_1');
  await s.signins.removeAccount('cred_1');
  assert.deepEqual(s.calls.slice(-2), [['activate', 'cred_1'], ['remove', 'cred_1']]);
  await assert.rejects(s.signins.removeAccount('cred_9'), /account/i);
});
