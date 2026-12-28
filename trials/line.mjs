// One gRPC line into a gVisor box, over the input and output of one `docker exec`. node trials/line.mjs (npm ci in trials/ first)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http2 from 'node:http2';
import net from 'node:net';
import path from 'node:path';
import { Code, createClient } from '@connectrpc/connect';
import { connectNodeAdapter, createGrpcTransport, Http2SessionManager } from '@connectrpc/connect-node';

const HERE = import.meta.dirname, SOCKET = '/tmp/worker.sock', MOST = 4 * 1024 * 1024;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const p95 = (all) => all.sort((a, b) => a - b)[Math.floor(all.length * 0.95)];

if (process.argv[2] === 'relay') {
  const s = net.connect(SOCKET);
  s.on('error', (e) => { console.error(e.message); process.exit(1); }).on('close', () => process.exit(0));
  process.stdin.pipe(s).pipe(process.stdout);
} else if (process.argv[2] === 'serve') await serve();
else await trial();

// in the box; made from the older contract
async function serve() {
  const { Worker } = await import('./gen/old/worker_pb.js');
  const routes = (router) => router.service(Worker, {
    async* chat(messages) {
      let n = 0n;
      for await (const m of messages) {
        if (m.what.value === 'flood') for (let i = 0; i < 4000; i++) yield { chat: m.chat, n: ++n, event: 'x'.repeat(50_000) }; // 200 MB
        else yield { chat: m.chat, n: ++n, event: m.what.value };
      }
    },
    run: ({ command }) => ({ out: command, memory: BigInt(process.memoryUsage().rss) }),
    async* read({ bytes }) { const data = new Uint8Array(65_536); for (let left = Number(bytes); left > 0; left -= data.length) yield { data }; },
  });
  fs.rmSync(SOCKET, { force: true });
  http2.createServer(connectNodeAdapter({ routes, readMaxBytes: MOST, writeMaxBytes: MOST })).listen(SOCKET);
}

