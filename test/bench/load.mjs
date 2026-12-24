// The load on the benchmark copy, sent through its Caddy as browsers send it. Prints one "RESULTS {json}" line.
import crypto from 'node:crypto';
import https from 'node:https';

const USERS = Number(process.env.SCALE_USERS), DURATION = Number(process.env.DURATION), TURN = Number(process.env.TURN);
const HOST = 'https://localhost:8443', AGENTS = Math.min(50, USERS / 4), TEAMS = 8;
const agent = new https.Agent({ keepAlive: true, rejectUnauthorized: false });
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const times = {}, errors = {}, counts = { requests: 0, server: 0, client: 0 };
const took = (name, ms) => (times[name] ||= []).push(ms);
const failed = (name, why) => { const k = `${name}: ${why}`; errors[k] = (errors[k] || 0) + 1; };

function call(name, path, { cookie, body, method = body ? 'POST' : 'GET', stream = false } = {}) {
  const started = performance.now();
  return new Promise((resolve) => {
    const req = https.request(HOST + path, { method, agent: stream ? false : agent, rejectUnauthorized: false, headers: { origin: HOST, ...(cookie ? { cookie } : {}) } }, (res) => {
      if (stream && res.statusCode === 200) return resolve({ status: 200, res, req, ms: performance.now() - started });
      let text = '';
      res.setEncoding('utf8').on('data', (d) => { text += d; }).on('end', () => {
        const ms = performance.now() - started;
        counts.requests++;
        if (res.statusCode >= 500) counts.server++; else if (res.statusCode >= 400) counts.client++;
        if (res.statusCode < 400) name && took(name, ms); else failed(name || path, `${res.statusCode} ${text.slice(0, 100)}`);
        let data = {};
        try { data = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, data, headers: res.headers, ms });
      });
    });
    req.on('error', (e) => { counts.requests++; counts.server++; failed(name || path, e.message); resolve({ status: 0, data: {} }); });
    req.setTimeout(stream ? 0 : 60_000, () => req.destroy(new Error('no answer in 60 s')));
    req.end(body && JSON.stringify(body));
  });
}

async function signIn(i, name = 'sign-in') {
  const r = await call(name, '/api/auth/login', { body: { email: `u${i}@bench.test`, password: 'bench-passphrase-0123' } });
  return r.headers?.['set-cookie']?.[0].split(';')[0];
}
const pool = async (n, width, work) => { let next = 0; await Promise.all(Array.from({ length: width }, async () => { while (next < n) await work(next++); })); };

// a live stream: every event's text of the form "tick <ms>" says how long it took to get here
function listen(path, cookie, on = () => {}) {
  let closed = false, req;
  const opened = call(null, path, { cookie, stream: true }).then((r) => {
    if (r.status !== 200) return failed('stream', r.status);
    req = r.req;
    if (closed) return req.destroy();
    took('stream opened', r.ms);
    let text = '';
    r.res.setEncoding('utf8').on('data', (d) => {
      text += d;
      for (let at; (at = text.indexOf('\n\n')) >= 0; text = text.slice(at + 2)) {
        const line = text.slice(0, at);
        if (!line.startsWith('data: ')) continue;
        const e = JSON.parse(line.slice(6)), tick = e.type === 'item' && /^tick (\d+)$/.exec(e.item.text || '');
        if (tick) took('live event', Date.now() - Number(tick[1]));
        on(e);
      }
    }).on('error', () => {});
  });
  return { opened, close: () => { closed = true; req?.destroy(); } };
}

// ---- who is who (seed.mjs): person i is in team i % 8; team t has projects t-p0..2; person i has own<i> ----
const cookies = [];
for (let i = 0; i < 60; i++) if ((await call(null, '/healthz')).status === 200) break; else await sleep(5000);
counts.requests = counts.server = counts.client = 0;
for (const k of Object.keys(errors)) delete errors[k];
console.log('signing everyone in');
await pool(USERS, 4, async (i) => { cookies[i] = await signIn(i); });
if (cookies.filter(Boolean).length < USERS) throw new Error(`only ${cookies.filter(Boolean).length} of ${USERS} could sign in: ${JSON.stringify(errors)}`);

const view = async (i) => (await call(null, '/agents/api/workspace', { cookie: cookies[i] })).data;
const boards = [];
for (let t = 0; t < TEAMS; t++) boards[t] = (await call(null, '/agents/api/tasks', { cookie: cookies[t] })).data.tasks?.filter((x) => x.column === 'backlog' && x.project.startsWith(`t${t}-`)).map((x) => x.id) || [];
const open = [];
await pool(USERS, 8, async (i) => { open[i] = (await view(i)).sessions?.filter((s) => s.project === `own${i}`) || []; });

