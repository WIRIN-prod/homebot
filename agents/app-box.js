// The app platform's folders and containers: one of each per app, built from the image in apps-runtime/.
// Design: docs/superpowers/specs/2026-12-22-app-platform-design.md
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { BlockList, isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRuns, unfit } from './app-runs.js';
import { appNotifier, hourly, CALL_MAX, HOOK_RE, ID_RE, SECRET_RE, UI_NAME } from './apps.js';
import { askUrl, notifyKey } from './ask.js';
import { fail } from './check.js';
import { hider } from './hide.js';
import { trashIn } from './safe-fs.js';

const PORT = 8000; // inside the container; each app has an address of its own, so nothing is published on the host
const FLOWS = 8001; // beside it, for Homebot only: the app's flows (homebot_flows.py)
const CLAUDE_CALLS = 20; // questions to Claude an app may ask a day, unless set
const FLOW_RE = /^[A-Za-z_]\w{0,60}$/; // a flow is known by its function's name
const FILES = 100, FILE = 2_000_000, TOTAL = 10_000_000;
const CALLS = 20, ANSWER = 100_000, DEVICES = 20;
const PARAMS = 20_000; // settings, and what a run is started with
const KEEP_VERSIONS = 10, KEEP_COPIES = 3;
const IDLE = 30 * 60_000; // unused this long, an app is stopped until it is wanted again
const EARLY = 60_000; // and woken this long before its next schedule: Prefect needs up to 17 seconds to start
const RETRY = 30_000; // a wake that failed is not tried again sooner
const REPORTS = 600, REPORTED = 20_000_000; // what one app may report about its runs in a minute: how often, and how much
const REPLY = 1_000_000; // the most that is read of one answer from an app's container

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
async function reply(r) {
  const parts = [];
  let size = 0;
  for await (const part of r.body || []) {
    if ((size += part.length) > REPLY) throw new Error('The app’s answer is too long.');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString());
}
// the key to an app's flows (port 8001): one for each app, in a file only its container and Homebot read
const controlKey = (config) => readJson(path.join(config, 'control.json'))?.key || '';
const keyed = (config) => ({ authorization: `Bearer ${controlKey(config)}` });
// what the fence of every container shuts anyway, so only other addresses of this machine have to be listed in it
const AT_HOME = new BlockList();
for (const [range, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]]) AT_HOME.addSubnet(range, bits);
// in place, never by renaming over it: the container has this one file mounted
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
const run = (cmd, args, opts) => new Promise((resolve) => execFile(cmd, args, { maxBuffer: 4_000_000, ...opts }, (error, stdout, stderr) =>
  resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: `${stdout}${stderr}`, missing: error?.code === 'ENOENT' })));

// shortcut: read from the text, since it is needed before the test container starts; an unusual spelling of @flow is missed
const hasFlows = (files) => 'flows.py' in files || /^[ \t]*@(prefect\.)?flow\b/m.test(files['main.py'] || '');

function checkSchedule(flow, s) {
  const { cron, timezone = 'UTC' } = s || {};
  let zone = true;
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { zone = false; }
  if (!FLOW_RE.test(flow) || typeof cron !== 'string' || !/^[\d*/,\-A-Za-z?]+( +[\d*/,\-A-Za-z?]+){4}$/.test(cron.trim()) || !zone) {
    throw fail(400, 'A schedule is a flow’s name with {"cron": "0 9 * * *", "timezone": "Asia/Kolkata"}: cron has five fields.');
  }
  return { cron: cron.trim(), timezone };
}

// {"<step or flow>": {"<argument>": value}}
function checkSettings(settings) {
  const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!object(settings) || !Object.values(settings).every(object) || JSON.stringify(settings).length > PARAMS) {
    throw fail(400, '"settings" maps a step’s or a flow’s name to its arguments and values, like {"summarise": {"limit": 10}}.');
  }
  return settings;
}
// whether a value fits the type a version's graph gives a setting; "null" is one the code does not tell
const WANTS = { boolean: ['true or false', (v) => typeof v === 'boolean'], number: ['a number', Number.isFinite], string: ['text', (v) => typeof v === 'string'],
  list: ['a list, like ["a", "b"]', Array.isArray], object: ['an object, like {"a": 1}', (v) => v !== null && typeof v === 'object' && !Array.isArray(v)] };
const fits = (spec, v) => !WANTS[spec.type] || (v === null ? spec.default === null : WANTS[spec.type][1](v));
const declared = (graph, step, name) => Object.hasOwn(graph.steps, step) ? graph.steps[step].settings.find((s) => s.name === name) : undefined;

// only what changes is checked, so a value saved before is never in the way of another
function checkTypes(graph, settings, saved = {}) {
  for (const [step, args] of Object.entries(settings)) {
    for (const [name, value] of Object.entries(args)) {
      if (JSON.stringify(value) === JSON.stringify(saved[step]?.[name])) continue;
      const spec = declared(graph, step, name);
      if (!spec) throw fail(400, `“${step}” has no setting called “${name}”.`);
      if (!fits(spec, value)) throw fail(400, `“${name}” of “${step}” must be ${WANTS[spec.type][0]}.`);
    }
  }
}

// what an update brings are defaults: a value already saved stays
const withSaved = (defaults, saved = {}) => ({ ...saved, ...Object.fromEntries(Object.entries(defaults).map(([name, args]) => [name, { ...args, ...saved[name] }])) });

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
const SETTLED = 10_000; // how long a restarted app must stay up to count as running again