async function trial() {
  const { box, check, cleanUp } = await import('./box.mjs');
  const buf = (...args) => execFileSync(`${HERE}/node_modules/.bin/buf`, args, { cwd: HERE, stdio: 'pipe', encoding: 'utf8', env: { ...process.env, PATH: `${HERE}/node_modules/.bin:${process.env.PATH}` } });
  // two contracts: the one of today, and one from before `limit`
  const contract = fs.readFileSync(`${HERE}/proto/worker.proto`, 'utf8'), gen = `${HERE}/gen`;
  fs.rmSync(gen, { recursive: true, force: true });
  for (const [v, text] of [['new', contract], ['old', contract.replace(/^.*uint32 limit.*\n/m, '')]]) {
    fs.mkdirSync(`${gen}/${v}-proto`, { recursive: true });
    fs.writeFileSync(`${gen}/${v}-proto/worker.proto`, text);
    fs.copyFileSync(`${HERE}/proto/buf.yaml`, `${gen}/${v}-proto/buf.yaml`);
    buf('generate', `gen/${v}-proto`, '--template', JSON.stringify({ version: 'v2', plugins: [{ local: 'protoc-gen-es', out: `gen/${v}`, opt: ['target=js'] }] }));
  }
  const accepts = (now, before) => { try { buf('breaking', `gen/${now}-proto`, '--against', `gen/${before}-proto`); return ''; } catch (e) { return `${e.stdout}${e.stderr}`.trim() || 'refused'; } };
  const added = accepts('new', 'old'), removed = accepts('old', 'new');
  check('contract: a removed field is refused, an added one accepted', !added && /limit/.test(removed), added || removed);

  const { Worker } = await import('./gen/new/worker_pb.js');
  const b = await box({ name: 'line', mounts: [{ from: HERE, to: '/opt/trial', readOnly: true }], cmd: ['node', '/opt/trial/line.mjs', 'serve'] });
  let exec = null, opened = 0;
  const sockets = fs.mkdtempSync('/tmp/hbtrial-line-');
  const createConnection = () => {
    const mine = exec = b.open(['node', '/opt/trial/line.mjs', 'relay']);
    opened++;
    mine.stderr.resume();
    mine.stdin.on('error', () => {});
    // http2 straight on the two pipes loses small replies ("Premature close", Node 24.21); on a socket of ours joined to them it does not
    const at = path.join(sockets, `${opened}.sock`);
    const server = net.createServer((s) => { server.close(); s.on('error', () => {}).pipe(mine.stdin); mine.stdout.pipe(s); mine.on('exit', () => s.destroy()); }).listen(at);
    return net.connect(at).on('error', () => {});
  };
  const sessionManager = new Http2SessionManager('http://worker', {}, { createConnection });
  const worker = createClient(Worker, createGrpcTransport({ baseUrl: 'http://worker', sessionManager, readMaxBytes: MOST, writeMaxBytes: 64 * 1024 * 1024 }));
  const run = async () => { const s = performance.now(); const r = await worker.run({ command: 'echo', limit: 7 }); return { ms: performance.now() - s, ...r }; };
  const tried = async (name, fn) => { try { const [ok, detail] = await fn(); check(name, ok, detail); } catch (e) { check(name, false, `${e.message} | ${e.cause?.stack || e.stack.split("\n").slice(1, 4).join(" ")}`); } };
  // a chat's messages to the worker, given as they come
  function talk() {
    const waiting = []; let wake = () => {}, over = false;
    return {
      say: (m) => { waiting.push(m); wake(); }, end: () => { over = true; wake(); },
      async* [Symbol.asyncIterator]() { for (;;) { while (waiting.length) yield waiting.shift(); if (over) return; await new Promise((ok) => { wake = ok; }); } },
    };
  }
  const send = (text) => ({ id: 'x', chat: 'a', what: { case: 'send', value: text } });

  try {
    for (let i = 0; ; i++) try { await run(); break; } catch (e) { if (i > 40) throw e; await sleep(500); }

    await tried('both ways: 1000 messages each way on one Chat, in order', async () => {
      const t = talk(), got = [], s = performance.now();
      for (let i = 0; i < 1000; i++) t.say(send(String(i)));
      for await (const m of worker.chat(t)) { got.push(m); if (got.length === 1000) t.end(); }
      return [got.length === 1000 && got.every((m, i) => m.event === String(i) && m.n === BigInt(i + 1)), `${Math.round(performance.now() - s)} ms`];
    });

    await tried('beside: Run p95 under 20 ms while Read sends 50 MB', async () => {
      const all = []; let size = 0, reading = true; const s = performance.now();
      const read = (async () => { for await (const p of worker.read({ bytes: 50n * 1024n * 1024n })) size += p.data.length; reading = false; })();
      while (reading) all.push((await run()).ms);
      await read;
      const took = performance.now() - s;
      return [size === 50 * 1024 * 1024 && all.length > 20 && p95(all) < 20, `${all.length} calls, p50 ${all[all.length >> 1].toFixed(1)} ms, p95 ${p95(all).toFixed(1)} ms; 50 MB in ${Math.round(took)} ms`];
    });

    await tried('slow reader: a Chat nobody reads for 5 s holds up nothing, and the box grows by less than 64 MB', async () => {
      const before = (await run()).memory, stop = new AbortController(), t = talk(), all = [];
      const it = worker.chat(t, { signal: stop.signal })[Symbol.asyncIterator]();
      t.say(send('flood'));
      await it.next(); // it has begun, and is then left alone
      let most = 0n;
      for (const end = Date.now() + 5000; Date.now() < end; await sleep(50)) { const r = await run(); all.push(r.ms); if (r.memory > most) most = r.memory; }
      const mine = Math.round(process.memoryUsage().rss / 1e6);
      let n = 1; for (; n < 4000; n++) if ((await it.next()).value.n !== BigInt(n + 1)) break; // and then all of it is there
      stop.abort();
      const grew = Number(most - before) / 1024 / 1024;
      return [p95(all) < 20 && grew < 64 && n === 4000, `p95 ${p95(all).toFixed(1)} ms, the box grew by ${grew.toFixed(0)} MB, this end holds ${mine} MB, ${n} read afterwards`];
    });

    await tried('old and new: a server without RunRequest.limit answers a client that sends it', async () => { const r = await run(); return [r.out === 'echo', r.out]; });

    await tried('size: a message over 4 MB is refused, and the line lives', async () => {
      const t = talk(), it = worker.chat(t)[Symbol.asyncIterator](), lines = opened;
      t.say(send('one')); await it.next();
      const why = await worker.run({ command: 'x'.repeat(5 * 1024 * 1024) }).then(() => null, (e) => e);
      t.say(send('two'));
      const next = await it.next(); t.end();
      return [why?.code === Code.ResourceExhausted && next.value.event === 'two' && (await run()).out === 'echo' && opened === lines, why?.message];
    });

    await tried('cut: the exec is killed; the client says so within 2 s and a new line works', async () => {
      const t = talk(), it = worker.chat(t)[Symbol.asyncIterator]();
      t.say(send('one')); await it.next();
      const waiting = it.next().then(() => 'no error', (e) => Code[e.code] || e.message), s = performance.now();
      exec.kill('SIGKILL');
      const said = await Promise.race([waiting, sleep(5000).then(() => 'silence')]), took = performance.now() - s;
      const again = await run();
      return [!['no error', 'silence'].includes(said) && took < 2000 && again.out === 'echo', `"${said}" after ${took.toFixed(0)} ms; first call on a new line ${again.ms.toFixed(0)} ms`];
    });
  } catch (e) { check('the trial itself', false, `${e.stack}\n${await b.logs()}`); }
  sessionManager.abort();
  exec?.kill('SIGKILL');
  await cleanUp();
  fs.rmSync(sockets, { recursive: true, force: true });
}