console.log('opening live streams');
const streams = [];
await pool(USERS, 16, async (i) => { const s = listen(`/agents/api/chats/claude:seed-${i}-0/events`, cookies[i]); streams.push(s); await s.opened; });

// terminals: a few people with one open each, as a browser holds it
const sockets = [];
for (let i = 0; i < Math.min(10, USERS); i++) {
  const made = await call('terminal open', '/tmux/api/sessions', { cookie: cookies[i], body: { cwd: '/data/docs', name: `bench${i}` } });
  const ticket = (await call(null, '/tmux/api/ws-ticket', { cookie: cookies[i], body: {} })).data.ticket;
  if (made.status >= 300 || !ticket) continue;
  const started = performance.now();
  await new Promise((resolve) => {
    const req = https.request(`${HOST}/tmux/ws?s=bench${i}&ticket=${ticket}&cols=80&rows=24`, { rejectUnauthorized: false, headers: { origin: HOST, cookie: cookies[i], connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64') } });
    req.on('upgrade', (res, socket) => { sockets.push(socket); socket.on('error', () => {}); socket.once('data', () => { took('terminal first output', performance.now() - started); socket.resume(); resolve(); }); });
    req.on('response', (res) => { failed('terminal socket', res.statusCode); resolve(); });
    req.on('error', (e) => { failed('terminal socket', e.message); resolve(); });
    req.setTimeout(10_000, () => { failed('terminal socket', 'nothing in 10 s'); resolve(); });
    req.end();
  });
}

// ---- the steady load: each person one request every 5 seconds, and AGENTS stand-in agents replying ----
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const mix = [
  [35, (i, c) => call('read: workspace', '/agents/api/workspace', c)],
  [12, (i, c) => call('read: chat list', '/agents/api/chats', c)],
  [8, (i, c) => call('read: older messages', `/agents/api/chats/claude:seed-${i}-${i % 3}/older?before=m80`, c)],
  [10, (i, c) => call('read: board', '/agents/api/tasks', c)],
  [8, (i, c) => call('read: notices', '/agents/api/notices', c)],
  [8, (i, c) => call('read: files', `/api/files?path=library/area${i % 20}`, c)],
  [4, (i, c) => call('read: file', `/api/read?path=library/area${i % 20}/note-${i % 100}.md`, c)],
  [4, (i, c) => call('read: terminals', '/tmux/api/sessions', c)],
  [2, (i, c) => call('read: page', '/', c)],
  [3, (i, c) => call('search', `/agents/api/chats/search?q=${pick(['zebrafish', 'invoice', 'parser module', 'no such words'])}`.replace(/ /g, '%20'), c)],
  [3, (i, c) => boards[i % TEAMS].length && call('write: ticket', `/agents/api/tasks/${pick(boards[i % TEAMS])}/edit`, { ...c, body: { fields: { priority: pick(['low', 'medium', 'high']) } } })],
  [3, (i, c) => open[i]?.length && call('write: session', `/agents/api/sessions/${pick(open[i]).id}`, { ...c, body: { name: `Renamed ${Date.now() % 1000}` } })],
];
const total = mix.reduce((a, [w]) => a + w, 0);
const one = () => { let at = Math.random() * total; return mix.find(([w]) => (at -= w) < 0)[1]; };

async function newSession(i, project) {
  const r = await call('write: new chat', '/agents/api/sessions', { cookie: cookies[i], body: { provider: 'claude', cwd: `/data/docs/projects/${project}`, project } });
  return r.data.session?.id;
}
const send = (i, id, text) => call('write: send', `/agents/api/sessions/${id}/send`, { cookie: cookies[i], body: { text } });
const sessionOf = async (i, id) => (await view(i)).sessions?.find((s) => s.id === id);

let most = 0, turns = 0;
const end = Date.now() + DURATION * 1000;
const people = Array.from({ length: USERS }, async (_, i) => {
  await sleep(Math.random() * 5000);
  while (Date.now() < end) { const next = sleep(5000); await one()(i, { cookie: cookies[i] }); await next; }
});
const agents = Array.from({ length: AGENTS }, async (_, n) => {
  const i = USERS - 1 - n, id = await newSession(i, `own${i}`);
  await sleep(Math.random() * 10_000);
  let stream = null;
  while (Date.now() < end) {
    let done;
    const over = new Promise((ok) => { done = ok; });
    if (stream) stream.on = done;
    const sent = await send(i, id, `stream ${TURN}`);
    if (!stream) {
      const chat = sent.data.chat || (await sessionOf(i, id))?.chat;
      if (!chat) { failed('agent', `no chat: ${JSON.stringify(sent.data)}`); await sleep(5000); continue; }
      stream = { on: done };
      Object.assign(stream, listen(`/agents/api/chats/${chat}/events`, cookies[i], (e) => { if (e.type === 'state' && e.state === 'idle') stream.on(); }));
      await stream.opened;
    }
    const finished = await Promise.race([over.then(() => true), sleep((TURN + 30) * 1000).then(() => false)]);
    if (finished) turns++; else failed('agent', 'a reply did not end in time');
  }
  stream?.close();
});
let signIns = 0;
const signing = (async () => { while (Date.now() < end) { const next = sleep(5000); await signIn(signIns++ % USERS, 'sign-in'); await next; } })();
const watching = (async () => {
  while (Date.now() < end) {
    const r = await call(null, '/agents/api/status', { cookie: cookies[0] });
    most = Math.max(most, r.data.now?.running || 0);
    if (!r.status && (await call(null, '/healthz')).status !== 200) { console.log('the agent service is gone'); process.exit(1); }
    console.log(`t-${Math.round((end - Date.now()) / 1000)}s requests ${counts.requests} errors ${counts.server}/${counts.client} agents ${r.data.now?.running}`);
    await sleep(Math.min(30_000, Math.max(0, end - Date.now())));
  }
})();
await Promise.all([...people, ...agents, signing, watching]);
const steady = { seconds: DURATION, requests: counts.requests, serverErrors: counts.server, clientErrors: counts.client, mostAgents: most, turns };
for (const s of streams) s.close();

// ---- one team asks for more than the server runs, then another team asks for one ----
console.log('fairness');
await sleep(5000);
const flood = [];
const team0 = Array.from({ length: USERS }, (_, i) => i).filter((i) => i % TEAMS === 0).slice(0, 25);
for (let n = 0; n < 75 && flood.length < 75; n++) { const i = team0[n % team0.length]; const id = await newSession(i, 't0-p0'); if (id) flood.push({ i, id }); }
await pool(flood.length, 25, async (k) => { const f = flood[k]; f.answer = (await send(f.i, f.id, `stream ${TURN}`)).data; });
const queued = flood.filter((f) => f.answer?.waiting);
const firstQueued = queued[0] && await sessionOf(queued[0].i, queued[0].id);
const solo = { i: 1, id: await newSession(1, 't1-p0') };
const soloAsked = Date.now();
const soloAnswer = (await send(solo.i, solo.id, `stream ${TURN}`)).data;
// when the first of the flood's replies ends, a place is free; how long until the one has it
const running = async () => (await call(null, '/agents/api/status', { cookie: cookies[0] })).data.now || {};
let freed = 0, soloStarted = 0, ran = new Set(flood.filter((f) => !f.answer?.waiting).map((f) => f.id));
const before = (await running()).queued;
for (const deadline = Date.now() + (TURN * 4 + 60) * 1000; Date.now() < deadline; await sleep(500)) {
  const now = await running();
  if (!freed && (now.queued < before || Date.now() - soloAsked > (TURN + 5) * 1000)) freed = Date.now();
  if (!soloStarted && (await sessionOf(solo.i, solo.id))?.chat) soloStarted = Date.now();
  for (const i of new Set(flood.filter((f) => !ran.has(f.id)).map((f) => f.i))) {
    for (const s of (await view(i)).sessions || []) if (s.chat && !s.waiting) ran.add(s.id);
  }
  if (soloStarted && flood.every((f) => ran.has(f.id)) && !now.queued && !now.running) break;
}
const fairness = {
  asked: flood.length, startedAtOnce: flood.length - queued.length, queued: queued.length,
  saidToTheWaiting: firstQueued?.waiting?.why || '', allRan: flood.every((f) => ran.has(f.id)),
  otherTeamQueued: !!soloAnswer?.waiting, otherTeamAfterSlotSeconds: soloStarted ? Math.max(0, (soloStarted - (soloAnswer?.waiting ? freed : soloAsked)) / 1000) : null,
};
for (const s of sockets) s.destroy();

const at = (list, p) => Math.round(list[Math.min(list.length - 1, Math.floor(list.length * p))]);
const measures = Object.fromEntries(Object.entries(times).map(([k, v]) => { v.sort((a, b) => a - b); return [k, { n: v.length, p50: at(v, 0.5), p95: at(v, 0.95), p99: at(v, 0.99) }]; }));
const all = (prefix) => { const v = Object.entries(times).filter(([k]) => k.startsWith(prefix)).flatMap(([, x]) => x).sort((a, b) => a - b); return v.length ? { n: v.length, p50: at(v, 0.5), p95: at(v, 0.95), p99: at(v, 0.99) } : null; };
console.log(`RESULTS ${JSON.stringify({ steady, fairness, measures, reads: all('read:'), writes: all('write:'), errors: Object.entries(errors).sort((a, b) => b[1] - a[1]).slice(0, 20) })}`);
process.exit(0);
