// Everything the app platform asks of Docker, as a fixed set of operations. A caller names an app, never an image, a
// mount or a flag: those are made here, from this process's own settings. The workspace manager runs these for the
// agent service; tests run them with a stand-in docker.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { BlockList, isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ID_RE } from './apps.js';
import { askUrl } from './ask.js';
import { fail } from './check.js';
import { diskFile, memoryDir, memoryFile } from './secrets-file.js';

const DEVICES = 20;
export const run = (cmd, args, opts) => new Promise((resolve) => execFile(cmd, args, { maxBuffer: 4_000_000, ...opts }, (error, stdout, stderr) =>
  resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: `${stdout}${stderr}`, missing: error?.code === 'ENOENT' })));
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const clip = (s, n) => (s.length > n ? `… (cut)\n${s.slice(-n)}` : s);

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

const local = (interfaces) => Object.entries(interfaces()).flatMap(([name, list]) => (list || []).filter((a) => a.family === 'IPv4').map((a) => ({ ...a, name })));
export const hostAddresses = (interfaces = os.networkInterfaces) => local(interfaces).filter((a) => !a.address.startsWith('127.')).map((a) => a.address);
// what every fence shuts anyway, so only other addresses of this machine have to be listed in it
const AT_HOME = new BlockList();
for (const [range, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]]) AT_HOME.addSubnet(range, bits);
// a public address of this machine that a container's fence was not made with
export const leftOpen = (shut, interfaces) => hostAddresses(interfaces).some((a) => !AT_HOME.check(a) && !shut.includes(a));

