// The runner: the only Homebot code in a workspace. It runs commands and git and reads files there, for the agent
// service, which connects through `docker exec` (`runner.js bridge`). Each side proves it holds this workspace's key.
// `runner.js serve` is the workspace's long-running process; a command it started goes on without it.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { archive } from './archive.js';
import { checkBranch, runTests } from './branch-check.js';
import { latestBuild } from './build.js';
import { environ, fail, isFolder, requestEnv } from './check.js';
import { changes, findFiles, saveUpload } from './folder.js';
import { forgetFiles } from './forget.js';
import * as git from './git.js';
import { setUp } from './setup.js';
import { library } from './library.js';
import * as pipelines from './pipeline-git.js';
import * as job from './pipeline-run.js';
import * as terminal from './terminal.js';

const SOCKET = '/tmp/homebot-runner.sock', KEY = '/tmp/homebot-runner.key';
// what the service may put in the environment of what runs here
export const ENV = ['GH_TOKEN', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'];

export const prove = (key, ...parts) => crypto.createHmac('sha256', key).update(parts.join(':')).digest('hex');
export const UPLOADS = 'homebot-uploads', UPLOAD_LIMIT = 20_000_000; // under home
export const BRIDGE = '.homebot/opencode/tools.json'; // where OpenCode's plugin reads how to reach Homebot, under home
export const same = (a, b) => {
  if (typeof a !== 'string') return false;
  const given = Buffer.from(a), held = Buffer.from(b);
  return given.length === held.length && crypto.timingSafeEqual(given, held);
};
export const within = (p, dir) => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

// one JSON message a line; a line or a connection that grows past its limit, or a message that cannot be taken, ends
// that connection and nothing else. Returns what stops
// the reading, for a connection that goes on as something else (the terminal server's)
export function messages(socket, limits = {}, take) { // `limits` may be changed while it runs
  let held = [], size = 0, all = 0;
  const bad = () => socket.destroy(fail(502, 'The workspace sent more than it may, or something unreadable.'));
  const text = new StringDecoder();
  const read = (data) => {
    const { line = 8_000_000, total = 16_000_000 } = limits;
    const part = text.write(data);
    if ((all += part.length) > total) return bad();
    const [first, ...rest] = part.split('\n');
    held.push(first);
    size += first.length;
    for (const next of rest) {
      let message;
      try { message = JSON.parse(held.join('')); } catch { return bad(); }
      if (!message || typeof message !== 'object') return bad();
      held = [next];
      size = next.length;
      // whatever goes wrong with what a peer sent stays with this connection
      try { take(message); } catch (e) { return socket.destroy(e?.status ? e : fail(502, 'The workspace sent something unreadable.')); }
      if (socket.destroyed) return;
    }
    if (size > line) bad();
  };
  socket.on('data', read);
  return () => socket.off('data', read);
}

// ---- the workspace's own terminal server (tmuxlab), started when first asked for; tmux and it outlive Homebot ----

export const terminalKey = (key) => prove(key, 'tmuxlab');
const PORT = 7681;

async function tmuxlab(key) {
  const connect = () => new Promise((resolve, reject) => {
    const s = net.connect(PORT, '127.0.0.1', () => { s.off('error', reject); resolve(s); }).once('error', reject);
  });
  try { return await connect(); } catch {}
  const env = { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), TMUXLAB_TOKEN: terminalKey(key), TMUXLAB_CONTAINER: '1', SHELL: '/bin/bash' };
  for (const name of ENV) delete env[name]; // what one request carried is not every terminal's
  spawn(process.execPath, [fileURLToPath(new URL('../tmuxlab/server.js', import.meta.url))], { detached: true, stdio: 'ignore', env }).unref();
  for (let i = 0; ; i++) {
    await new Promise((ok) => setTimeout(ok, 100));
    try { return await connect(); } catch (e) { if (i > 100) throw fail(502, `The terminal server in the workspace did not start: ${e.message}`); }
  }
}

// ---- `!` commands: a job of files, so neither a lost connection nor a runner that starts again loses it ----