export function createAppBox({
  dir = process.env.HOMEBOT_WEBAPPS || path.join(os.homedir(), '.config', 'homebot', 'webapps'),
  prefix = process.env.HOMEBOT_APP_PREFIX || 'homebot-app',
  net = process.env.HOMEBOT_APP_NET || '10.213', // the first half of a /16; every app takes a /28 of it
  image = process.env.HOMEBOT_APP_IMAGE || 'homebot-app:latest',
  memory = '512m', flowMemory = '1g', cpus = '1', pids = 256, dataLimit = 1e9, wait = 40_000, poll = 500,
  askKey = process.env.ASK_KEY || '', notices = null, now = Date.now, idle = IDLE,
  ask = askUrl(), interfaces = os.networkInterfaces, ports = appPorts(),
  exec = run, fetcher = globalThis.fetch,
} = {}) {
  dir = path.resolve(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const appDir = (id) => { if (!ID_RE.test(id || '')) throw fail(400, 'An app id is lowercase letters, digits and dashes, starting with a letter (2 to 41 characters).'); return path.join(dir, id); };
  const manifest = (id) => readJson(path.join(appDir(id), 'app.json'));
  const mustHave = (id) => { const m = manifest(id); if (!m) throw fail(404, `There is no app called ${id}.`); return m; };
  const nameOf = (id) => `${prefix}-${id}`;
  const appFile = (id, name) => path.join(appDir(id), name);
  const graphFile = (id, version) => path.join(appDir(id), 'graphs', `${Number(version)}.json`);
  // where the app reaches Homebot, and the key that opens only its own notifications and questions
  const writeAsk = (id) => {
    writeJson(appFile(id, 'ask.json'), ask && askKey ? { url: ask, app: id, key: notifyKey(askKey, id) } : {});
    // an app moved from the old ones asks with that key under a secret's name (move-apps.js), so a new ASK_KEY reaches it too
    const name = readJson(appFile(id, 'app.json'))?.askSecret, secrets = name && askKey && readJson(appFile(id, 'secrets.json'));
    if (secrets) writeJson(appFile(id, 'secrets.json'), { ...secrets, [name]: notifyKey(askKey, id) });
  };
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
  async function network(id, name = nameOf(id)) {
    if (!(await docker(['network', 'inspect', name])).code) return name;
    for (let i = 0; i < 4096; i++) {
      const r = await docker(['network', 'create', '--label', `homebot.app=${prefix}`, '--subnet', `${net}.${i >> 4}.${(i & 15) * 16}/28`, name]);
      if (!r.code) return name;
      if (!/overlap/i.test(r.out)) throw fail(502, `Making the app's network failed:\n${clip(r.out, 1000)}`);
    }
    throw fail(502, 'There is no free network range left for another app.');
  }

  const local = () => Object.entries(interfaces()).flatMap(([name, list]) => (list || []).filter((a) => a.family === 'IPv4').map((a) => ({ ...a, name })));

  const addresses = () => local().filter((a) => !a.address.startsWith('127.')).map((a) => a.address);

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
  function fence(id, testing) {
    const at = ask ? new URL(ask) : null;
    const open = [...(at && isIPv4(at.hostname) ? [`${at.hostname}:${at.port || 80}`] : []), ...(testing ? [] : allowed(manifest(id)?.devices))];
    const shut = addresses();
    return ['--user', '0:0', '--cap-drop', 'ALL', ...['NET_ADMIN', 'SETUID', 'SETGID', 'SETPCAP'].flatMap((cap) => ['--cap-add', cap]),
      '-e', `HOMEBOT_UID=${process.getuid()}`, '-e', `HOMEBOT_GID=${process.getgid()}`, '-e', `HOMEBOT_OPEN=${open.join(' ')}`, '-e', `HOMEBOT_SHUT=${shut.join(' ')}`];
  }

  // what every container of an app is held to, the throwaway ones too. A test runs code nobody has approved: no devices,
  // and a network of its own, so it cannot call the running app
  const testNetwork = (id) => `${nameOf(id)}.test`; // ids have no dot, so no app's network has this name
  const held = async (id, size = memory, testing = false) => ['--label', `homebot.app=${prefix}`, ...fence(id, testing), '--network', await network(id, testing ? testNetwork(id) : nameOf(id)),
    '--read-only', '--tmpfs', '/tmp', '--security-opt', 'no-new-privileges',
    '--memory', size, '--memory-swap', size, '--cpus', cpus, '--pids-limit', String(pids), '--log-driver', 'json-file', '--log-opt', 'max-size=5m', '--log-opt', 'max-file=2'];

  // secrets reach the app as a mounted file only: never in its environment or on a command line
  async function launch(id, container, { code, config, data, flows, testing, version = 0 }) {
    await docker(['rm', '-f', container]);
    if (!testing) writeAsk(id);
    const control = path.join(config, 'control.json');
    if (!controlKey(config)) writeJson(control, { key: crypto.randomBytes(32).toString('base64url') });
    await must(['run', '-d', '--name', container, ...await held(id, flows ? flowMemory : memory, testing),
      ...(testing ? ['-e', 'HOMEBOT_TEST=1'] : ['--restart', 'unless-stopped', '-e', `HOMEBOT_VERSION=${version}`]),
      '-v', `${code}:/app:ro`, '-v', `${path.join(config, 'app.json')}:/homebot/app.json:ro`, '-v', `${path.join(config, 'secrets.json')}:/homebot/secrets.json:ro`,
      '-v', `${control}:/homebot/control.json:ro`, '-v', `${data}:/data`, ...(testing ? [] : ['-v', `${path.join(config, 'ask.json')}:/homebot/ask.json:ro`]), image], 'Starting the app failed');
  }

  // "live": Docker runs it, or will again (it is restarting after a crash). "serving": running, and after a crash up long
  // enough that it is not restarting in a loop
  async function state(container) {
    const r = await docker(['inspect', '-f', '{{.State.Running}} {{.State.Restarting}} {{.RestartCount}} {{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}} {{.State.StartedAt}}', container]);
    if (r.code) return { live: false, running: false, serving: false, restarts: 0, ip: '' };
    const [on, restarting, restarts, ip = '', started] = r.out.trim().split(' ');
    const up = on === 'true' && restarting !== 'true';
    return { live: on === 'true' || restarting === 'true', running: up, serving: up && (!Number(restarts) || Date.now() - Date.parse(started) >= SETTLED), restarts: Number(restarts), ip };
  }

  // waits for /_homebot/health, and for the flows when it has some (the first start of Prefect takes a while);
  // gives the app's address, or null when it stopped or never answered
  async function healthy(container, flows) {
    const up = async (url) => (await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(2000) })).ok;
    for (const until = Date.now() + (flows ? wait * 3 : wait); ;) {
      const s = await state(container);
      if (!s.running || s.restarts) return null;
      const url = `http://${s.ip}:${PORT}`;
      try { if (s.ip && await up(`${url}/_homebot/health`) && (!flows || await up(`http://${s.ip}:${FLOWS}/health`))) return url; } catch {}
      if (Date.now() >= until) return null;
      await new Promise((ok) => setTimeout(ok, poll));
    }
  }
  // the container's own log is not filtered, so secrets are hidden here, before anyone (an agent too) reads it
  const logs = async (container, id) => clip(hider(Object.values(readJson(appFile(id, 'secrets.json')) || {}))((await docker(['logs', '--tail', '100', container])).out));

  function check({ files, calls = [], schedules = {}, webhook }) {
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
    const request = (c) => typeof c.path === 'string' && c.path.startsWith('/') && /^(GET|POST|PUT|PATCH|DELETE)$/.test(c.method || 'GET');
    if (!Array.isArray(calls) || calls.length > CALLS || !calls.every((c) => c && (c.flow === undefined ? request(c) : FLOW_RE.test(c.flow)))) {
      throw fail(400, `"calls" lists at most ${CALLS} requests like {"method": "GET", "path": "/api/items"} or runs like {"flow": "run"}.`);
    }
    if (!schedules || typeof schedules !== 'object' || Array.isArray(schedules) || Object.keys(schedules).length > 20) throw fail(400, '"schedules" is a map of a flow’s name to {"cron", "timezone"}.');
    for (const [flow, s] of Object.entries(schedules)) checkSchedule(flow, s);
    if (webhook !== undefined && !FLOW_RE.test(webhook)) throw fail(400, '"webhook" names the flow a webhook call starts.');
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
      const r = await docker(['run', '--rm', '--name', container, ...await held(id, memory, true), '-v', `${code}:/app`, '-w', '/app', image, ...command], { timeout: 300_000 });
      if (r.code) {
        await docker(['rm', '-f', container]); // a timeout ends the command, not the container
        return `The packages could not be installed:\n${clip(r.out, 3000)}`;
      }
    }
    return null;
  }

  // one request the agent listed, or one run of a flow; no redirects, so an app cannot send Homebot's request somewhere else
  async function call(url, { method = 'GET', path: p, body, status, contains, flow, parameters }, key) {
    if (flow !== undefined) [method, p, body] = ['POST', `/run/${flow}?wait=60`, parameters || {}];
    let answer = '', got = 0;
    try {
      const r = await fetcher((flow === undefined ? url : url.replace(`:${PORT}`, `:${FLOWS}`)) + p, { method, redirect: 'manual', signal: AbortSignal.timeout(flow === undefined ? 15_000 : 70_000), headers: { ...(flow === undefined ? {} : key), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      got = r.status;
      for await (const part of r.body || []) { answer += Buffer.from(part).toString(); if (answer.length > ANSWER) break; }
    } catch (e) { answer = e.message; }
    const ok = (status ? got === status : got >= 200 && got < 300) && (!contains || answer.includes(contains)) && (flow === undefined || answer.includes('"COMPLETED"'));
    return { ok, line: `${ok ? 'ok    ' : 'FAILED'} ${flow === undefined ? `${method} ${p}` : `flow ${flow}`} → ${got || 'no answer'} ${answer.slice(0, 300)}` };
  }

  // the canvas's graph, read from the code inside the test container (apps-runtime/python/graph.py); never run
  async function readGraph(container) {
    const r = await docker(['exec', '--user', `${process.getuid()}:${process.getgid()}`, container, 'python', '-I', '/opt/homebot/graph.py', '/app'], { timeout: 90_000 });
    try {
      const out = JSON.parse(r.out.trim().split('\n').at(-1));
      if (out.graph || out.errors) return out;
    } catch {}
    return { errors: [`The code could not be read for the canvas:\n${clip(r.out, 1500)}`] };
  }

  // installs the packages and starts this version on empty data, in containers that are thrown away
  async function test({ id, files, calls = [], schedules, webhook, settings = {} }) {
    appDir(id);
    checkSettings(settings);
    const backend = check({ files, calls, schedules, webhook });
    const flows = hasFlows(files);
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
        writeJson(path.join(box, 'app.json'), { id, name: old?.name || id, backend, flows, settings: withSaved(settings, old?.settings), schedules: schedules || old?.schedules || {}, webhook: webhook || old?.webhook });
        // never the real values: the code under test has not been approved
        writeJson(path.join(box, 'secrets.json'), Object.fromEntries(Object.keys(secrets).map((k) => [k, 'test-placeholder'])));
        const broken = await install(id, code, files);
        if (broken) return { passed, output: hide(broken) };
        await launch(id, container, { code, config: box, data, flows, testing: true });
        const url = await healthy(container, flows);
        if (!url) return { passed, output: `The app did not become healthy. Its log:\n${await logs(container, id)}` };
        // the names of its flows, for Run now and the schedules on its page
        let flowNames = [];
        if (flows) try { flowNames = (await reply(await fetcher(url.replace(`:${PORT}`, `:${FLOWS}`) + '/health', { redirect: 'manual', signal: AbortSignal.timeout(5000) }))).flows; } catch {}
        const results = [];
        for (const c of calls) results.push(await call(url, c, keyed(box)));
        const { graph, errors } = await readGraph(container);
        const called = results.every((r) => r.ok);
        passed = called && !!graph;
        const output = ['The app started and is healthy.', ...results.map((r) => r.line), ...(errors ? ['The canvas cannot show this code:', ...errors] : []),
          ...(called ? [] : ['Its log:', await logs(container, id)])].join('\n');
        if (passed) writeJson(path.join(box, 'graph.json'), graph);
        if (passed) fs.writeFileSync(path.join(box, 'passed'), JSON.stringify((Array.isArray(flowNames) ? flowNames : []).filter((f) => FLOW_RE.test(f))));
        return { passed, output: hide(output) };
      } finally {
        await docker(['rm', '-f', container]).catch(() => {});
        await docker(['network', 'rm', testNetwork(id)]).catch(() => {});
        if (passed) for (const rest of ['data', 'app.json', 'secrets.json', 'control.json']) fs.rmSync(path.join(box, rest), { recursive: true, force: true });
        else fs.rmSync(box, { recursive: true, force: true });
      }
    });
  }

  // starts the app's current version beside the one that runs, and takes its place only once it is healthy
  async function swap(id, version) {
    known.delete(id);
    const target = appDir(id), next = `${prefix}.next.${id}`;
    const { flows } = mustHave(id);
    try {
      await launch(id, next, { code: path.join(target, 'versions', String(version)), config: target, data: path.join(target, 'data'), flows, version });
      if (!await healthy(next, flows)) throw fail(502, `The new version did not become healthy, so nothing was changed. Its log:\n${await logs(next, id)}`);
    } catch (e) {
      await docker(['rm', '-f', next]).catch(() => {});
      throw e;
    }
    await docker(['rm', '-f', nameOf(id)]);
    await must(['rename', next, nameOf(id)], 'Putting the new version in place failed');
    known.delete(id); // asked for again while the two were changing places
  }

  // a new container in the old one's place, without waiting for it to be healthy: for what only a new one takes up (the
  // fence, the image) and what only a stop ends (open connections), which must not wait on an app that will not come up
  async function relaunch(id) {
    const m = mustHave(id);
    known.delete(id);
    await ready();
    await launch(id, nameOf(id), { code: appFile(id, path.join('versions', String(m.version))), config: appDir(id), data: appFile(id, 'data'), flows: m.flows, version: m.version });
  }

  // a container keeps the list of this machine's addresses its fence was made with, and the image it was made from
  async function renew() {
    for (const id of ids()) {
      await locked(id, async () => {
        const m = manifest(id);
        const s = m && !m.asleep && !m.stopped && await state(nameOf(id));
        if (!s?.live) return;
        await ready();
        const at = await docker(['inspect', '-f', '{{.Image}} {{json .Config.Env}}', nameOf(id)]);
        const latest = await docker(['image', 'inspect', '-f', '{{.Id}}', image]);
        if (at.code || latest.code) return;
        const [, was, env] = at.out.trim().match(/^(\S*) (.*)$/) || [];
        const shut = (JSON.parse(env || '[]') || []).find((e) => e.startsWith('HOMEBOT_SHUT='))?.slice(13).split(' ') || [];
        const open = addresses().some((a) => !AT_HOME.check(a) && !shut.includes(a));
        // an old runtime waits for a quiet moment, so no run is cut off; an address left open does not
        if (open || (was !== latest.out.trim() && !(s.serving && await busy(id, m)))) await relaunch(id);
      }).catch((e) => console.error(`apps: renewing ${id}: ${e.message}`));
    }
  }

  // saved values the code of a version no longer has, or takes another kind of value for, are dropped; `saved` names those to report
  function fitted(code, settings, saved) {
    const gone = [];
    const kept = Object.fromEntries(Object.entries(settings).map(([step, args]) => [step, Object.fromEntries(Object.entries(args).filter(([name, value]) => {
      const spec = declared(code, step, name), keeps = !!spec && fits(spec, value);
      if (!keeps && Object.hasOwn(saved?.[step] || {}, name)) gone.push(`${step}.${name}`);
      return keeps;
    }))]).filter(([, args]) => Object.keys(args).length));
    return { settings: kept, ...(gone.length ? { dropped: gone } : {}) };
  }

  // what each kept version was, beside the app where it cannot write: [{ version, at, reason, chat, backend, flows, flowNames, secrets }]
  const history = (id) => { const h = readJson(appFile(id, 'versions.json')); return Array.isArray(h) ? h : []; };
  // the last ten, and the one that runs, however old
  function remember(id, entry) {
    const all = [...history(id).filter((v) => v.version !== entry.version), entry].sort((a, b) => b.version - a.version);
    const keeps = all.filter((v, i) => i < KEEP_VERSIONS || v.version === mustHave(id).version);
    writeJson(appFile(id, 'versions.json'), keeps);
    for (const old of fs.readdirSync(appFile(id, 'versions')).map(Number)) {
      if (keeps.some((v) => v.version === old)) continue;
      fs.rmSync(appFile(id, path.join('versions', String(old))), { recursive: true, force: true });
      fs.rmSync(graphFile(id, old), { force: true });
    }
  }

  // copies of data/ in copies/<the version that was running>-<when>, newest first. What Homebot keeps there
  // (.homebot: Prefect's database, the outbox) is left out, so going back to a copy never runs anything again.
  const copies = (id) => {
    let names = []; try { names = fs.readdirSync(appFile(id, 'copies')); } catch {}
    return names.map((n) => n.match(/^(\d+)-(\d+)$/)).filter(Boolean).map(([name, from, at]) => ({ name, from: +from, at: +at })).sort((a, b) => b.at - a.at);
  };
  const copyName = (id, from) => `${from}-${Math.max(now(), (copies(id)[0]?.at || 0) + 1)}`; // never the same twice
  const dropCopies = (id) => { for (const old of copies(id).slice(KEEP_COPIES)) fs.rmSync(appFile(id, path.join('copies', old.name)), { recursive: true, force: true }); };
  // links are copied as links, never followed; a pipe or a socket is nothing to keep
  async function copyTree(from, to) {
    const own = path.join(from, '.homebot');
    await fs.promises.cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true,
      filter: async (src) => { if (src === own) return false; const s = await fs.promises.lstat(src); return s.isFile() || s.isDirectory() || s.isSymbolicLink(); } });
  }
  // the app is held still while its data is copied, so a database is not caught halfway
  async function copyData(id, from) {
    const data = appFile(id, 'data'), to = appFile(id, path.join('copies', copyName(id, from))), part = `${to}.part`;
    const up = (await state(nameOf(id))).live;
    const paused = up && !(await docker(['pause', nameOf(id)])).code;
    if (up && !paused) await must(['stop', nameOf(id)], 'Stopping the app to copy its data failed'); // one that keeps restarting cannot be paused
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
      fs.rmSync(part, { recursive: true, force: true });
      await copyTree(data, part);
      fs.renameSync(part, to);
    } catch (e) {
      fs.rmSync(part, { recursive: true, force: true });
      throw fail(507, `The app’s data could not be copied, so nothing was changed: ${e.message.slice(0, 300)}`);
    } finally {
      if (up) await docker([paused ? 'unpause' : 'start', nameOf(id)]);
    }
    dropCopies(id);
  }

  // what an app.json of a sleeping or stopped one has over a running one's
  const roused = ({ asleep, due: _, stopped, wakeFailed, ...m }) => m;
  const used = new Map(); // app id: when it was last visited, started or busy
  const touch = (id, at = now()) => used.set(id, Math.max(at, used.get(id) || 0));
  const waking = new Map(), failed = new Map(); // app id: the wake under way; the last one that did not work

  // starts a sleeping app; however many ask at once, it starts once
  function wake(id) {
    const last = failed.get(id);
    if (last && now() - last.at < RETRY) return Promise.reject(last.error);
    if (!waking.has(id)) {
      waking.set(id, locked(id, async () => {
        const m = mustHave(id);
        touch(id);
        if (!m.asleep) return;
        known.delete(id);
        if (!await running(id)) {
          const why = await tooBig(id);
          if (why) { writeJson(appFile(id, 'app.json'), { ...roused(m), stopped: why }); throw fail(409, why); }
          await ready();
          try {
            await launch(id, nameOf(id), { code: appFile(id, path.join('versions', String(m.version))), config: appDir(id), data: appFile(id, 'data'), flows: m.flows, version: m.version });
            if (!await healthy(nameOf(id), m.flows)) throw fail(502, `The app did not start again. Its log:\n${await logs(nameOf(id), id)}`);
          } catch (e) {
            await docker(['stop', nameOf(id)]).catch(() => {});
            writeJson(appFile(id, 'app.json'), { ...m, wakeFailed: e.message.slice(0, 2000) }); // still asleep; the app's screen says why
            throw e;
          }
        }
        writeJson(appFile(id, 'app.json'), roused(manifest(id)));
        touch(id);
        failed.delete(id);
      }).catch((error) => { failed.set(id, { at: now(), error }); throw error; }).finally(() => waking.delete(id)));
    }
    return waking.get(id);
  }

  // whether something is going on that a stop would break off: a flow, or an open connection to the page
  async function busy(id, m) {
    if (m.flows) {
      try { if ((await reply(await fetcher(`http://${await running(id)}:${FLOWS}/busy`, { headers: keyed(appDir(id)), redirect: 'manual', signal: AbortSignal.timeout(5000) }))).busy !== false) return true; }
      catch { return true; }
    }
    const r = await docker(['exec', '--user', `${process.getuid()}:${process.getgid()}`, nameOf(id), 'sh', '-c', 'cat /proc/net/tcp /proc/net/tcp6 2>/dev/null; true']);
    // established (01) on the page's port
    return !!r.code || new RegExp(`^\\s*\\d+: [0-9A-F]+:${PORT.toString(16).toUpperCase().padStart(4, '0')} [0-9A-F]+:[0-9A-F]+ 01 `, 'm').test(r.out);
  }

  // stops an app nothing has wanted for a while, remembering when its next run is due
  const sleep = (id) => locked(id, async () => {
    const m = manifest(id);
    const unused = () => now() - used.get(id) >= idle;
    if (!m || m.asleep || m.awake || m.stopped || !unused() || !await running(id)) return;
    const recent = runs.list(appFile(id, 'runs'));
    if (recent.some((r) => r.status === 'running')) return touch(id);
    touch(id, Math.max(0, ...recent.map((r) => r.ended || r.started)));
    if (!unused()) return;
    if (await busy(id, m)) return touch(id);
    const scheduled = m.flows && !m.paused && Object.keys(m.schedules || {}).length;
    const due = scheduled ? (await upcoming(id)).filter((r) => Object.hasOwn(m.schedules, r.flow)) : [];
    if (scheduled && !(due[0]?.at - now() > 2 * EARLY)) return; // soon, or not known yet
    if (!unused()) return; // visited while we looked
    writeJson(appFile(id, 'app.json'), { ...manifest(id), asleep: true, due }); // from here a visit waits for a wake
    known.delete(id);
    await docker(['stop', nameOf(id)]);
  });

  // every few seconds: what is due is woken, what is unused is put to sleep
  async function tick(onFailed = () => {}) {
    await Promise.all(ids().map(async (id) => {
      try {
        const m = manifest(id);
        if (!m || m.stopped) return;
        if (!m.asleep) {
          if (!used.has(id)) touch(id); // Homebot has just started: the half hour counts from now
          if (!m.awake && now() - used.get(id) >= idle) await sleep(id);
        } else if (!m.paused && m.due?.[0]?.at - now() <= EARLY) {
          const again = failed.has(id);
          await wake(id).catch((e) => { if (!again) onFailed({ app: id, flow: m.due[0].flow, message: `It could not be woken for its schedule. ${e.message}`.slice(0, 300) }); });
        }
      } catch (e) { console.error(`apps: ${id}: ${e.message}`); }
    }));
  }

  // the ports of removed apps, the longest removed first, as their folders in .trash tell
  function retired() {
    let names = [];
    try { names = fs.readdirSync(path.join(dir, '.trash')); } catch {}
    const at = (name) => Number(name.slice(name.lastIndexOf('-') + 1));
    const out = new Map();
    for (const name of names.sort((a, b) => at(a) - at(b))) {
      const port = readJson(path.join(dir, '.trash', name, 'app.json'))?.port;
      if (port) { out.delete(port); out.set(port, at(name)); }
    }
    return out;
  }

  // keeps a version that passed test() (the very folder that was tested) and runs it
  async function keep({ id, name, description, files, secrets = manifest(id)?.secrets || [], schedules, webhook, settings = {}, reason, chat }, { update = false, seed = {} } = {}) {
    const target = appDir(id);
    check({ files, schedules, webhook });
    checkSettings(settings);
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
      const { dropped, ...before } = roused(old || {});
      const m = { created: Date.now(), ...before, settings: withSaved(settings, old?.settings), flowNames: readJson(path.join(box, 'passed')) || [], id, name: String(name || old?.name || id).slice(0, 60), description: String(description ?? old?.description ?? '').slice(0, 500), backend: 'server.js' in files ? 'server.js' : 'main.py', secrets, version, updated: Date.now(), flows: hasFlows(files), ...seed.fields };
      if (schedules) m.schedules = Object.fromEntries(Object.entries(schedules).map(([flow, s]) => [flow, checkSchedule(flow, s)]));
      if (webhook) m.webhook = webhook;
      // what the new code no longer has is dropped; the app's screen names what was saved
      const code = readJson(path.join(box, 'graph.json'));
      if (code) Object.assign(m, fitted(code, m.settings, old?.settings));
      fs.renameSync(path.join(box, 'app'), path.join(versions, String(version)));
      // beside the versions, not in them: the graph belongs to the code and the app cannot write it
      fs.mkdirSync(path.join(target, 'graphs'), { recursive: true });
      if (fs.existsSync(path.join(box, 'graph.json'))) fs.copyFileSync(path.join(box, 'graph.json'), graphFile(id, version));
      if (!fs.existsSync(path.join(target, 'secrets.json'))) writeJson(path.join(target, 'secrets.json'), seed.values || {});
      // no await between reading the other apps' ports and writing this one's, so no two apps get the same
      const taken = new Set(ids().filter((other) => other !== id).map((other) => manifest(other).port));
      // a browser keeps a removed app's service worker and storage with its port, so a port never used is given out first,
      // and after those the one retired longest ago
      const gone = retired(), free = ports.filter((p) => !taken.has(p));
      if (!ports.includes(m.port)) m.port = free.find((p) => !gone.has(p)) ?? [...gone.keys()].find((p) => free.includes(p));
      if (!m.port) {
        fs.renameSync(path.join(versions, String(version)), path.join(box, 'app'));
        if (!old) fs.rmSync(target, { recursive: true, force: true });
        throw fail(409, `All ${ports.length} ports for apps are taken. Delete an app, or widen HOMEBOT_APP_PORTS.`);
      }
      if (old) await copyData(id, old.version).catch((e) => { fs.renameSync(path.join(versions, String(version)), path.join(box, 'app')); fs.rmSync(graphFile(id, version), { force: true }); throw e; });
      writeJson(path.join(target, 'app.json'), m);
      try { await swap(id, version); }
      catch (e) {
        if (old) { writeJson(path.join(target, 'app.json'), old); fs.renameSync(path.join(versions, String(version)), path.join(box, 'app')); fs.rmSync(graphFile(id, version), { force: true }); }
        else { await docker(['network', 'rm', nameOf(id)]).catch(() => {}); fs.rmSync(target, { recursive: true, force: true }); }
        throw e;
      }
      fs.rmSync(box, { recursive: true, force: true });
      remember(id, { version, at: m.updated, reason: String(reason || (old ? 'Changed' : 'Created')).replace(/\s+/g, ' ').trim().slice(0, 200),
        ...(chat?.id ? { chat: { id: String(chat.id).slice(0, 200), title: String(chat.title || 'Chat').slice(0, 80) } } : {}),
        backend: m.backend, flows: m.flows, flowNames: m.flowNames, secrets: m.secrets });
      failed.delete(id);
      touch(id);
      return m;
    });
  }

  // runs an earlier (or later) kept version, on today's data or, with `copy`, on the data as it was when that version last ran
  const goBack = (id, version, { copy = false } = {}) => locked(id, async () => {
    const old = mustHave(id);
    const entry = history(id).find((v) => v.version === version);
    if (!entry) throw fail(404, `Version ${version} is not kept.`);
    if (version === old.version) throw fail(409, `Version ${version} is the one in use.`);
    const chosen = copy ? copies(id).find((c) => c.from === version) : null;
    if (copy && !chosen) throw fail(409, `There is no copy of the data from version ${version} any more.`);
    const why = !copy && await tooBig(id);
    if (why) throw fail(409, why);
    await ready();

    const { dropped, ...before } = roused(old);
    const { backend, flows, flowNames = [], secrets = [] } = entry;
    const m = { ...before, version, backend, flows, flowNames, secrets, updated: now() };
    // a schedule or webhook of a flow that version does not have would stop its flows from starting
    if (m.schedules) m.schedules = Object.fromEntries(Object.entries(m.schedules).filter(([flow]) => flowNames.includes(flow)));
    if (m.webhook && !flowNames.includes(m.webhook)) delete m.webhook;
    const code = readJson(graphFile(id, version));
    if (code) Object.assign(m, fitted(code, m.settings || {}, old.settings));

    const data = appFile(id, 'data'), fresh = `${data}.new`, today = appFile(id, path.join('copies', copyName(id, old.version)));
    const own = (from, to) => { if (fs.existsSync(path.join(from, '.homebot'))) fs.renameSync(path.join(from, '.homebot'), path.join(to, '.homebot')); };
    const wasUp = (await state(nameOf(id))).live;
    known.delete(id);
    if (chosen) {
      fs.rmSync(fresh, { recursive: true, force: true });
      await copyTree(appFile(id, path.join('copies', chosen.name)), fresh);
      await docker(['rm', '-f', nameOf(id)]); // it holds the folder it was started with
      own(data, fresh);
      fs.renameSync(data, today); // today's data is kept, as one of the copies
      fs.renameSync(fresh, data);
    }
    writeJson(appFile(id, 'app.json'), m);
    try { await swap(id, version); }
    catch (e) {
      writeJson(appFile(id, 'app.json'), old);
      if (chosen) {
        await docker(['rm', '-f', nameOf(id), `${prefix}.next.${id}`]);
        own(data, today);
        fs.rmSync(data, { recursive: true, force: true });
        fs.renameSync(today, data);
        if (wasUp) await swap(id, old.version);
      }
      throw e;
    }
    dropCopies(id);
    failed.delete(id);
    touch(id);
    return m;
  });

  const tooBig = async (id) => ((await sizeOf(path.join(appDir(id), 'data'))) > dataLimit
    ? `Stopped: its saved data is over ${dataLimit / 1e9} GB (or cannot be read). Remove some of it, then start the app again.` : '');

  // (re)starts the current version in a new container
  const start = (id) => locked(id, async () => {
    const m = roused(mustHave(id));
    const why = await tooBig(id);
    if (why) throw fail(409, why);
    await ready();
    await swap(id, m.version);
    writeJson(path.join(appDir(id), 'app.json'), m);
    failed.delete(id);
    touch(id);
  });

  // by the user, or put out of use: not woken again until it is started
  const stop = (id, why = 'You stopped it.') => locked(id, async () => {
    const m = roused(mustHave(id));
    known.delete(id);
    writeJson(path.join(appDir(id), 'app.json'), { ...m, stopped: why });
    await docker(['stop', nameOf(id)]);
  });

  const ids = () => fs.readdirSync(dir).filter((id) => ID_RE.test(id) && manifest(id));
  for (const id of ids()) try { writeAsk(id); } catch (e) { console.error(`apps: ${id}: ${e.message}`); } // so a changed ASK_KEY reaches the apps

  // a change to app.json that needs no restart: the app reads the file again
  const edit = (id, change) => locked(id, async () => { const m = mustHave(id); change(m); writeJson(appFile(id, 'app.json'), m); });

  const notifier = appNotifier(notices, now), mayFail = hourly(now); // failed runs have their own count
  const hooks = new Map(); // app id: when its webhook was called in the last minute
  const running = async (id) => { const s = await state(nameOf(id)); return s.serving ? s.ip : ''; };

  // a call to the app's webhook, from a caller that is not signed in: the token is all it has
  async function hooked(id, token, raw = '') {
    const m = ID_RE.test(id || '') ? manifest(id) : null;
    if (!m?.hook || !HOOK_RE.test(token || '') || !crypto.timingSafeEqual(Buffer.from(m.hook), Buffer.from(token))) throw fail(404, 'Not found.');
    const at = now(), recent = (hooks.get(id) || []).filter((t) => t > at - 60_000);
    if (recent.length >= CALL_MAX) throw fail(429, `A webhook may be called ${CALL_MAX} times a minute.`);
    hooks.set(id, [...recent, at]);
    if (m.paused) throw fail(409, 'This app is turned off.');
    if (m.asleep) await wake(id).catch(() => { throw fail(409, 'This app did not start. Try again in a moment.'); });
    touch(id);
    const ip = m.flows ? await running(id) : '';
    if (!ip) throw fail(409, 'This app is not running.');
    let r;
    try { r = await fetcher(`http://${ip}:${FLOWS}/hook`, { method: 'POST', headers: keyed(appDir(id)), body: raw, redirect: 'manual', signal: AbortSignal.timeout(20_000) }); }
    catch { throw fail(409, 'This app is still starting. Try again in a moment.'); }
    const answer = await reply(r).catch(() => ({}));
    if (r.status === 202) return { run: String(answer.run).slice(0, 64) };
    if (r.status === 409 || r.status === 503) throw fail(409, String(answer.error || 'This app is busy. Try again in a moment.').slice(0, 300));
    throw fail(502, `The app did not take the call: ${String(answer.error || r.status).slice(0, 300)}`);
  }

  // Run now: one of the app's flows, with its saved settings and whatever is given here
  async function runFlow(id, flow, parameters = {}) {
    const m = mustHave(id), name = flow || (m.flowNames?.includes('run') ? 'run' : m.flowNames?.[0] || 'run');
    if (!m.flows) throw fail(409, 'This app has nothing to run by hand: it works from its page.');
    if (!FLOW_RE.test(name) || !parameters || typeof parameters !== 'object' || Array.isArray(parameters) || JSON.stringify(parameters).length > PARAMS) throw fail(400, 'Give a flow’s name, and parameters as an object.');
    if (m.asleep) await wake(id);
    touch(id);
    const ip = await running(id);
    if (!ip) throw fail(409, 'This app is not running.');
    let r;
    try { r = await fetcher(`http://${ip}:${FLOWS}/run/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...keyed(appDir(id)) }, body: JSON.stringify(parameters), redirect: 'manual', signal: AbortSignal.timeout(20_000) }); }
    catch { throw fail(409, 'This app is still starting. Try again in a moment.'); }
    const answer = await reply(r).catch(() => ({}));
    if (!r.ok) throw fail(r.status === 503 ? 409 : 502, `The app did not start it: ${String(answer.error || r.status).slice(0, 300)}`);
    return { run: String(answer.run).slice(0, 64) };
  }

  // the scheduled runs that are coming; none from an app that sleeps, is broken or has no schedule
  async function upcoming(id) {
    const m = mustHave(id);
    if (!m.flows || m.paused || !Object.keys(m.schedules || {}).length) return [];
    if (m.asleep) return (m.due || []).filter((r) => r.at > now());
    try {
      const ip = await running(id);
      const list = ip ? await reply(await fetcher(`http://${ip}:${FLOWS}/upcoming`, { headers: keyed(appDir(id)), redirect: 'manual', signal: AbortSignal.timeout(5000) })) : [];
      return (Array.isArray(list) ? list : []).slice(0, 20).map((r) => ({ flow: String(r.flow).slice(0, 60), at: Date.parse(r.at) || 0 })).filter((r) => r.at);
    } catch { return []; }
  }

  // today's questions to Claude and the daily limit; kept beside the app, where it cannot reach
  function claudeUse(id) {
    const m = mustHave(id), day = new Date(now()).toLocaleDateString('en-CA'), used = readJson(appFile(id, 'usage.json'));
    return { day, used: used?.day === day ? used.count : 0, limit: m.claudeLimit ?? CLAUDE_CALLS };
  }
  // counts one question to Claude against the app's daily limit
  function useClaude(id) {
    if (mustHave(id).claude !== true) throw fail(403, 'Claude is off for this app. Turn it on on the app’s page in Homebot.');
    const { day, used, limit } = claudeUse(id);
    if (used >= limit) throw fail(429, `This app may ask Claude ${limit} times a day, and has.`);
    writeJson(appFile(id, 'usage.json'), { day, count: used + 1 });
  }

  const runs = createRuns({ now }), sent = new Map(); // app id: what it reported in the last minute
  // one run of the app, as its runner tells it (app-runs.js checks it); kept while the app sleeps or is broken
  function record(id, report) {
    mustHave(id);
    const at = now(), last = sent.get(id), minute = last && at - last.from < 60_000 ? last : { from: at, count: 0, size: 0 };
    sent.set(id, minute);
    minute.count += 1;
    minute.size += JSON.stringify(report ?? null).length;
    if (minute.count > REPORTS || minute.size > REPORTED) throw fail(429, 'This app reports too much. Its runner sends it again later.');
    const saved = runs.save(appFile(id, 'runs'), report, Object.values(readJson(appFile(id, 'secrets.json')) || {}));
    if (!saved) return;
    // a run the graph does not account for is said on the canvas, not hidden
    const file = graphFile(id, saved.version), graph = readJson(file);
    const why = graph && !graph.incomplete && unfit(graph, saved);
    if (why) writeJson(file, { ...graph, incomplete: why });
  }

  // one version's graph (the running one unless another is asked for), each path with what starts it now (schedules and the webhook are settings, not code);
  // null for a version that was kept before graphs
  function graph(id, version) {
    const m = mustHave(id), v = version || m.version, kept = readJson(graphFile(id, v));
    if (!kept) return null;
    const triggers = (p) => {
      if (p.type === 'page') return [{ type: 'page', method: p.method, path: p.path }];
      const schedule = m.schedules?.[p.name];
      const from = kept.paths.filter((other) => other.starts.includes(p.name)).map((other) => other.name);
      return [...(schedule ? [{ type: 'schedule', ...schedule }] : []), ...((m.webhook ? m.webhook === p.name : m.hook && p.name === 'run') ? [{ type: 'webhook', on: !!m.hook }] : []),
        ...(from.length ? [{ type: 'job', from }] : []), { type: 'hand' }];
    };
    return { version: v, ...(kept.incomplete ? { incomplete: kept.incomplete } : {}), steps: kept.steps, paths: kept.paths.map((p) => ({ ...p, triggers: triggers(p) })) };
  }

  const seen = new Set(), since = new Map(), from = now(); // failed runs already told, and up to when each app was asked
  // calls `onFailed({ app, flow, message })` once for each run that failed since the last look, except a muted app's
  async function checkFailed(onFailed) {
    for (const id of ids()) {
      try {
        const m = manifest(id);
        const ip = m?.flows ? await running(id) : '';
        if (!ip) continue;
        const at = now();
        const r = await fetcher(`http://${ip}:${FLOWS}/failed?since=${Math.floor((since.get(id) ?? from) / 1000)}`, { headers: keyed(appDir(id)), redirect: 'manual', signal: AbortSignal.timeout(10_000) });
        const list = r.ok ? await reply(r) : null;
        if (!Array.isArray(list)) continue;
        since.set(id, at);
        for (const run of list.slice(0, 50)) {
          const key = `${id} ${String(run.id).slice(0, 64)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (seen.size > 10_000) seen.delete(seen.values().next().value); // the oldest: the app chooses the ids
          if (!m.muted && mayFail(id)) onFailed({ app: id, flow: String(run.flow).slice(0, 60), message: String(run.message).slice(0, 300) });
        }
      } catch {} // starting or busy; the same time is asked about again
    }
  }

  // stops apps whose data has grown past the limit; a mounted folder has no quota of its own
  async function checkData(onStopped = () => {}) {
    for (const id of ids()) {
      try {
        const why = await tooBig(id);
        if (!why || !(await state(nameOf(id))).live) continue;
        await stop(id, why);
        onStopped({ app: id, why });
      } catch (e) { console.error(`apps: checking ${id}: ${e.message}`); }
    }
  }

  const rewake = (id) => { if (manifest(id)?.asleep) wake(id).catch((e) => console.error(`apps: ${id}: ${e.message}`)); };

  return {
    dir,
    test,
    wake,
    tick,
    goBack,
    // newest first; `copy` is when the data was copied as that version was last left
    versions(id) {
      const m = mustHave(id), kept = copies(id);
      return history(id).map(({ version, at, reason, chat }) => ({ version, at, reason, ...(chat ? { chat } : {}), running: version === m.version, copy: kept.find((c) => c.from === version)?.at || 0 }));
    },
    setAwake: async (id, on) => { await edit(id, (m) => { m.awake = on === true; }); if (on === true && manifest(id).asleep) await wake(id); },
    // `seed` is move-apps.js's alone (never an agent's): what app.json and the secrets hold before the first start
    create: (args, seed) => keep(args, { seed }),
    update: (args) => keep(args, { update: true }),
    start,
    stop: (id) => stop(id),
    remove: (id) => locked(id, async () => {
      mustHave(id);
      known.delete(id);
      await docker(['rm', '-f', nameOf(id), `${prefix}.next.${id}`]);
      await docker(['network', 'rm', nameOf(id)]);
      await docker(['network', 'rm', testNetwork(id)]).catch(() => {});
      used.delete(id); failed.delete(id);
      fs.renameSync(appDir(id), path.join(trashIn(dir), `${id}-${Date.now()}`));
    }),
    // for an app that was never in use (half made by a move): nothing of it is kept, its copy of the secrets least of all
    discard: (id) => locked(id, async () => {
      known.delete(id);
      await docker(['rm', '-f', nameOf(id), `${prefix}.next.${id}`, `${prefix}.test.${id}`, `${prefix}.install.${id}`]);
      await docker(['network', 'rm', nameOf(id)]);
      await docker(['network', 'rm', testNetwork(id)]).catch(() => {});
      used.delete(id); failed.delete(id);
      fs.rmSync(appDir(id), { recursive: true, force: true });
    }),
    // opens without signing in to whoever reaches the address; the gate reads it at every request
    // turning it off restarts the app, which ends the streams that visitors opened while it was on
    setAnyone: (id, on) => locked(id, async () => {
      const m = mustHave(id);
      writeJson(appFile(id, 'app.json'), { ...m, anyone: on === true });
      if (m.anyone === true && on !== true && (await state(nameOf(id))).live) await relaunch(id);
    }),
    // the devices at home the app may reach; a running app is restarted behind the new fence
    setDevices: (id, devices) => locked(id, async () => {
      const old = mustHave(id), file = path.join(appDir(id), 'app.json');
      allowed(devices);
      writeJson(file, { ...old, devices: devices.map(({ address, port }) => ({ address, port })) });
      const s = await state(nameOf(id));
      try {
        if (s.serving) { await ready(); await swap(id, old.version); }
        else if (s.live) await relaunch(id); // crash-looping: it would not pass as healthy, and must still lose the device
      } catch (e) { writeJson(file, old); throw e; }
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
      return { ...m, running: s.serving, address: s.ip ? `http://${s.ip}:${PORT}` : '' };
    },
    list: () => ids().sort().map(manifest),
    waking: (id) => waking.has(id),
    // for the gate: which app a port or a name belongs to, and where its container answers ('' while it does not run)
    find: ({ id, port }) => (id !== undefined ? ID_RE.test(id) && manifest(id) : ids().map(manifest).find((m) => m.port === port)) || null,
    // the gate asks for every request of a signed-in visitor, so this is also what counts as a visit
    async address(id) {
      if (manifest(id)?.asleep) return '';
      touch(id);
      const kept = known.get(id);
      if (kept && Date.now() < kept.until) return kept.address;
      const s = await state(nameOf(id));
      const address = s.serving && s.ip ? `${s.ip}:${PORT}` : '';
      if (address) known.set(id, { address, until: Date.now() + 3000 });
      return address;
    },
    logs: async (id) => { mustHave(id); return logs(nameOf(id), id); },
    runFlow,
    upcoming,
    // the current version's own files, without the installed packages
    files(id) {
      const root = appFile(id, path.join('versions', String(mustHave(id).version)));
      const out = {};
      const walk = (folder, prefix) => {
        for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
          if (!prefix && (e.name === 'packages' || e.name === 'node_modules')) continue;
          if (e.isDirectory()) walk(path.join(folder, e.name), `${prefix}${e.name}/`);
          else if (e.isFile() && e.name !== 'package-lock.json') out[`${prefix}${e.name}`] = fs.readFileSync(path.join(folder, e.name), 'utf8');
        }
      };
      walk(root, '');
      return out;
    },
    hasPage: (id) => fs.existsSync(appFile(id, path.join('versions', String(mustHave(id).version), 'ui', 'index.html'))),
    secretNames: (id) => { mustHave(id); return Object.keys(readJson(appFile(id, 'secrets.json')) || {}).sort(); },
    // read by the app on every use, so they count from its next run or click
    setSettings: (id, settings) => { checkSettings(settings); return edit(id, (m) => {
      const code = readJson(graphFile(id, m.version));
      if (code) checkTypes(code, settings, m.settings);
      m.settings = settings;
      delete m.dropped;
    }); },
    renew,
    checkData,
    checkFailed,
    hooked,
    useClaude,
    claudeUse,
    record,
    graph,
    runs: (id, some) => { mustHave(id); return runs.list(appFile(id, 'runs'), some); },
    runOf(id, run) {
      mustHave(id);
      const found = runs.get(appFile(id, 'runs'), run);
      if (!found) throw fail(404, 'There is no record of that run.');
      return found;
    },
    notify: (id, message) => notifier(mustHave(id), id, message),
    // a sleeping app is woken for a change to when it runs, so Prefect applies it and tells the new times
    pause: async (id, paused) => { await edit(id, (m) => { m.paused = paused === true; }); if (paused !== true) rewake(id); },
    mute: (id, muted) => edit(id, (m) => { m.muted = muted === true; }),
    // on makes a new address, so the old one stops working
    setHook: (id, on) => edit(id, (m) => { if (on) m.hook = crypto.randomBytes(32).toString('base64url'); else delete m.hook; }),
    // no cron takes the flow's schedule away
    setSchedule: async (id, flow, s = {}) => {
      await edit(id, (m) => {
        const { [flow]: old, ...rest } = m.schedules || {};
        m.schedules = s.cron ? { ...rest, [flow]: checkSchedule(flow, s) } : rest;
      });
      rewake(id);
    },
    setClaude: (id, on, limit) => edit(id, (m) => {
      if (limit !== undefined && !(Number.isInteger(limit) && limit >= 0 && limit <= 10_000)) throw fail(400, 'The daily limit is a whole number up to 10000.');
      m.claude = on === true;
      if (limit !== undefined) m.claudeLimit = limit;
    }),
    watch({ onStopped, onFailed } = {}, every = 60_000) {
      let busy = false;
      const look = async () => { if (!busy) { busy = true; await renew(); await checkData(onStopped); if (onFailed) await checkFailed(onFailed); busy = false; } };
      look(); // at once: after an update or a restart of the machine, containers are as they were made before
      const timer = setInterval(look, every);
      const sleeper = setInterval(() => tick(onFailed), Math.min(every, 10_000));
      timer.unref?.();
      sleeper.unref?.();
      return () => { clearInterval(timer); clearInterval(sleeper); };
    },
  };
}
