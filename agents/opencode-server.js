// OpenCode: fetched when first wanted, and one `opencode serve` for every OpenCode chat, on this machine only.
import { execFile, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { OpenCode } from '@opencode/client';
import { fail } from './check.js';

export const VERSION = '2.6.6'; // moving it means new hashes below, and the same version of @opencode/client
// `npm view @opencode/cli-<name>@<version> dist.integrity`
const HASHES = {
  'linux-x64': 'sha512-Hf7kfkEGVWB4DVRNYoVuGv6kGZXOeRmyeQQEoRJC1Y8ucGrxjlrdIg5TH8ovSnjq1v/y3PBG3lQolvMNbyVjwA==',
  'linux-x64-baseline': 'sha512-tzhBmvOjF2LAA1L8/3Pv3ReIJ1fqVKnEUvNHMhPP93bx+rrq7DVr/uq2hfcZQsElpvKo7V0BHet4kHCVczTlUQ==',
  'linux-x64-musl': 'sha512-65LmE4FefXfQicx7/tAWLFZ6n+zx9Ib/9hEEo6wcOwQCKHlUPQ/jMqdy5IjXWs0HtHZeapn/4vzfa5BdU1STWA==',
  'linux-x64-baseline-musl': 'sha512-DFSoRqegM3+O1e5q9zBQWHH3ERm0xuTjXAve4J4pNS96VXVQ3IlRUzPs+J5n9Lniu/GfWRG3cZFNENFPhc3ZPQ==',
  'linux-arm64': 'sha512-fRVjNMeXr2wWKay90Zb31FAZQmTawM3Izwd3jOMA/FB2cF1zqfHd9ScaC6udfoay2drUxFhXqHGzj4y7P7OcrQ==',
  'linux-arm64-musl': 'sha512-gSNrf6eq5YWE7jVZZDBdVINYX6JJqttOZthcg2TBUHuT2JN/lXKuXYO7+G8Yqj8Xtjw35+cE1dqseHx8iOlOSA==',
  'darwin-x64': 'sha512-KHHNiGzj5qJ0s1mV7SzM5HnaKL1zw2lGe3Sgox0wxXCn224EZ+abfstD3k7cE5UjNTuc1elDFIFxC+ae1V/u6g==',
  'darwin-x64-baseline': 'sha512-LjGRSlpx/SO2Vj2yF9wzrO5Kjco8JGiICxxRGHiD+fAuYFODHnk9OZaicMEt4YtXYZVj6U4o/uleH11DwMmrdg==',
  'darwin-arm64': 'sha512-GLOV/hcst/74FYx4Zmc+RsZpmhs5pMxRhW43pl53cP+PyVZRMBfBjT6w1KVq7g1wzuxNiA2nzIAXyVdWg05PMw==',
};

// which of the builds runs here
export function target(platform = process.platform, arch = process.arch) {
  let baseline = false, musl = false;
  if (arch === 'x64') {
    try { baseline = platform === 'linux' ? !/\bavx2\b/.test(fs.readFileSync('/proc/cpuinfo', 'utf8')) : execFileSync('sysctl', ['-n', 'hw.optional.avx2_0']).toString().trim() !== '1'; }
    catch { baseline = true; } // the baseline build runs everywhere
  }
  if (platform === 'linux') musl = !process.report.getReport().header.glibcVersionRuntime;
  return `${platform}-${arch}${baseline ? '-baseline' : ''}${musl ? '-musl' : ''}`;
}

// what the server, and so every command its agent runs, gets to see of this service's environment
const PASS = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|LC_\w+|TERM|TZ|TMPDIR|XDG_\w+|SSH_AUTH_SOCK|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR)|(https?|no|all)_proxy)$/i;
const PLUGIN = fileURLToPath(new URL('./opencode-plugin', import.meta.url));
// bridge: the file that tells Homebot's plugin how to reach the service; the plugin is added here, not to your config files
export const childEnv = (env, password, bridge = '') => ({
  ...(bridge ? { OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugins: [{ package: PLUGIN, options: { file: bridge } }] }) } : {}),
  ...Object.fromEntries(Object.entries(env).filter(([k]) => PASS.test(k))),
  OPENCODE_PASSWORD: password, OPENCODE_DISABLE_FREE_MODELS: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
});

const sleep = (ms, signal) => new Promise((ok) => {
  const t = setTimeout(ok, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true });
});

