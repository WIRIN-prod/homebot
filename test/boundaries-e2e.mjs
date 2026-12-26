// The boundaries as they are from outside: through the stage's Caddy, which is what keeps a browser from naming itself.
// Run it with: test/stage.sh up && test/stage.sh boundaries. The rest is in agents/test/boundaries.test.js.
import assert from 'node:assert/strict';
import https from 'node:https';
import { createServer } from '../agents/server.js';
import { may } from '../agents/permissions.js';

const HOME = 'https://localhost:18444';
// node:https, for the stage's own certificate and to send whatever headers an intruder would
const ask = (path, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = https.request(HOME + path, { method, rejectUnauthorized: false, headers }, (res) => {
    let text = '';
    const done = () => { resolve({ status: res.statusCode, text, headers: res.headers }); req.destroy(); };
    if (res.headers['content-type']?.startsWith('text/event-stream')) return done();
    res.on('data', (d) => { text += d; });
    res.on('end', done);
  });
  req.on('error', reject);
  req.end(body && JSON.stringify(body));
});
const post = (path, body, cookie) => ask(path, { method: 'POST', headers: { origin: HOME, ...(cookie ? { cookie } : {}) }, body });
const cookieOf = (r) => r.headers['set-cookie']?.[0].split(';')[0];
const check = async (name, fn) => { await fn(); console.log('ok -', name); };

// every route there is, from the service's own list; nothing here is run
const stub = {};
const { routes } = createServer({ hub: { guardApps() {} }, workspace: stub, key: 'k'.repeat(16), auth: stub, db: stub, teams: stub, apps: { old: {} }, gate: stub, tasks: stub, pipelines: stub, drafts: stub, ticketDrafts: stub, opencode: { status: () => ({}), installed: () => false }, config: stub, opencodeConfig: stub });
const guarded = routes.filter((r) => r.permission !== 'public');
// Caddy sends the file library's routes there from /api/
const at = (r) => (r.path.startsWith('/library/') ? r.path.replace('/library/', '/api/') : `/agents${r.path.replace(/:\w+/g, 'x')}`);
const method = (r) => (r.method === 'POST' ? 'POST' : 'GET');

// what a client might add to pass for Homebot's own parts
const FORGED = { authorization: 'Bearer stage-agents-key-0123', 'x-homebot-key': 'stage-agents-key-0123', 'x-homebot-identity': 'forged.forged' };
const OTHERS = ['/api/files', '/api/read?path=README.md', '/api/raw?path=README.md', '/api/search?q=we', '/api/page?path=a.html', '/api/asset?path=a.png', '/tmux/api/sessions', '/prefect/api/health'];

await check('signed out, no route answers, whatever the client says it is', async () => {
  for (const headers of [{ origin: HOME }, { origin: HOME, ...FORGED }]) {
    for (const r of guarded) {
      const { status } = await ask(at(r), { method: method(r), headers, body: method(r) === 'POST' ? {} : undefined });
      assert.ok([401, 403].includes(status), `${method(r)} ${at(r)}: ${status}`);
    }
    for (const path of OTHERS) assert.ok([401, 403].includes((await ask(path, { headers })).status), path);
  }
});

const PASSWORD = 'stage-passphrase-0123';
const signedIn = await post('/api/auth/login', { email: 'stage@example.test', password: PASSWORD });
const admin = cookieOf(signedIn);
assert.ok(admin, `the stage account signs in: ${signedIn.text}`);
const email = `viewer${Date.now()}@example.test`;
const invited = await post('/agents/api/invitations', { email, role: 'viewer' }, admin);
const token = /[?&#](?:token|invite)=([\w-]+)/.exec(invited.text)?.[1];
assert.ok(token, `an invitation: ${invited.text}`);
const viewer = cookieOf(await post('/api/auth/join', { token, password: PASSWORD, name: 'Viewer' }));
assert.ok(viewer, 'the viewer joins');

await check('a viewer is refused every change and everything of the server’s', async () => {
  for (const r of guarded.filter((x) => x.permission !== 'tool' && !may('viewer', x.permission))) {
    const { status } = await ask(at(r), { method: method(r), headers: { origin: HOME, cookie: viewer }, body: method(r) === 'POST' ? {} : undefined });
    // the stand-in stage has no OpenCode, so its routes are not there at all
    assert.ok(status === 403 || (status === 404 && r.path.startsWith('/api/opencode/')), `${method(r)} ${at(r)}: ${status}`);
  }
  for (const path of ['/api/files', '/tmux/api/sessions', '/prefect/api/health']) assert.equal((await ask(path, { headers: { cookie: viewer } })).status, 403, path);
});

await check('a tool route does not open to a signed-in browser', async () => {
  for (const r of guarded.filter((x) => x.permission === 'tool')) {
    assert.equal((await ask(at(r), { method: 'POST', headers: { origin: HOME, cookie: admin }, body: {} })).status, 403, at(r));
  }
});

await check('another site’s page gets nothing through a signed-in browser', async () => {
  for (const headers of [{ origin: 'https://evil.test' }, { 'sec-fetch-site': 'same-site' }]) {
    for (const path of ['/agents/api/workspace', '/tmux/api/sessions']) assert.equal((await ask(path, { headers: { ...headers, cookie: admin } })).status, 403, path);
  }
});
