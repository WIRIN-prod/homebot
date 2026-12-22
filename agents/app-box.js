// The app platform's folders and containers: one of each per app, built from the image in apps-runtime/.
// Design: docs/superpowers/specs/2026-12-22-app-platform-design.md
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { BlockList, isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ID_RE, SECRET_RE, UI_NAME } from './apps.js';
import { askUrl } from './ask.js';
import { fail } from './check.js';

const PORT = 8000; // inside the container; each app has an address of its own, so nothing is published on the host
const FILES = 100, FILE = 2_000_000, TOTAL = 10_000_000;
const CALLS = 20, ANSWER = 100_000, DEVICES = 20;

// the ports that plain links use, one per app; Caddy lists the same ones (scripts/app-sites.mjs)
export function appPorts(env = process.env) {
  const range = env.HOMEBOT_APP_PORTS || '18500-18539';
  const [, from, to] = range.match(/^(\d+)-(\d+)$/) || [];
  if (!from || +from > +to || +to > 65535 || +to - +from > 199) throw new Error(`HOMEBOT_APP_PORTS must be a range like 18500-18539, not ${range}.`);
  return Array.from({ length: to - from + 1 }, (_, i) => +from + i);
}

// the ports Homebot itself answers on, on this machine: reader, agents, database, ask, terminals, Prefect, Caddy
function homebotPorts(env = process.env) {
  const port = (value, or) => Number(new URL(value.includes('://') ? value : `http://${value}`).port) || or;
  return new Set([...appPorts(env), 80, 443, 2019, 4200, Number(env.READER_PORT) || 13000, Number(env.AGENTS_PORT) || 7690, Number(env.DB_PORT) || 15433,
    Number(env.ASK_PORT) || 7692, port(env.TMUXLAB_UPSTREAM || '127.0.0.1:7681', 7681),
    ...(env.HOMEBOT_SITES || 'https://homebot.local:18443').split(/[\s,]+/).filter(Boolean).map((site) => port(site, 443))]);
}
const clip = (s, n = 6000) => (s.length > n ? `… (cut)\n${s.slice(-n)}` : s);
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
// in place, never by renaming over it: the container has this one file mounted
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
const run = (cmd, args, opts) => new Promise((resolve) => execFile(cmd, args, { maxBuffer: 4_000_000, ...opts }, (error, stdout, stderr) =>
  resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: `${stdout}${stderr}`, missing: error?.code === 'ENOENT' })));

// what the app's files take on disk; links are not followed, and a folder the app has shut counts as too much
async function sizeOf(folder) {
  let entries;
  try { entries = await fs.promises.readdir(folder, { withFileTypes: true }); }
  catch (e) { return e.code === 'ENOENT' ? 0 : Infinity; }
  let total = 0;
  for (const entry of entries) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) total += await sizeOf(file);
    else total += await fs.promises.lstat(file).then((s) => s.blocks * 512, () => 0);
  }
  return total;
}