export function createOpencode({ env = process.env, home = env.HOME || os.homedir(), dir = path.join(home, '.local/share/homebot/opencode'), hashes = HASHES,
  registry = 'https://registry.npmjs.org', pause = 1000, stable = 60_000, readyWait = 30_000, idle = 60_000, bridge = '' } = {}) {
  const installed = path.join(dir, VERSION), binary = path.join(installed, 'bin/opencode');
  const has = () => fs.existsSync(binary);
  let installing = null, progress = 0, installError = '', serverError = '';
  let child = null, client = null, starting = null, crashes = 0, again = null, closed = false;
  const listeners = new Set();
  const tell = (e) => { for (const fn of listeners) try { fn(e); } catch (err) { console.error(err); } };
  let connected = false; // once true, every later `server.connected` follows a gap

  function status() {
    if (installing) return { state: 'installing', progress, message: `Downloading OpenCode ${VERSION}: ${progress}%` };
    if (!has()) return installError ? { state: 'failed', message: installError } : { state: 'missing', message: 'OpenCode is not installed yet.' };
    if (client) return { state: 'running', message: `OpenCode ${VERSION} is running.` };
    if (serverError) return { state: 'failed', message: serverError };
    return { state: 'stopped', message: starting ? 'OpenCode is starting.' : `OpenCode ${VERSION} is installed. It starts when a chat needs it.` };
  }

  async function download() {
    const name = target(), expected = hashes[name];
    if (!expected) throw new Error(`OpenCode has no build for this machine (${name}).`);
    fs.mkdirSync(dir, { recursive: true });
    for (const n of fs.readdirSync(dir)) if (n.startsWith('.staging-')) fs.rmSync(path.join(dir, n), { recursive: true, force: true }); // left by a stopped service
    const staging = fs.mkdtempSync(path.join(dir, '.staging-'));
    const stalled = new AbortController();
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => stalled.abort(new Error('the download stopped moving')), idle); };
    try {
      alive();
      const res = await fetch(`${registry}/@opencode/cli-${name}/-/cli-${name}-${VERSION}.tgz`, { signal: stalled.signal });
      if (!res.ok) throw new Error(`the package registry answered ${res.status}`);
      const total = Number(res.headers.get('content-length')) || 0;
      const hash = crypto.createHash('sha512'), archive = path.join(staging, 'opencode.tgz'), out = await fs.promises.open(archive, 'w');
      let size = 0;
      try {
        for await (const chunk of res.body) {
          alive();
          hash.update(chunk);
          await out.writeFile(chunk);
          size += chunk.length;
          if (total) progress = Math.min(99, Math.floor((size / total) * 100));
        }
      } finally { await out.close(); }
      clearTimeout(timer);
      if (`sha512-${hash.digest('base64')}` !== expected) throw new Error('the download does not match the expected hash, so it was not used');
      await promisify(execFile)('tar', ['-xzf', archive, '-C', staging]);
      fs.rmSync(installed, { recursive: true, force: true }); // only ever a half-removed folder: a whole one is never downloaded again
      fs.renameSync(path.join(staging, 'package'), installed);
    } finally {
      clearTimeout(timer);
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  function install() {
    if (installing) return installing;
    if (has()) return Promise.resolve();
    progress = 0; installError = '';
    installing = download()
      .catch((e) => { installError = `OpenCode could not be installed: ${e.cause?.message || e.message}.`; throw fail(502, installError); })
      .finally(() => { installing = null; });
    return installing;
  }

  // OpenCode writes what a provider rejected, keys included, into its log as errors (it is started logging only fatal ones);
  // the log an OpenCode in a terminal writes is kept from others too
  function lockFolders() {
    const data = path.join(env.XDG_DATA_HOME || path.join(home, '.local/share'), 'opencode');
    for (const folder of [data, path.join(data, 'log')]) { fs.mkdirSync(folder, { recursive: true, mode: 0o700 }); fs.chmodSync(folder, 0o700); }
  }

  // one stream for everyone; OpenCode does not replay what was missed, so subscribers are told of each gap
  async function listen(c, signal, first) {
    while (!signal.aborted) {
      try {
        for await (const e of c.event.subscribe({ signal })) {
          if (e.type === 'server.connected') { if (connected) tell({ type: 'homebot.reconnected' }); connected = true; first(); }
          tell(e);
        }
      } catch (e) { if (!signal.aborted && !closed) console.error(`OpenCode events: ${e.message}`); }
      await sleep(Math.min(pause, 1000), signal);
    }
  }

  async function launch() {
    const { signal } = again; // aborted by restart() and close()
    if (crashes) await sleep(Math.min(60_000, pause * 2 ** (crashes - 1)), signal);
    lockFolders();
    const password = crypto.randomBytes(32).toString('base64url');
    const events = new AbortController();
    if (signal.aborted) throw fail(503, 'OpenCode was stopped.'); // from here to `child = proc` nothing waits
    // the child takes the umask at spawn: what OpenCode writes is readable by this user only
    const mask = process.umask(0o077);
    let proc;
    // it picks its own port and says which down a pipe only this service reads, so nothing else can be waiting there.
    // The rest of its output is dropped, never copied into Homebot's log: it can repeat a key
    try { proc = spawn(binary, ['serve', '--hostname', '127.0.0.1', '--port', '0', '--log-level', 'fatal'], { cwd: home, env: childEnv(env, password, bridge), stdio: ['ignore', 'pipe', 'ignore'] }); }
    finally { process.umask(mask); }
    child = proc;
    let base = '', said = '';
    proc.stdout?.setEncoding('utf8').on('data', (data) => { // read to the end, or the child would block
      if (base) return;
      said = (said + data).slice(-4096);
      base = said.match(/^server listening on (http:\/\/127\.0\.0\.1:\d+)\s*$/m)?.[1] || '';
    });
    let gone = '', since = 0;
    const exited = new Promise((ok) => {
      const end = (why) => {
        if (gone) return ok();
        gone = why;
        events.abort();
        if (child === proc) {
          child = null;
          if (client) { // it had been running: a crash, so bring it back for the chats that are open
            client = null;
            crashes = Date.now() - since > stable ? 1 : crashes + 1;
            serverError = `${why} Starting it again.`;
            connect().catch(() => {});
          }
        }
        ok();
      };
      proc.once('error', (e) => end(`OpenCode could not start: ${e.message}.`));
      proc.once('exit', (code, sig) => end(`OpenCode stopped (${sig || `code ${code}`}). Its log is in ~/.local/share/opencode/log.`));
    });
    proc.exited = exited;
    try {
      const headers = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` };
      const until = Date.now() + readyWait;
      for (;;) {
        if (gone) throw new Error(gone);
        const up = base && await fetch(`${base}/api/info`, { headers, signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false);
        if (up && !gone) break;
        if (Date.now() > until) throw new Error('OpenCode did not answer after starting.');
        await sleep(100);
      }
      const made = OpenCode.make({ baseUrl: base, headers });
      let timer;
      await Promise.race([new Promise((ok) => listen(made, events.signal, ok)), exited, new Promise((ok) => { timer = setTimeout(ok, 5000); })]);
      clearTimeout(timer);
      if (gone) throw new Error(gone);
      client = made; since = Date.now(); serverError = '';
      return made;
    } catch (e) {
      events.abort();
      if (!signal.aborted) { child = null; crashes++; serverError = e.message; }
      await stop(proc);
      throw fail(503, e.message);
    }
  }

  async function connect() {
    if (closed) throw fail(503, 'OpenCode was stopped.');
    if (client) return client;
    if (!has()) throw fail(409, 'OpenCode is not installed yet.');
    if (!starting) {
      again = new AbortController();
      const mine = launch().finally(() => { if (starting === mine) starting = null; });
      starting = mine;
    }
    return starting;
  }

  async function stop(proc) {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    proc.kill('SIGTERM');
    const timer = setTimeout(() => proc.kill('SIGKILL'), 5000);
    await proc.exited;
    clearTimeout(timer);
  }

  async function halt() {
    again?.abort();
    const proc = child, pending = starting;
    child = null; client = null; starting = null; // cleared first, so its exit is not taken for a crash
    await stop(proc);
    await pending?.catch(() => {});
    crashes = 0; serverError = '';
  }

  return {
    home,
    bridge,
    // a second server with its own empty home, for trying a provider without touching this one's config, keys or log
    sandbox(tmp) {
      const bare = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('XDG_')));
      return createOpencode({ env: { ...bare, HOME: tmp }, home: tmp, dir, pause, readyWait });
    },
    status,
    install,
    installed: has,
    client: connect,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async restart() {
      if (!has()) throw fail(409, 'OpenCode is not installed yet.');
      await halt();
      await connect();
    },
    // the signal is sent before the first await, so a service that exits right after still stops it
    close() { closed = true; return halt(); },
  };
}