// $1 the command, $2 the job's folder; only the first 100,000 bytes are kept, and the command is never held up
const PIPE = 'bash -lc "$1" 2>&1 </dev/null | { head -c 100000 >"$2/out"; cat >/dev/null; }; echo ${PIPESTATUS[0]} >"$2/exit"';
// $3 its seconds, $4 the pipe above, in a process group of its own, so that its time ending ends everything it started
const JOB = `set -m
bash -c "$4" job "$1" "$2" & p=$!
( sleep "$3"; kill -KILL -- -$p ) & w=$!
wait $p; s=$?
kill -KILL -- -$w
[ -s "$2/exit" ] || echo $s >"$2/exit"`;
const read = (file) => { try { return fs.readFileSync(file); } catch { return Buffer.alloc(0); } };

async function shell(jobs, { job, command, cwd, ms }, out, gone) {
  if (!/^[0-9a-f]{32}$/.test(job)) throw fail(400, 'Bad request.');
  fs.mkdirSync(jobs, { recursive: true, mode: 0o700 });
  for (const old of fs.readdirSync(jobs)) {
    try { if (old !== job && Date.now() - fs.statSync(path.join(jobs, old)).mtimeMs > 3_600_000) fs.rmSync(path.join(jobs, old), { recursive: true, force: true }); } catch {}
  }
  const dir = path.join(jobs, job);
  let made = false;
  try { fs.mkdirSync(dir); made = true; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  if (made) {
    spawn('bash', ['-c', JOB, 'job', command, dir, String(ms / 1000), PIPE], { cwd, detached: true, stdio: 'ignore', env: environ() })
      .on('error', (e) => fs.writeFileSync(path.join(dir, 'exit'), `1\n${e.message}`)).unref();
  }
  const began = fs.statSync(dir).birthtimeMs || Date.now();
  const text = new StringDecoder();
  let sent = 0;
  for (;;) {
    const code = read(path.join(dir, 'exit')).toString(); // before the output, so none of it is missed
    const output = read(path.join(dir, 'out'));
    if (output.length > sent) { out(text.write(output.subarray(sent))); sent = output.length; }
    // no exit long after its time: the whole workspace was stopped under it
    const lost = !code.trim() && Date.now() > began + ms + 5000;
    if (code.trim() || lost) {
      const timedOut = lost || (parseInt(code, 10) === 137 && fs.statSync(path.join(dir, 'exit')).mtimeMs - began >= ms - 20);
      return { output: output.toString().slice(0, 20_000).trimEnd(), exit: timedOut ? null : parseInt(code, 10), timedOut };
    }
    if (gone()) return null;
    await new Promise((ok) => setTimeout(ok, 50));
  }
}

// ---- an agent's process: one for each connection, which also carries what it asks Homebot, and what Homebot asks it ----

const PROGRAMS = new Set(['claude', 'codex', 'opencode', 'codex-sdk']);
const CODEX_SDK = fileURLToPath(new URL('./codex-sdk-runner.js', import.meta.url)); // named apart: `node` itself could run anything
export const CHUNK = 256_000; // bytes of a stream in one line
export const chunks = (data, each) => { for (let at = 0; at < data.length; at += CHUNK) each(data.subarray(at, at + CHUNK).toString('base64')); };
const freePort = () => new Promise((ok, no) => { const s = net.createServer().once('error', no).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

// `send`: to the service; `under`: whether a folder is this workspace's. Returns what takes the service's messages
async function session({ send, end, under, root, programs }) {
  let child = null, port = 0, closed = false, next = 0;
  const asked = new Map(), asking = new Map(); // requests from here still to be answered; from the service, still running

  // what runs here asks Homebot by a port of this workspace's own loopback; the service decides what it answers
  const back = http.createServer((req, res) => {
    const parts = [];
    let size = 0;
    req.on('data', (part) => { if ((size += part.length) > 30_000_000) req.destroy(); else parts.push(part); });
    req.on('end', () => {
      const n = ++next;
      asked.set(n, res);
      res.on('close', () => { if (asked.delete(n)) send({ gone: n }); });
      send({ req: n, method: req.method, url: req.url, headers: req.headers });
      chunks(Buffer.concat(parts), (data) => send({ data: n, chunk: data }));
      send({ sent: n });
    });
  });
  back.requestTimeout = 0;
  await new Promise((ok) => back.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${back.address().port}`;

  const kill = () => {
    if (!child) return;
    const group = child.pid, stop = (signal) => { try { process.kill(-group, signal); } catch {} };
    stop('SIGTERM');
    setTimeout(stop, 2000, 'SIGKILL'); // not unref'd: what it started must not outlive the chat
  };

  async function start({ cmd, args = [], cwd = root, env = {}, write = [] }) {
    if (child || !PROGRAMS.has(cmd) || !Array.isArray(args)) throw fail(400, 'Not something a workspace does.');
    under(cwd);
    if (args.includes('{port}')) port = await freePort();
    const set = (text) => String(text).replaceAll('{back}', url);
    for (const { file, text } of write) { // a tool's own settings, under the home folder only
      const at = path.resolve(root, file);
      if (!within(at, root)) throw fail(400, 'Bad request.');
      fs.mkdirSync(path.dirname(at), { recursive: true, mode: 0o700 });
      fs.writeFileSync(at, set(text), { mode: 0o600 });
    }
    if (closed) return;
    const own = cmd === 'codex-sdk';
    child = spawn(own ? process.execPath : programs[cmd] || cmd, own ? [CODEX_SDK] : args.map((a) => (a === '{port}' ? String(port) : set(a))), { cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, set(v)])) } });
    child.stdin.on('error', () => {});
    child.stdout.on('data', (d) => chunks(d, (data) => send({ out: data })));
    child.stderr.on('data', (d) => chunks(d, (data) => send({ err: data })));
    child.on('error', (e) => { send({ exit: 127, error: e.message }); end(); });
    child.on('close', (code, signal) => { send({ exit: code, signal }); end(); });
    send({ spawned: { port } });
  }

  // the service's own requests of a server started here
  async function ask({ http: n, method, path: at, headers = {}, body = '' }) {
    const abort = new AbortController();
    asking.set(n, abort);
    try {
      for (let tries = 0; ; tries++) {
        try {
          await new Promise((ok, no) => {
            const req = http.request({ host: '127.0.0.1', port, method, path: at, headers, signal: abort.signal }, (res) => {
              send({ head: n, status: res.statusCode, headers: res.headers });
              res.on('data', (d) => chunks(d, (data) => send({ body: n, chunk: data }))).on('end', ok).on('error', no);
            }).on('error', no);
            req.end(body ? Buffer.from(body, 'base64') : undefined);
          });
          return send({ end: n });
        } catch (e) {
          if (e.code !== 'ECONNREFUSED' || tries > 100) throw e; // still starting
          await new Promise((ok) => setTimeout(ok, 100));
        }
      }
    } catch (e) { send({ end: n, error: e.message }); } finally { asking.delete(n); }
  }

  send({ ready: { url } });
  return {
    take(m) {
      if (m.spawn) return void start(m.spawn).catch((e) => { send({ exit: 127, error: e.message }); end(); });
      if (typeof m.in === 'string') return void child?.stdin.write(Buffer.from(m.in, 'base64'));
      if (m.eof) return void child?.stdin.end();
      if (m.kill) return kill();
      if (m.http) return void ask(m);
      if (m.abort) return asking.get(m.abort)?.abort();
      const res = asked.get(m.res ?? m.piece ?? m.done);
      if (!res) return;
      try {
        if (m.res) res.writeHead(m.status, m.headers);
        else if (m.piece) res.write(Buffer.from(m.chunk, 'base64'));
        else { asked.delete(m.done); res.end(); }
      } catch { res.destroy(); }
    },
    close() {
      closed = true;
      kill();
      for (const a of asking.values()) a.abort();
      back.closeAllConnections();
      back.close();
    },
  };
}

// ---- what the agents are set up with: the same functions the service calls for this server's own files ----

const SETUP = {
  config: ['mcpList', 'mcpAdd', 'mcpRemove', 'mcpCheck', 'skills', 'plugins', 'pluginSearch', 'pluginDo'],
  opencodeConfig: ['read', 'save', 'add', 'undo', 'check', 'edit', 'editMany', 'values'],
  opencodeSettings: ['view', 'save', 'mcpAdd', 'mcpRows'],
  memory: ['read', 'write'],
};

async function setup(home, what, method, ...args) {
  if (!Object.hasOwn(SETUP, what) || !SETUP[what].includes(method)) throw fail(400, 'Not something a workspace does.');
  if (what === 'memory') {
    const memory = await import('./memory.js');
    if (method === 'write') await memory.writeMemory(home, ...args);
    return memory.readMemory(home, args[0]);
  }
  if (what === 'config') return (await import('./config.js')).createConfig({ home })[method](...args);
  const config = (await import('./opencode-config.js')).createOpencodeConfig({ home });
  if (what === 'opencodeConfig') return config[method](...args);
  return (await import('./opencode-settings.js')).createSettings({ config, claude: true })[method](...args);
}

// ---- what can be asked. `cwd` is which argument names a folder ----

const OPS = {
  ...Object.fromEntries(['repo', 'diffOf', 'commitAll', 'createPullRequest', 'prDetail', 'mergePullRequest', 'prFeedback', 'pullBranch',
    'openPulls', 'pullRequest', 'pushBranch', 'switchBranch', 'addWorktree', 'worktrees', 'removeWorktree'].map((name) => [name, { fn: git[name], cwd: 0 }])),
  joinWorktree: { fn: git.joinWorktree, cwd: 0, also: 1 },
  closeWorktree: { fn: git.closeWorktree, cwd: 0 }, // the second may be gone already, and it says so
  pipeHead: { fn: pipelines.pipeHead, cwd: 0 },
  pipeBring: { fn: (cwd, sha) => { if (!/^[0-9a-f]{7,64}$/.test(sha)) throw fail(400, 'Bad request.'); return pipelines.pipeBring(cwd, sha); }, cwd: 0 },
  changes: { fn: changes, cwd: 0 },
  findFiles: { fn: findFiles, cwd: 0 },
  latestBuild: { fn: latestBuild, cwd: 0 },
  run: { fn: terminal.run, cwd: 1 },
  screen: { fn: terminal.screen },
  // what of an agent is read from this workspace's own files
  claudeHistory: { fn: async (id) => (await import('./claude.js')).claudeProvider().history(id) },
  claudeFork: { fn: async (id, before, cwd) => (await import('./claude.js')).claudeProvider().fork(id, before, cwd), cwd: 2 },
  claudeSetup: { fn: async (cwd, setup) => (await import('./claude.js')).claudeSetup(os.homedir(), cwd, setup), cwd: 0 },
  signedIn: { fn: () => ({ claude: fs.existsSync(path.join(os.homedir(), '.claude/.credentials.json')), codex: fs.existsSync(path.join(os.homedir(), '.codex/auth.json')) }) },
  openCodeGuard: { fn: async (cwd) => (await import('./opencode-trust.js')).untrusted(cwd)[0] || '', cwd: 0 },
  openCodeTrust: { fn: async (cwd) => (await import('./opencode-trust.js')).trust(cwd), cwd: 0 },
  openCodeKey: { fn: async (session, key) => {
    const tools = await import('./homebot-tools.js'), bridge = path.join(os.homedir(), BRIDGE);
    if (key) tools.writeKey(bridge, session, key); else fs.rmSync(tools.keyFile(bridge, session), { force: true });
  } },
};

// `programs`: the agents' programs, by name (a test gives stand-ins)
export function createRunner({ root = os.homedir(), keyFile = KEY, jobs = path.join(root, '.homebot', 'jobs'), programs = {}, terminals = tmuxlab } = {}) {
  // a folder of this workspace, by where it really is: a link out of it does not count
  const inside = (cwd) => {
    if (!isFolder(cwd)) throw fail(400, 'That folder does not exist.');
    if (!within(fs.realpathSync(cwd), fs.realpathSync(root))) throw fail(404, 'That folder is outside the workspace.');
    return cwd;
  };

  // a pipeline's commands, their logs and its clean copies are kept in this workspace's home
  const kept = path.join(root, '.homebot'), MISSING = Symbol('not one of these');
  async function pipeline(op, [a, b, c]) {
    const dir = () => job.runDir(String(a), path.join(kept, 'pipelines')), copies = path.join(kept, 'pipeline-checkouts');
    if (op === 'pipeStart') {
      const { command, cwd, envDirs = [cwd], env = {} } = c || {};
      // hidden from the log: what was handed over, and the owner's GitHub token
      return job.start(dir(), String(b), { command: String(command), cwd: inside(cwd), envDirs: envDirs.map(inside), env, hide: [...Object.keys(env), 'GH_TOKEN'], detached: true });
    }
    if (op === 'pipeStatus') return job.status(dir(), String(b));
    if (op === 'pipeStop') return job.stop(dir(), String(b));
    if (op === 'pipeTail') return job.tail(dir(), String(b), Math.min(Number(c) || 0, 200_000));
    if (op === 'pipeForget') return fs.rmSync(dir(), { recursive: true, force: true });
    if (op === 'pipeCheckout') return pipelines.pipeCheckout(inside(a), String(b), String(c || ''), copies);
    if (op === 'pipeUnsaved') return pipelines.pipeUnsaved(inside(a), copies);
    return MISSING;
  }

  async function call({ op, args, env }, out, gone, drain) {
    if (!Array.isArray(args)) throw fail(400, 'Bad request.');
    const own = Object.fromEntries(ENV.filter((name) => env && name in env).map((name) => [name, env[name] ? String(env[name]) : null]));
    // this request's own, seen by nothing else that runs here meanwhile
    return requestEnv.run(own, () => perform(op, args, out, gone, drain));
  }

  async function perform(op, args, out, gone, drain) {
    const given = args.map((a) => (a === null ? undefined : a));
    if (op === 'shell') return shell(jobs, { ...given[0], cwd: inside(given[0]?.cwd) }, out, gone);
    if (op === 'setup') return setup(root, ...given);
    if (op === 'forget') { forgetFiles(root, path.join(root, UPLOADS), given[0]); return null; }
    if (op === 'archive') return archive(root, (part) => { out(part.toString('base64')); return drain(); }, gone);
    if (op === 'checkBranch') {
      const [cwd, command, tested, ms] = given, stop = new AbortController();
      const watch = setInterval(() => { if (gone()) stop.abort(); }, 200);
      try { return await checkBranch(inside(cwd), String(command || ''), { signal: stop.signal, tested: String(tested || ''), ms: ms || undefined }); } finally { clearInterval(watch); }
    }
    if (op === 'setUp') {
      const [from, dir, what] = given, stop = new AbortController();
      const watch = setInterval(() => { if (gone()) stop.abort(); }, 200);
      try { return await setUp(inside(from), inside(dir), what, { signal: stop.signal }); } finally { clearInterval(watch); }
    }
    if (op === 'runCheck') {
      const [cwd, command, ms] = given;
      return runTests(String(command || ''), inside(cwd), { ms: Math.min(Number(ms) || 60_000, 60_000) });
    }
    if (op.startsWith('pipe')) { const found = await pipeline(op, given); if (found !== MISSING) return found; }
    if (!Object.hasOwn(OPS, op)) throw fail(400, 'Not something a workspace does.');
    const { fn, cwd, also } = OPS[op];
    for (const at of [cwd, also]) if (at !== undefined) inside(given[at]);
    const result = await fn(...given);
    // a build may be named by a path or a link that leads out
    if (op === 'latestBuild' && result && !within(fs.realpathSync(result.file), fs.realpathSync(root))) return null;
    return result;
  }

  return net.createServer((socket) => {
    const send = (message) => { if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`); };
    const refuse = (e) => { send({ error: e.message, status: e.status }); socket.end(); };
    const nonce = crypto.randomBytes(16).toString('hex');
    let step = 0, open = null, early = [];
    const limits = { line: 1_000_000, total: 1_100_000 };
    socket.on('error', () => {});
    let key = '';
    const stop = messages(socket, limits, (m) => {
      if (step === 0) {
        try { key = fs.readFileSync(keyFile, 'utf8').trim(); } catch {}
        if (!key || !same(m.proof, prove(key, 'service', nonce, m.nonce))) return refuse(fail(403, 'That is not this workspace’s key.'));
        step = 1;
        send({ proof: prove(key, 'runner', m.nonce, nonce) });
      } else if (step === 1 && m.op === 'session') {
        step = 2;
        Object.assign(limits, { line: 45_000_000, total: Infinity }); // it lasts as long as the agent does
        session({ send, end: () => socket.end(), under: inside, root, programs }).then((made) => {
          if (socket.destroyed) return made.close();
          open = made;
          socket.on('close', () => open.close()).on('end', () => open.close());
          for (const waiting of early.splice(0)) open.take(waiting);
        }, refuse);
      } else if (step === 1) {
        step = 2;
        // from the answer on, the connection is the terminal server's, byte for byte
        if (m.op === 'terminals') return void terminals(key).then((up) => {
          stop();
          send({ result: null });
          up.on('error', () => socket.destroy()).on('close', () => socket.end());
          socket.on('close', () => up.destroy()).pipe(up).pipe(socket);
        }, refuse);
        // the answer first; its bytes once the service says it is ready for them
        if (m.op === 'library') return void library(root, m.args?.[0] || {}).then(({ body, ...found }) => {
          open = { close() {}, take(next) {
            if (!next.go) return;
            stop();
            if (!body || Buffer.isBuffer(body)) return socket.end(body);
            fs.createReadStream(body.file, { start: body.start, end: body.end }).on('error', () => socket.destroy()).pipe(socket);
          } };
          send({ result: found });
        }, refuse);
        if (m.op === 'upload') {
          const [name, size] = m.args || [];
          if (!Number.isInteger(size) || size < 0 || size > UPLOAD_LIMIT) return refuse(fail(413, 'Files can be up to 20 MB.'));
          const parts = [];
          let got = 0;
          const save = () => {
            try { send({ result: saveUpload(path.join(root, UPLOADS), String(name), Buffer.concat(parts).subarray(0, size)) }); socket.end(); } catch (e) { refuse(e); }
          };
          stop();
          // one byte more than the file: so there is always something to wait for, and the answer cannot outrun the service
          socket.on('data', (data) => { parts.push(data); if ((got += data.length) === size + 1) save(); else if (got > size + 1) socket.destroy(); });
          return void send({ result: null });
        }
        const began = Date.now(); // for the service's trace (places.js)
        // for a large answer: waits while the service is behind
        const drain = () => (socket.writableNeedDrain && !socket.destroyed ? new Promise((ok) => { const done = () => { socket.off('drain', done).off('close', done); ok(); }; socket.on('drain', done).on('close', done); }) : null);
        call(m, (text) => send({ out: text }), () => socket.destroyed, drain)
          .then((result) => { send({ result: result ?? null, took: [began, Date.now()] }); socket.end(); }, refuse);
      } else if (open) open.take(m);
      else early.push(m);
    });
    send({ nonce });
  });
}

function serve() {
  fs.rmSync(SOCKET, { force: true });
  process.umask(0o077);
  createRunner().listen(SOCKET);
}

// stdin and stdout to the runner, which may still be starting
function bridge(tries = 100) {
  const socket = net.connect(SOCKET);
  const retry = () => (tries ? setTimeout(bridge, 100, tries - 1) : process.exit(1));
  socket.once('error', retry).once('connect', () => {
    socket.off('error', retry).on('error', () => process.exit(1)).on('close', () => process.exit(0));
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) ({ serve, bridge })[process.argv[2]]?.();