export function createAppBox({
  dir = process.env.HOMEBOT_WEBAPPS || path.join(os.homedir(), '.config', 'homebot', 'webapps'),
  prefix = process.env.HOMEBOT_APP_PREFIX || 'homebot-app',
  net = process.env.HOMEBOT_APP_NET || '10.213', // the first half of a /16; every app takes a /28 of it
  image = process.env.HOMEBOT_APP_IMAGE || 'homebot-app:latest',
  memory = '512m', cpus = '1', pids = 256, dataLimit = 1e9, wait = 40_000, poll = 500,
  ask = askUrl(), interfaces = os.networkInterfaces, ports = appPorts(),
  exec = run, fetcher = globalThis.fetch,
} = {}) {
  dir = path.resolve(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const appDir = (id) => { if (!ID_RE.test(id || '')) throw fail(400, 'An app id is lowercase letters, digits and dashes, starting with a letter (2 to 41 characters).'); return path.join(dir, id); };
  const manifest = (id) => readJson(path.join(appDir(id), 'app.json'));
  const mustHave = (id) => { const m = manifest(id); if (!m) throw fail(404, `There is no app called ${id}.`); return m; };
  const nameOf = (id) => `${prefix}-${id}`;
  const known = new Map(); // app id: its container's address, kept briefly since every request for a page asks

  const queue = new Map(); // app id: its last change, so two changes to one app never run into each other
  const locked = (id, fn) => { const next = (queue.get(id) || Promise.resolve()).catch(() => {}).then(fn); queue.set(id, next); return next; };

  async function docker(args, { timeout = 60_000 } = {}) {
    const r = await exec('docker', args, { timeout });
    if (r.missing || /Cannot connect to the Docker daemon|permission denied while trying to connect/i.test(r.out)) throw fail(503, `Docker is not available, so apps cannot run.\n${clip(r.out, 500)}`);
    return r;
  }
  async function must(args, what, opts) {
    const r = await docker(args, opts);
    if (r.code) throw fail(502, `${what}:\n${clip(r.out, 3000)}`);
    return r.out;
  }

  let built; // once per start of the service; Docker's cache makes it quick when nothing changed
  const ready = () => (built ??= must(['build', '-q', '-t', image, fileURLToPath(new URL('../apps-runtime', import.meta.url))], 'Building the app image failed', { timeout: 600_000 })
    .catch((e) => { built = undefined; throw e; }));

  // Docker's default ranges are large and run out after a few dozen networks, so each app is given a small one
  async function network(id) {
    const name = nameOf(id);
    if (!(await docker(['network', 'inspect', name])).code) return name;
    for (let i = 0; i < 4096; i++) {
      const r = await docker(['network', 'create', '--label', `homebot.app=${prefix}`, '--subnet', `${net}.${i >> 4}.${(i & 15) * 16}/28`, name]);
      if (!r.code) return name;
      if (!/overlap/i.test(r.out)) throw fail(502, `Making the app's network failed:\n${clip(r.out, 1000)}`);
    }
    throw fail(502, 'There is no free network range left for another app.');
  }

  const local = () => Object.entries(interfaces()).flatMap(([name, list]) => (list || []).filter((a) => a.family === 'IPv4').map((a) => ({ ...a, name })));

  // what app.json may open at home: one address and port each, never Homebot, Docker's networks or another app
  function allowed(devices = []) {
    if (!Array.isArray(devices) || devices.length > DEVICES) throw fail(400, `"devices" lists at most ${DEVICES} entries like {"address": "192.168.1.20", "port": 8123}.`);
    const never = new BlockList(), here = new Set(local().map((a) => a.address)), ports = homebotPorts();
    for (const [range, bits] of [['0.0.0.0', 8], ['127.0.0.0', 8], ['224.0.0.0', 3], [`${net}.0.0`, 16]]) never.addSubnet(range, bits);
    for (const a of local()) if (/^(docker|br-|veth)/.test(a.name)) never.addSubnet(a.address, Number(a.cidr.split('/')[1]));
    return devices.map((d) => {
      const { address, port } = d || {};
      // shortcut: IPv4 only, since app containers have no IPv6; add it when a device at home has nothing else
      if (!isIPv4(address || '') || !Number.isInteger(port) || port < 1 || port > 65535) throw fail(400, 'A device is an IPv4 address and a port, like {"address": "192.168.1.20", "port": 8123}.');
      if (never.check(address) || (here.has(address) && ports.has(port))) throw fail(400, `${address}:${port} belongs to Homebot or to this machine's own networks, so an app cannot be given it.`);
      return `${address}:${port}`;
    });
  }

  // read by apps-runtime/fence.sh, which starts as root with just enough to set the rules and then drop it all
  function fence(id) {
    const at = ask ? new URL(ask) : null;
    const open = [...(at && isIPv4(at.hostname) ? [`${at.hostname}:${at.port || 80}`] : []), ...allowed(manifest(id)?.devices)];
    const shut = local().filter((a) => !a.address.startsWith('127.')).map((a) => a.address);
    return ['--user', '0:0', '--cap-drop', 'ALL', ...['NET_ADMIN', 'SETUID', 'SETGID', 'SETPCAP'].flatMap((cap) => ['--cap-add', cap]),
      '-e', `HOMEBOT_UID=${process.getuid()}`, '-e', `HOMEBOT_GID=${process.getgid()}`, '-e', `HOMEBOT_OPEN=${open.join(' ')}`, '-e', `HOMEBOT_SHUT=${shut.join(' ')}`];
  }

  // what every container of an app is held to, the throwaway ones too
  const held = async (id) => ['--label', `homebot.app=${prefix}`, ...fence(id), '--network', await network(id),
    '--read-only', '--tmpfs', '/tmp', '--security-opt', 'no-new-privileges',
    '--memory', memory, '--memory-swap', memory, '--cpus', cpus, '--pids-limit', String(pids), '--log-driver', 'json-file', '--log-opt', 'max-size=5m', '--log-opt', 'max-file=2'];

  // secrets reach the app as a mounted file only: never in its environment or on a command line
  async function launch(id, container, { code, config, data, restart }) {
    await docker(['rm', '-f', container]);
    await must(['run', '-d', '--name', container, ...await held(id), ...(restart ? ['--restart', 'unless-stopped'] : []),
      '-v', `${code}:/app:ro`, '-v', `${path.join(config, 'app.json')}:/homebot/app.json:ro`, '-v', `${path.join(config, 'secrets.json')}:/homebot/secrets.json:ro`,
      '-v', `${data}:/data`, image], 'Starting the app failed');
  }

  async function state(container) {
    const r = await docker(['inspect', '-f', '{{.State.Running}} {{.RestartCount}} {{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', container]);
    if (r.code) return { running: false, restarts: 0, ip: '' };
    const [running, restarts, ip = ''] = r.out.trim().split(' ');
    return { running: running === 'true', restarts: Number(restarts), ip };
  }

  // waits for /_homebot/health; gives the app's address, or null when it stopped or never answered
  async function healthy(container) {
    for (const until = Date.now() + wait; ;) {
      const s = await state(container);
      if (!s.running || s.restarts) return null;
      const url = `http://${s.ip}:${PORT}`;
      try { if (s.ip && (await fetcher(`${url}/_homebot/health`, { redirect: 'manual', signal: AbortSignal.timeout(2000) })).ok) return url; } catch {}
      if (Date.now() >= until) return null;
      await new Promise((ok) => setTimeout(ok, poll));
    }
  }
  const logs = async (container) => clip((await docker(['logs', '--tail', '100', container])).out);

  function check({ files, calls = [] }) {
    const list = files && typeof files === 'object' && !Array.isArray(files) ? Object.entries(files) : [];
    if (!list.length || list.length > FILES) throw fail(400, `"files" is a map of file name to text, at most ${FILES} files.`);
    let total = 0;
    for (const [name, text] of list) {
      if (!UI_NAME.test(name) || /^(packages|node_modules)(\/|$)/.test(name)) throw fail(400, `"${name.slice(0, 100)}" is not an allowed file name.`);
      if (typeof text !== 'string' || Buffer.byteLength(text) > FILE) throw fail(400, `"${name}" must be text, at most ${FILE / 1e6} MB.`);
      total += Buffer.byteLength(text);
    }
    if (total > TOTAL) throw fail(400, `An app's files are at most ${TOTAL / 1e6} MB in all.`);
    if (('main.py' in files) === ('server.js' in files)) throw fail(400, 'An app has either main.py (Python) or server.js (Node.js).');
    if (/^\s*(-|\/|\.|https?:|git\+)/m.test(files['requirements.txt'] || '')) throw fail(400, 'requirements.txt lists package names, one per line (no options, paths or URLs).');
    if (!Array.isArray(calls) || calls.length > CALLS || !calls.every((c) => c && typeof c.path === 'string' && c.path.startsWith('/') && /^(GET|POST|PUT|PATCH|DELETE)$/.test(c.method || 'GET'))) {
      throw fail(400, `"calls" lists at most ${CALLS} requests like {"method": "GET", "path": "/api/items"}.`);
    }
    return 'server.js' in files ? 'server.js' : 'main.py';
  }
  // what was tested: this app's id and these exact files
  const hashOf = (id, files) => crypto.createHash('sha256').update(JSON.stringify([id, Object.entries(files).sort()])).digest('hex').slice(0, 16);

  async function install(id, code, files) {
    const commands = []; // a Node app with a flows.py has both
    if ((files['requirements.txt'] || '').replace(/#.*/g, '').trim()) commands.push(['pip', 'install', '--no-cache-dir', '--disable-pip-version-check', '--target', '/app/packages', '-r', 'requirements.txt']);
    if (files['package.json']) commands.push(['npm', 'install', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund']);
    const container = `${prefix}.install.${id}`;
    for (const command of commands) {
      await docker(['rm', '-f', container]);
      const r = await docker(['run', '--rm', '--name', container, ...await held(id), '-v', `${code}:/app`, '-w', '/app', image, ...command], { timeout: 300_000 });
      if (r.code) {
        await docker(['rm', '-f', container]); // a timeout ends the command, not the container
        return `The packages could not be installed:\n${clip(r.out, 3000)}`;
      }
    }
    return null;
  }

  // one request the agent listed; no redirects, so an app cannot send Homebot's request somewhere else
  async function call(url, { method = 'GET', path: p, body, status, contains }) {
    let answer = '', got = 0;
    try {
      const r = await fetcher(url + p, { method, redirect: 'manual', signal: AbortSignal.timeout(15_000), ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
      got = r.status;
      for await (const part of r.body || []) { answer += Buffer.from(part).toString(); if (answer.length > ANSWER) break; }
    } catch (e) { answer = e.message; }
    const ok = (status ? got === status : got >= 200 && got < 300) && (!contains || answer.includes(contains));
    return { ok, line: `${ok ? 'ok    ' : 'FAILED'} ${method} ${p} → ${got || 'no answer'} ${answer.slice(0, 300)}` };
  }

  // installs the packages and starts this version on empty data, in containers that are thrown away
  async function test({ id, files, calls = [] }) {
    appDir(id);
    const backend = check({ files, calls });
    return locked(id, async () => {
      await ready();
      const tests = path.join(dir, '.tests'), box = path.join(tests, hashOf(id, files));
      fs.mkdirSync(tests, { recursive: true });
      for (const old of fs.readdirSync(tests)) if (Date.now() - fs.statSync(path.join(tests, old)).mtimeMs > 86_400_000) fs.rmSync(path.join(tests, old), { recursive: true, force: true });
      fs.rmSync(box, { recursive: true, force: true });
      const code = path.join(box, 'app'), data = path.join(box, 'data'), container = `${prefix}.test.${id}`;
      const old = manifest(id), secrets = readJson(path.join(appDir(id), 'secrets.json')) || {};
      const hide = (text) => Object.values(secrets).reduce((t, v) => (typeof v === 'string' && v.length >= 4 ? t.replaceAll(v, '•••') : t), text);
      let passed = false;
      try {
        for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(code, name)), { recursive: true }); fs.writeFileSync(path.join(code, name), text); }
        fs.mkdirSync(data);
        writeJson(path.join(box, 'app.json'), { id, name: old?.name || id, backend, settings: old?.settings || {} });
        writeJson(path.join(box, 'secrets.json'), secrets);
        const broken = await install(id, code, files);
        if (broken) return { passed, output: hide(broken) };
        await launch(id, container, { code, config: box, data });
        const url = await healthy(container);
        if (!url) return { passed, output: hide(`The app did not become healthy. Its log:\n${await logs(container)}`) };
        const results = [];
        for (const c of calls) results.push(await call(url, c));
        passed = results.every((r) => r.ok);
        const output = ['The app started and is healthy.', ...results.map((r) => r.line), ...(passed ? [] : ['Its log:', await logs(container)])].join('\n');
        if (passed) fs.writeFileSync(path.join(box, 'passed'), '');
        return { passed, output: hide(output) };
      } finally {
        await docker(['rm', '-f', container]).catch(() => {});
        if (!manifest(id)) await docker(['network', 'rm', `${nameOf(id)}`]).catch(() => {});
        if (passed) for (const rest of ['data', 'app.json', 'secrets.json']) fs.rmSync(path.join(box, rest), { recursive: true, force: true });
        else fs.rmSync(box, { recursive: true, force: true });
      }
    });
  }

  // starts the app's current version beside the one that runs, and takes its place only once it is healthy
  async function swap(id, version) {
    known.delete(id);
    const target = appDir(id), next = `${prefix}.next.${id}`;
    try {
      await launch(id, next, { code: path.join(target, 'versions', String(version)), config: target, data: path.join(target, 'data'), restart: true });
      if (!await healthy(next)) throw fail(502, `The new version did not become healthy, so nothing was changed. Its log:\n${await logs(next)}`);
    } catch (e) {
      await docker(['rm', '-f', next]).catch(() => {});
      throw e;
    }
    await docker(['rm', '-f', nameOf(id)]);
    await must(['rename', next, nameOf(id)], 'Putting the new version in place failed');
    known.delete(id); // asked for again while the two were changing places
  }

  // keeps a version that passed test() (the very folder that was tested) and runs it
  async function keep({ id, name, files, secrets = [] }, { update = false } = {}) {
    const target = appDir(id);
    check({ files });
    if (!Array.isArray(secrets) || secrets.length > 20 || !secrets.every((s) => typeof s === 'string' && SECRET_RE.test(s))) throw fail(400, 'secrets lists names of lowercase letters, digits and dashes.');
    return locked(id, async () => {
      const old = manifest(id);
      if (update && !old) throw fail(404, `There is no app called ${id}.`);
      if (!update && old) throw fail(409, `There is already an app called ${id}.`);
      const box = path.join(dir, '.tests', hashOf(id, files));
      if (!fs.existsSync(path.join(box, 'passed'))) throw fail(409, 'These exact files have not passed the test yet.');
      await ready();
      const versions = path.join(target, 'versions');
      fs.mkdirSync(path.join(target, 'data'), { recursive: true, mode: 0o700 });
      fs.mkdirSync(versions, { recursive: true });
      const version = Math.max(0, ...fs.readdirSync(versions).map(Number).filter(Number.isInteger)) + 1;
      const { stopped, ...before } = old || {};
      const m = { settings: {}, created: Date.now(), ...before, id, name: String(name || old?.name || id).slice(0, 60), backend: 'server.js' in files ? 'server.js' : 'main.py', secrets, version, updated: Date.now() };
      fs.renameSync(path.join(box, 'app'), path.join(versions, String(version)));
      if (!fs.existsSync(path.join(target, 'secrets.json'))) writeJson(path.join(target, 'secrets.json'), {});
      // no await between reading the other apps' ports and writing this one's, so no two apps get the same
      const taken = new Set(ids().filter((other) => other !== id).map((other) => manifest(other).port));
      if (!ports.includes(m.port)) m.port = ports.find((p) => !taken.has(p));
      if (!m.port) {
        fs.renameSync(path.join(versions, String(version)), path.join(box, 'app'));
        if (!old) fs.rmSync(target, { recursive: true, force: true });
        throw fail(409, `All ${ports.length} ports for apps are taken. Delete an app, or widen HOMEBOT_APP_PORTS.`);
      }
      writeJson(path.join(target, 'app.json'), m);
      try { await swap(id, version); }
      catch (e) {
        if (old) { writeJson(path.join(target, 'app.json'), old); fs.renameSync(path.join(versions, String(version)), path.join(box, 'app')); }
        else { await docker(['network', 'rm', nameOf(id)]).catch(() => {}); fs.rmSync(target, { recursive: true, force: true }); }
        throw e;
      }
      fs.rmSync(box, { recursive: true, force: true });
      return m;
    });
  }

  const tooBig = async (id) => ((await sizeOf(path.join(appDir(id), 'data'))) > dataLimit
    ? `Stopped: its saved data is over ${dataLimit / 1e9} GB (or cannot be read). Remove some of it, then start the app again.` : '');

  // (re)starts the current version in a new container
  const start = (id) => locked(id, async () => {
    const { stopped, ...m } = mustHave(id);
    const why = await tooBig(id);
    if (why) throw fail(409, why);
    await ready();
    await swap(id, m.version);
    writeJson(path.join(appDir(id), 'app.json'), m);
  });

  const stop = (id, why) => locked(id, async () => {
    const m = mustHave(id);
    known.delete(id);
    await docker(['stop', nameOf(id)]);
    if (why) writeJson(path.join(appDir(id), 'app.json'), { ...m, stopped: why });
  });

  const ids = () => fs.readdirSync(dir).filter((id) => ID_RE.test(id) && manifest(id));

  // stops apps whose data has grown past the limit; a mounted folder has no quota of its own
  async function checkData(onStopped = () => {}) {
    for (const id of ids()) {
      try {
        const why = await tooBig(id);
        if (!why || !(await state(nameOf(id))).running) continue;
        await stop(id, why);
        onStopped({ app: id, why });
      } catch (e) { console.error(`apps: checking ${id}: ${e.message}`); }
    }
  }

  return {
    dir,
    test,
    create: (args) => keep(args),
    update: (args) => keep(args, { update: true }),
    start,
    stop: (id) => stop(id),
    remove: (id) => locked(id, async () => {
      mustHave(id);
      known.delete(id);
      await docker(['rm', '-f', nameOf(id), `${prefix}.next.${id}`]);
      await docker(['network', 'rm', nameOf(id)]);
      const trash = path.join(dir, '.trash');
      fs.mkdirSync(trash, { recursive: true });
      fs.renameSync(appDir(id), path.join(trash, `${id}-${Date.now()}`));
    }),
    // the devices at home the app may reach; a running app is restarted behind the new fence
    setDevices: (id, devices) => locked(id, async () => {
      const old = mustHave(id), file = path.join(appDir(id), 'app.json');
      allowed(devices);
      writeJson(file, { ...old, devices: devices.map(({ address, port }) => ({ address, port })) });
      try { if ((await state(nameOf(id))).running) { await ready(); await swap(id, old.version); } }
      catch (e) { writeJson(file, old); throw e; }
    }),
    // an empty value removes the secret; the app reads the file on every use, so it needs no restart
    setSecret(id, name, value) {
      mustHave(id);
      if (!SECRET_RE.test(name || '')) throw fail(400, 'A secret’s name is lowercase letters, digits and dashes.');
      if (typeof value !== 'string' || value.length > 20_000) throw fail(400, 'Give the secret’s value.');
      const file = path.join(appDir(id), 'secrets.json');
      const all = readJson(file) || {};
      if (value) all[name] = value; else delete all[name];
      writeJson(file, all);
    },
    async get(id) {
      const m = mustHave(id);
      const s = await state(nameOf(id));
      return { ...m, running: s.running && !s.restarts, address: s.ip ? `http://${s.ip}:${PORT}` : '' };
    },
    list: () => ids().sort().map(manifest),
    // for the gate: which app a port or a name belongs to, and where its container answers ('' while it does not run)
    find: ({ id, port }) => (id !== undefined ? ID_RE.test(id) && manifest(id) : ids().map(manifest).find((m) => m.port === port)) || null,
    async address(id) {
      const kept = known.get(id);
      if (kept && Date.now() < kept.until) return kept.address;
      const s = await state(nameOf(id));
      const address = s.running && !s.restarts && s.ip ? `${s.ip}:${PORT}` : '';
      if (address) known.set(id, { address, until: Date.now() + 3000 });
      return address;
    },
    logs: async (id) => { mustHave(id); return logs(nameOf(id)); },
    checkData,
    watch(onStopped, every = 60_000) {
      let busy = false;
      const timer = setInterval(async () => { if (!busy) { busy = true; await checkData(onStopped); busy = false; } }, every);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}