// what may be opened at home, to an app or a workspace: one address and port each, never Homebot, Docker's networks,
// another app or a workspace
export function homeAllowed(devices = [], { net = process.env.HOMEBOT_APP_NET || '10.213', interfaces = os.networkInterfaces } = {}) {
  if (!Array.isArray(devices) || devices.length > DEVICES) throw fail(400, `"devices" lists at most ${DEVICES} entries like {"address": "192.168.1.20", "port": 8123}.`);
  const never = new BlockList(), here = new Set(local(interfaces).map((a) => a.address)), ports = homebotPorts();
  for (const [range, bits] of [['0.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['168.63.129.16', 32], ['224.0.0.0', 3], [`${net}.0.0`, 16], [`${process.env.HOMEBOT_WORKSPACE_NET || '10.215'}.0.0`, 16]]) never.addSubnet(range, bits);
  for (const a of local(interfaces)) if (/^(docker|br-|veth)/.test(a.name)) never.addSubnet(a.address, Number(a.cidr.split('/')[1]));
  return devices.map((d) => {
    const { address, port } = d || {};
    // shortcut: IPv4 only, since containers have no IPv6; add it when a device at home has nothing else
    if (!isIPv4(address || '') || !Number.isInteger(port) || port < 1 || port > 65535) throw fail(400, 'A device is an IPv4 address and a port, like {"address": "192.168.1.20", "port": 8123}.');
    if (never.check(address) || (here.has(address) && ports.has(port))) throw fail(400, `${address}:${port} belongs to Homebot or to this machine's own networks, so it cannot be opened.`);
    return `${address}:${port}`;
  });
}

// a network of its own, a /28 of `net`: Docker's default ranges are large and run out after a few dozen
export async function ensureNetwork(docker, name, net, label) {
  if (!(await docker(['network', 'inspect', name])).code) return name;
  for (let i = 0; i < 4096; i++) {
    const r = await docker(['network', 'create', '--label', label, '--subnet', `${net}.${i >> 4}.${(i & 15) * 16}/28`, name]);
    if (!r.code) return name;
    if (!/overlap/i.test(r.out)) throw fail(502, `Making a network failed:\n${clip(r.out, 1000)}`);
  }
  throw fail(502, 'There is no free network range left.');
}

export function appOps({
  dir = process.env.HOMEBOT_WEBAPPS || path.join(os.homedir(), '.config', 'homebot', 'webapps'),
  prefix = process.env.HOMEBOT_APP_PREFIX || 'homebot-app',
  net = process.env.HOMEBOT_APP_NET || '10.213', // the first half of a /16
  image = process.env.HOMEBOT_APP_IMAGE || 'homebot-app:latest',
  worker = process.env.PREFECT_WORKER || 'homebot-apps-worker',
  memory = '512m', flowMemory = '1g', cpus = '1', pids = 256,
  ask = askUrl(), interfaces = os.networkInterfaces, exec = run,
} = {}) {
  dir = path.resolve(dir);
  const docker = (args, timeout = 60_000) => exec('docker', args, { timeout });
  const nameOf = (id) => `${prefix}-${id}`;
  const SLOTS = { live: nameOf, next: (id) => `${prefix}.next.${id}`, test: (id) => `${prefix}.test.${id}`, install: (id) => `${prefix}.install.${id}` };
  const testNetwork = (id) => `${nameOf(id)}.test`; // ids have no dot, so no app's network has this name

  const need = (ok, what) => { if (!ok) throw fail(400, `Not a request the manager takes: ${what}.`); };
  const appId = (id) => { need(typeof id === 'string' && ID_RE.test(id), 'the app’s id'); return id; };
  const slot = (name) => { need(Object.hasOwn(SLOTS, name), 'the container'); return SLOTS[name]; };
  // what is mounted is in the apps' folder and reached through no link, so no other folder of the host can be
  const inside = (...parts) => {
    const file = path.join(dir, ...parts);
    let real;
    try { real = fs.realpathSync(file); } catch { throw fail(400, `There is no ${parts.join('/')} to mount.`); }
    need(real === path.join(fs.realpathSync(dir), ...parts), `${parts.join('/')} is a link`);
    return file;
  };
  // the running app's secrets are on memory-backed storage (secrets-file.js). --mount, so that a restart of the machine
  // leaves the app stopped until the file is written again, instead of Docker making a folder in its place
  function secretsMount(id) {
    if (fs.existsSync(diskFile(dir, id))) return ['-v', `${inside(id, 'secrets.json')}:/homebot/secrets.json:ro`];
    const file = memoryFile(dir, id);
    let real;
    try { real = fs.realpathSync(file); } catch { throw fail(400, `There is no ${id}/secrets.json to mount.`); }
    need(real === path.join(fs.realpathSync(memoryDir(dir)), id, 'secrets.json'), `${id}/secrets.json is a link`);
    return ['--mount', `type=bind,source=${file},destination=/homebot/secrets.json,readonly`];
  }
  const tested = (hash) => { need(/^[0-9a-f]{16}$/.test(hash), 'the test'); return ['.tests', hash]; };

  // read by apps-runtime/fence.sh, which starts as root with just enough to set the rules and then drop it all
  function fence(id, testing) {
    const at = ask ? new URL(ask) : null;
    const devices = testing ? [] : readJson(path.join(dir, id, 'app.json'))?.devices;
    const open = [...(at && isIPv4(at.hostname) ? [`${at.hostname}:${at.port || 80}`] : []), ...(testing ? [] : homeAllowed(devices, { net, interfaces }))];
    const shut = hostAddresses(interfaces);
    return ['--user', '0:0', '--cap-drop', 'ALL', ...['NET_ADMIN', 'SETUID', 'SETGID', 'SETPCAP'].flatMap((cap) => ['--cap-add', cap]),
      '-e', `HOMEBOT_UID=${process.getuid()}`, '-e', `HOMEBOT_GID=${process.getgid()}`, '-e', `HOMEBOT_OPEN=${open.join(' ')}`, '-e', `HOMEBOT_SHUT=${shut.join(' ')}`];
  }

  // what every container of an app is held to, the throwaway ones too. A test runs code nobody has approved: no devices,
  // and a network of its own, so it cannot call the running app
  const held = async (id, size, testing) => ['--label', `homebot.app=${prefix}`, ...fence(id, testing), '--network', await ensureNetwork(docker, testing ? testNetwork(id) : nameOf(id), net, `homebot.app=${prefix}`),
    '--read-only', '--tmpfs', '/tmp', '--security-opt', 'no-new-privileges',
    '--memory', size, '--memory-swap', size, '--cpus', cpus, '--pids-limit', String(pids), '--log-driver', 'json-file', '--log-opt', 'max-size=5m', '--log-opt', 'max-file=2'];

  let built; // once per start; Docker's cache makes it quick when nothing changed
  const build = () => (built ??= docker(['build', '-q', '-t', image, fileURLToPath(new URL('../apps-runtime', import.meta.url))], 600_000)
    .then((r) => { if (r.code) built = undefined; return r; }, (e) => { built = undefined; throw e; }));

  const ops = {
    build: [[], build],
    // secrets reach the app as a mounted file only: never in its environment or on a command line
    run: [['id', 'slot', 'flows', 'version', 'hash'], async ({ id, slot: at, flows, version = 0, hash }) => {
      const name = slot(at)(appId(id)), testing = at === 'test';
      need(at !== 'install' && Number.isInteger(version) && version >= 0, 'the version');
      const config = testing ? tested(hash) : [id];
      const code = testing ? [...config, 'app'] : [id, 'versions', String(version)];
      await docker(['rm', '-f', name]);
      return docker(['run', '-d', '--name', name, ...await held(id, flows ? flowMemory : memory, testing),
        ...(testing ? ['-e', 'HOMEBOT_TEST=1'] : ['--restart', 'unless-stopped', '-e', `HOMEBOT_VERSION=${version}`]),
        '-v', `${inside(...code)}:/app:ro`, '-v', `${inside(...config, 'app.json')}:/homebot/app.json:ro`, ...(testing ? ['-v', `${inside(...config, 'secrets.json')}:/homebot/secrets.json:ro`] : secretsMount(id)),
        '-v', `${inside(...config, 'control.json')}:/homebot/control.json:ro`, '-v', `${inside(...config, 'data')}:/data`,
        ...(testing ? [] : ['-v', `${inside(id, 'ask.json')}:/homebot/ask.json:ro`]), image]);
    }],
    install: [['id', 'hash', 'tool'], async ({ id, hash, tool }) => {
      const name = SLOTS.install(appId(id));
      const command = { pip: ['pip', 'install', '--no-cache-dir', '--disable-pip-version-check', '--target', '/app/packages', '-r', 'requirements.txt'],
        npm: ['npm', 'install', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'] }[tool];
      need(Array.isArray(command), 'the installer');
      await docker(['rm', '-f', name]);
      const r = await docker(['run', '--rm', '--name', name, ...await held(id, memory, true), '-v', `${inside(...tested(hash), 'app')}:/app`, '-w', '/app', image, ...command], 300_000);
      if (r.code) await docker(['rm', '-f', name]); // a timeout ends the command, not the container
      return r;
    }],
    state: [['id', 'slot'], ({ id, slot: at }) => docker(['inspect', '-f', '{{.State.Running}} {{.State.Restarting}} {{.RestartCount}} {{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}} {{.State.StartedAt}}', slot(at)(appId(id))])],
    logs: [['id', 'slot'], ({ id, slot: at }) => docker(['logs', '--tail', '100', slot(at)(appId(id))])],
    // the canvas's graph, read from the code inside the test container (apps-runtime/python/graph.py); never run
    graph: [['id'], ({ id }) => docker(['exec', '--user', `${process.getuid()}:${process.getgid()}`, SLOTS.test(appId(id)), 'python', '-I', '/opt/homebot/graph.py', '/app'], 90_000)],
    connections: [['id'], ({ id }) => docker(['exec', '--user', `${process.getuid()}:${process.getgid()}`, nameOf(appId(id)), 'sh', '-c', 'cat /proc/net/tcp /proc/net/tcp6 2>/dev/null; true'])],
    remove: [['id', 'slots'], ({ id, slots }) => { need(Array.isArray(slots) && slots.length, 'the containers'); appId(id); return docker(['rm', '-f', ...slots.map((s) => slot(s)(id))]); }],
    promote: [['id'], ({ id }) => docker(['rename', SLOTS.next(appId(id)), nameOf(id)])],
    signal: [['id', 'action'], ({ id, action }) => { need(['stop', 'start', 'pause', 'unpause'].includes(action), 'the action'); return docker([action, nameOf(appId(id))]); }],
    netremove: [['id', 'testing'], ({ id, testing }) => docker(['network', 'rm', testing ? testNetwork(appId(id)) : nameOf(appId(id))])],
    // what a running container was made with, and the image one made now would have
    made: [['id'], async ({ id }) => {
      const at = await docker(['inspect', '-f', '{{.Image}} {{json .Config.Env}}', nameOf(appId(id))]);
      const latest = await docker(['image', 'inspect', '-f', '{{.Id}}', image]);
      if (at.code || latest.code) return { code: 1, out: '' };
      const [, was, env] = at.out.trim().match(/^(\S*) (.*)$/) || [];
      const shut = (JSON.parse(env || '[]') || []).find((e) => e.startsWith('HOMEBOT_SHUT='))?.slice(13).split(' ') || [];
      return { code: 0, out: '', outdated: was !== latest.out.trim(), open: leftOpen(shut, interfaces) };
    }],
    // the old apps' shared Prefect worker (apps.js)
    deployOld: [['id'], ({ id }) => docker(['exec', '-w', `/apps/${appId(id)}`, worker, 'prefect', '--no-prompt', 'deploy', '--all'], 120_000)],
  };

  return async (op, params = {}) => {
    need(Object.hasOwn(ops, op), 'the operation');
    const [takes, fn] = ops[op];
    need(Object.keys(params).every((k) => takes.includes(k)), `"${Object.keys(params).find((k) => !takes.includes(k))}"`);
    return fn(params);
  };
}
