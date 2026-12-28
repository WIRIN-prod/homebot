// Workspaces: for each, a container, a network and a home volume, held to limits and fenced off from Homebot, the
// host, the home network and each other. Docker is the only record of them, so they outlive a restart of Homebot.
// Design: docs/superpowers/specs/2026-12-23-enterprise-design.md ("A workspace")
import { spawn as start } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureNetwork, homeAllowed, hostAddresses, leftOpen, run } from './app-ops.js';
import { fail } from './check.js';
import { createQueue } from './queue.js';

const UID = 1000; // the user the image makes: never root, and nobody of the host's
const HOME = '/home/homebot';
const DEFAULTS = { cpus: 2, memoryMb: 4096, processes: 512, diskGb: 10 };
const BOUNDS = { cpus: [0.25, 64], memoryMb: [64, 262_144], processes: [16, 16_384], diskGb: [0.001, 2000] };
const ID_RE = /^[a-z0-9][a-z0-9-]{0,49}$/;
const IDLE = 30 * 60_000, MEASURE = 5 * 60_000, ONLY = 100;
const RECENT = 60_000; // one used this lately is not put to sleep to make room: its caller may be about to run something
const SERVE = 'while :; do node /opt/homebot/agents/runner.js serve; sleep 1; done';
// the key arrives on the first line of stdin, so it is in no command line, image or `docker inspect`
const BRIDGE = 'read -r key && (umask 077; printf %s "$key" > /tmp/homebot-runner.key) && exec /usr/local/bin/node /opt/homebot/agents/runner.js bridge';
// By full path, as everything the manager runs for itself: the image's PATH starts in the workspace user's own home
const COUNT = '/usr/bin/ps -e -o pid=,ppid=,stat=,args=';
const PROCESSES = 20_000; // more lines than any workspace may run
const clip = (s) => (s.length > 2000 ? `… (cut)\n${s.slice(-2000)}` : s);
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Whether something runs in a workspace, from `ps`. Not counted: what Homebot itself runs there (what `docker exec`
// started, which has no parent inside; the runner; the terminal server), tmux, and a shell waiting at its prompt. So
// an open terminal does not keep a workspace awake, and a program running in one does.
export function running(ps) {
  const rows = ps.split('\n', PROCESSES + 1);
  if (rows.length > PROCESSES) return true;
  const all = rows.map((line) => line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean)
    .map(([, pid, ppid, stat, args]) => ({ pid: +pid, ppid: +ppid, stat, args, tmux: /^(\S*\/)?tmux( |:|$)/.test(args) }));
  const byPid = new Map(all.map((p) => [p.pid, p])), under = new Map();
  for (const p of all) under.set(p.ppid, [...(under.get(p.ppid) || []), p]);
  const init = byPid.get(1);
  if (!init) return true; // unreadable counts as busy
  const next = [init], seen = new Set();
  while (next.length) {
    const p = next.pop();
    if (seen.has(p.pid)) return true; // no real list goes round
    seen.add(p.pid);
    if (/^\S*node \/opt\/homebot\/tmuxlab\/server\.js$/.test(p.args)) continue;
    const parent = byPid.get(p.ppid);
    const prompt = /^-?(\S*\/)?(bash|sh|dash|zsh)( -l| -i)?$/.test(p.args) && !p.stat.startsWith('R') && parent?.tmux;
    const ours = p.pid === 1 || p.tmux || prompt || /runner\.js serve/.test(p.args) || (p.args === 'sleep 1' && /runner\.js serve/.test(parent?.args));
    if (!ours) return true;
    next.push(...(under.get(p.pid) || []));
  }
  return false;
}

// "12.5MiB / 4GiB", as `docker stats` writes what is used
const sizeOf = (text) => {
  const [, n, unit = ''] = /^([\d.]+)\s*([KMGT]?)i?B/i.exec(text || '') || [];
  return Math.round((Number(n) || 0) * 1024 ** ' KMGT'.indexOf(unit.toUpperCase() || ' '));
};

// the DNS servers this machine really asks (not a resolver on its loopback, which a container cannot reach)
function hostDns() {
  for (const file of ['/run/systemd/resolve/resolv.conf', '/etc/resolv.conf']) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const found = [...text.matchAll(/^nameserver\s+(\S+)/gm)].map((m) => m[1]).filter((a) => isIPv4(a) && !a.startsWith('127.'));
    if (found.length) return found;
  }
  return ['1.1.1.1'];
}

// what a caller may choose about a workspace, filled in; everything else is made by the manager
export function checkChoice({ limits = {}, only = null, allow = [] }, interfaces = os.networkInterfaces) {
  if (!object(limits) || !Object.entries(limits).every(([k, v]) => Object.hasOwn(BOUNDS, k) && typeof v === 'number' && v >= BOUNDS[k][0] && v <= BOUNDS[k][1])) {
    throw fail(400, `"limits" may set ${Object.entries(BOUNDS).map(([k, [a, b]]) => `${k} (${a} to ${b})`).join(', ')}.`);
  }
  // shortcut: addresses and ranges, not names, since the fence is made of addresses; names need a proxy
  const range = (r) => { const [a, bits = '32', ...more] = typeof r === 'string' ? r.split('/') : []; return !more.length && isIPv4(a || '') && /^([0-9]|[12]\d|3[0-2])$/.test(bits); };
  if (only !== null && !(Array.isArray(only) && only.length <= ONLY && only.every(range))) throw fail(400, `"only" is null (the whole internet) or a list of at most ${ONLY} IPv4 addresses or ranges.`);
  if (!Array.isArray(allow)) throw fail(400, '"allow" is a list of addresses and ports.');
  homeAllowed(allow, { interfaces });
  return { limits: { ...DEFAULTS, ...limits }, only, allow: allow.map(({ address, port }) => ({ address, port })) };
}

export function createWorkspaces({
  prefix = process.env.HOMEBOT_WORKSPACE_PREFIX || 'homebot-ws',
  net = process.env.HOMEBOT_WORKSPACE_NET || '10.215',
  image = process.env.HOMEBOT_WORKSPACE_IMAGE || 'homebot-workspace:latest',
  runtime = process.env.HOMEBOT_WORKSPACE_RUNTIME || 'runsc',
  dns = process.env.HOMEBOT_WORKSPACE_DNS?.split(/[\s,]+/).filter(Boolean) || null,
  stateDir = path.join(os.homedir(), '.config', 'homebot'),
  interfaces = os.networkInterfaces, exec = run, spawn = start, idle = IDLE, now = Date.now, wait = 30_000, poll = 250,
  // how many may be awake at once, for the server and for one team's projects, and the memory one needs to be woken
  awakeMost = Number(process.env.HOMEBOT_WORKSPACES_AWAKE) || Math.max(4, Math.floor(os.totalmem() / (1.5 * 2 ** 30))),
  awakeTeam = Number(process.env.HOMEBOT_WORKSPACES_AWAKE_TEAM) || Math.max(1, Math.ceil(awakeMost / 2)),
  roomMb = Number(process.env.HOMEBOT_WORKSPACE_ROOM_MB) || 1536, available = () => os.freemem(), roomWait = 120_000, retry = 2000,
} = {}) {
  const docker = (args, timeout = 60_000) => exec('docker', args, { timeout });
  async function must(args, what, timeout) {
    const r = await docker(args, timeout);
    if (r.missing || /Cannot connect to the Docker daemon|permission denied while trying to connect/i.test(r.out)) throw fail(503, `Docker is not available, so workspaces cannot run.\n${clip(r.out)}`);
    if (r.code) throw fail(502, `${what}:\n${clip(r.out)}`);
    return r.out;
  }
  const label = `homebot.workspace=${prefix}`;
  const nameOf = (id) => {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw fail(400, 'A workspace id is lowercase letters, digits and dashes, at most 50.');
    return `${prefix}-${id}`;
  };
  const used = new Map(), disk = new Map(); // id: when it was last wanted or busy; { bytes, at }
  const queue = new Map(); // id: its last change, so two changes to one workspace never run into each other
  const locked = (id, fn) => { const next = (queue.get(id) || Promise.resolve()).catch(() => {}).then(fn); queue.set(id, next); return next; };

  const asked = (choice) => checkChoice(choice, interfaces);

  let checked, built; // once per start
  const runtimeThere = () => (checked ??= must(['info', '-f', '{{range $name, $r := .Runtimes}}{{$name}} {{end}}'], 'Asking Docker failed').then((out) => {
    if (!out.trim().split(/\s+/).includes(runtime)) throw fail(503, `Docker has no runtime called ${runtime}, so no workspace is started. Install gVisor (runsc) as the guide says; HOMEBOT_WORKSPACE_RUNTIME=runc allows the weaker hardened container.`);
  }).catch((e) => { checked = undefined; throw e; }));
  const folder = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));
  const contexts = [['apps', 'apps-runtime'], ['agents', 'agents'], ['tmuxlab', 'tmuxlab']].flatMap(([as, at]) => ['--build-context', `${as}=${folder(at)}`]);
  const build = () => (built ??= must(['build', '-q', '-t', image, ...contexts, folder('workspaces')], 'Building the workspace image failed', 1_800_000)
    .catch((e) => { built = undefined; throw e; }));

  // the container as it should be now; its hash says whether the one that is there still is
  async function wanted(id, ask) {
    const name = nameOf(id), servers = dns || hostDns();
    const resolv = path.join(stateDir, `${prefix}-resolv.conf`); // gVisor cannot reach Docker's own DNS at 127.0.0.11
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(resolv, servers.map((s) => `nameserver ${s}\n`).join(''), { mode: 0o644 });
    fs.chmodSync(resolv, 0o644);
    const open = [...servers.map((s) => `${s}:53`), ...homeAllowed(ask.allow, { interfaces })];
    const { cpus, memoryMb, processes } = ask.limits;
    // under gVisor iptables-legacy needs NET_RAW too; the fence drops them all before anything of the user's runs
    const caps = ['NET_ADMIN', 'SETUID', 'SETGID', 'SETPCAP', ...(runtime === 'runsc' ? ['NET_RAW'] : [])];
    // at the container's own limit gVisor itself crashes and takes the workspace along, so there the user is held instead.
    // Kata does not carry the container's limit into its machine at all
    const most = runtime !== 'runc' ? ['--ulimit', `nproc=${processes}:${processes}`, '--pids-limit', String(Math.max(2048, processes + 1024))] : ['--pids-limit', String(processes)];
    const args = ['--runtime', runtime, '--init=false', '--user', '0:0', '--read-only', '--tmpfs', `/tmp:exec,size=${Math.min(1024, memoryMb >> 1)}m`, // held in memory, so never enough to starve what runs
      '--tmpfs', '/run:size=16m',
      '--cap-drop', 'ALL', ...caps.flatMap((cap) => ['--cap-add', cap]), '--security-opt', 'no-new-privileges',
      '--memory', `${memoryMb}m`, '--memory-swap', `${memoryMb}m`, '--cpus', String(cpus), ...most,
      '--log-driver', 'json-file', '--log-opt', 'max-size=5m', '--log-opt', 'max-file=2',
      '--network', name, '-v', `${name}:${HOME}`, '-v', `${resolv}:/etc/resolv.conf:ro`,
      '-e', `HOMEBOT_UID=${UID}`, '-e', `HOMEBOT_GID=${UID}`, '-e', `HOMEBOT_OPEN=${open.join(' ')}`,
      // Azure's platform address is a public one; the other clouds' are link-local or private, which every fence shuts
      '-e', `HOMEBOT_SHUT=${[...hostAddresses(interfaces), '168.63.129.16'].join(' ')}`,
      ...(ask.only === null ? [] : ['-e', `HOMEBOT_ONLY=${ask.only.join(' ')}`]),
      ...(runtime === 'runsc' ? ['-e', 'HOMEBOT_LEGACY=1'] : [])];
    const id_ = (await must(['image', 'inspect', '-f', '{{.Id}}', image], 'Reading the workspace image failed')).trim();
    return { args, spec: crypto.createHash('sha256').update(JSON.stringify([args, servers, id_])).digest('hex').slice(0, 16) };
  }

  // the container that is there: { running, spec, asked, shut }, or null
  async function there(id) {
    const r = await docker(['container', 'inspect', '-f', '{{.State.Running}}\t{{json .Config.Labels}}\t{{json .Config.Env}}', nameOf(id)]);
    if (r.code) {
      if (/no such/i.test(r.out)) return null;
      throw fail(503, `Docker could not say what there is:\n${clip(r.out)}`);
    }
    const [running, labels, env] = r.out.trim().split('\t');
    const l = JSON.parse(labels), shut = JSON.parse(env).find((e) => e.startsWith('HOMEBOT_SHUT='))?.slice(13).split(' ') || [];
    return { running: running === 'true', spec: l['homebot.spec'], group: l['homebot.group'] || '', asked: JSON.parse(l['homebot.asked']), shut };
  }

  // the home volume, made once. A hard quota where Docker's disk can hold one (XFS with project quotas), else a soft one
  async function volume(id, gb) {
    const name = nameOf(id);
    if (!(await docker(['volume', 'inspect', name])).code) return;
    const create = (extra) => ['volume', 'create', '--label', label, ...extra, name];
    if (!(await docker(create(['--label', 'homebot.disk=hard', '--opt', `size=${Math.ceil(gb * 1024)}m`]))).code) return;
    await must(create(['--label', 'homebot.disk=soft']), 'Making the workspace’s volume failed');
  }

  async function create(id, ask, want, group = '') {
    const name = nameOf(id);
    await ensureNetwork(docker, name, net, label);
    await volume(id, ask.limits.diskGb);
    await must(['create', '--name', name, '--hostname', 'workspace', '--label', label, '--label', `homebot.workspace-id=${id}`, ...(group ? ['--label', `homebot.group=${group}`] : []),
      '--label', `homebot.spec=${want.spec}`, '--label', `homebot.asked=${JSON.stringify(ask)}`, ...want.args, image, 'sh', '-c', SERVE], 'Making the workspace failed', 600_000); // a slow disk takes minutes over a new image
  }

  // starts a container and waits until its fence is up (PID 1 has become tini), so nothing runs inside before that
  async function launch(id) {
    const name = nameOf(id);
    await must(['start', name], 'Starting the workspace failed', 600_000); // as slow as the create, the first time
    for (const until = Date.now() + wait; ;) {
      const r = await docker(['exec', '--user', `${UID}:${UID}`, name, '/bin/cat', '/proc/1/comm']);
      if (!r.code && r.out.trim() === 'tini') break;
      const c = await there(id);
      if (!c?.running || Date.now() >= until) {
        const logs = (await docker(['logs', '--tail', '20', name])).out;
        await docker(['stop', '-t', '1', name]);
        throw fail(502, `The workspace did not start:\n${clip(logs)}`);
      }
      await new Promise((ok) => setTimeout(ok, poll));
    }
    used.set(id, now());
  }

  // the bytes in the home volume, read by a throwaway container that can do nothing but read it
  async function measure(id) {
    const name = nameOf(id);
    await docker(['rm', '-f', `${name}.du`]);
    const r = await docker(['run', '--rm', '--name', `${name}.du`, '--label', label, '--runtime', runtime, '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--cap-add', 'DAC_READ_SEARCH',
      '--security-opt', 'no-new-privileges', '--memory', '512m', '--memory-swap', '512m', '--cpus', '1', '--pids-limit', '32',
      '--user', '0:0', '-e', 'PATH=/usr/bin:/bin', '-v', `${name}:${HOME}:ro`, '--entrypoint', '/usr/bin/du', image, '-sxk', HOME], 120_000);
    const kb = Number(r.out.match(/^(\d+)\t/m)?.[1]);
    if (!Number.isFinite(kb)) throw fail(502, `Measuring the workspace’s files failed:\n${clip(r.out)}`);
    disk.set(id, { bytes: kb * 1024, at: now() });
    return kb * 1024;
  }

  const busy = async (id) => {
    const r = await docker(['exec', '--user', `${UID}:${UID}`, nameOf(id), '/bin/sh', '-c', COUNT]);
    return !!r.code || running(r.out);
  };
  const halt = (id) => must(['stop', '-t', '5', nameOf(id)], 'Stopping the workspace failed');

  async function status(id) {
    const c = await there(id);
    if (!c) return null;
    const hard = (await docker(['volume', 'inspect', '-f', '{{index .Labels "homebot.disk"}}', nameOf(id)])).out.trim() === 'hard';
    const limit = c.asked.limits.diskGb * 2 ** 30, bytes = disk.get(id)?.bytes ?? null;
    return { id, state: c.running ? 'running' : 'asleep', runtime, limits: c.asked.limits, only: c.asked.only, allow: c.asked.allow,
      disk: { used: bytes, limit, hard, over: bytes !== null && bytes > limit } };
  }

  const ids = async () => (await must(['ps', '-a', '--filter', `label=${label}`, '--filter', 'label=homebot.workspace-id', '--format', '{{.Label "homebot.workspace-id"}}'], 'Listing the workspaces failed'))
    .split('\n').filter((id) => ID_RE.test(id));

  // what each running one holds in memory, by id
  async function memoryOf() {
    const stats = await docker(['stats', '--no-stream', '--format', '{{.Name}}\t{{.MemUsage}}']);
    return new Map((stats.code ? [] : stats.out.split('\n')).filter((l) => l.startsWith(`${prefix}-`)).map((l) => l.split('\t')).map(([name, used]) => [name.slice(prefix.length + 1), sizeOf(used)]));
  }

  // ---- room to wake one: within the limits and with memory for it, after idle ones are put to sleep ----
  let awake = [], starting = 0;
  const line = createQueue({ limits: { workspaces: { server: awakeMost, team: awakeTeam, person: Infinity } }, now, every: 0 });
  line.count(() => awake);
  const jobOf = (id, group) => ({ id, kind: 'workspaces', person: id, team: group, fits: () => available() >= roomMb * 2 ** 20 * (starting + 1) });
  async function look() {
    const running = await must(['ps', '--filter', `label=${label}`, '--filter', 'label=homebot.workspace-id', '--filter', 'status=running', '--format', '{{.Label "homebot.workspace-id"}}\t{{.Label "homebot.group"}}'], 'Listing the workspaces failed');
    awake = running.split('\n').map((l) => l.split('\t')).filter(([id]) => ID_RE.test(id)).map(([id, group = '']) => jobOf(id, group.trim()));
  }
  // the longest unused one with nothing running is put to sleep; says whether one was
  async function makeRoom(wanted, group = '') {
    for (const { id } of awake.filter((w) => w.id !== wanted && (!group || w.team === group) && now() - (used.get(w.id) || 0) >= RECENT).sort((a, b) => (used.get(a.id) || 0) - (used.get(b.id) || 0))) {
      const slept = await locked(id, async () => {
        if (!(await there(id))?.running || await busy(id)) return false;
        await halt(id);
        return true;
      });
      if (slept) return true;
    }
    return false;
  }
  const asking = new Map(); // id: its place, waited for and then held, which everyone who asks to wake it meanwhile shares
  function room(id, group) {
    if (!asking.has(id)) {
      asking.set(id, waitForRoom(id, group).then((release) => {
        starting++;
        let done = false;
        // what was woken is seen as awake before its place is given back
        return async () => {
          if (done) return;
          done = true;
          await look().catch((e) => console.error(`workspaces: ${e.message}`));
          starting--;
          asking.delete(id);
          release();
        };
      }, (e) => { asking.delete(id); throw e; }));
    }
    return asking.get(id);
  }
  async function waitForRoom(id, group) {
    let timer, over = false;
    const tidy = async () => {
      await look();
      const job = jobOf(id, group);
      // at a team's own limit only one of that team's makes room
      const full = !!group && awake.filter((w) => w.team === group).length >= awakeTeam;
      if (full || awake.length >= awakeMost || !job.fits()) await makeRoom(id, full ? group : '');
      await look();
    };
    await tidy();
    const got = line.slot(jobOf(id, group), roomWait).finally(() => { over = true; clearTimeout(timer); });
    const again = () => { timer = setTimeout(() => tidy().catch((e) => console.error(`workspaces: ${e.message}`)).then(() => { if (!over) { line.pump(); again(); } }), retry); };
    if (line.has(id)) again(); // asked again while it waits, until there is room or it is given up
    return got;
  }

  const ops = {
    // makes it, or brings it to what is asked for now; a change replaces the container and keeps the files
    make: [['id', 'limits', 'only', 'allow', 'group'], ({ id, group = '', ...choice }) => locked(nameOf(id) && id, async () => {
      const ask = asked(choice);
      if (group !== '' && !/^[\w-]{1,64}$/.test(group)) throw fail(400, 'Not a request the manager takes: the group.');
      await runtimeThere();
      await build();
      const old = await there(id), want = await wanted(id, ask);
      if (old?.spec !== want.spec || JSON.stringify(old.asked) !== JSON.stringify(ask)) {
        if (old) await must(['rm', '-f', nameOf(id)], 'Removing the old container failed');
        await create(id, ask, want, group || old?.group);
        if (old?.running) await launch(id);
      }
      return status(id);
    })],
    // wakes it, and counts as use: whoever has something running in it calls this now and then. With `work`, a
    // workspace over its disk limit is refused
    start: [['id', 'work'], async ({ id, work }) => {
      nameOf(id);
      const found = await there(id);
      // waited for outside the lock, so it can still be stopped or removed meanwhile
      const release = found && !found.running ? await room(id, found.group) : null;
      return locked(id, async () => {
      let c = await there(id);
      if (!c) throw fail(404, `There is no workspace ${id}.`);
      if (work) {
        // one over the limit is looked at again, so that removing files counts at once
        let bytes = disk.get(id)?.bytes;
        if (bytes === undefined || bytes > c.asked.limits.diskGb * 2 ** 30) bytes = await measure(id);
        if (bytes > c.asked.limits.diskGb * 2 ** 30) throw fail(507, `This workspace’s files are over its ${c.asked.limits.diskGb} GB limit. Remove some before starting new work.`);
      }
      if (!c.running) {
        await runtimeThere();
        await build();
        const want = await wanted(id, c.asked); // a new image, or new addresses of this machine
        if (c.spec !== want.spec) { await must(['rm', '-f', nameOf(id)], 'Removing the old container failed'); await create(id, c.asked, want, c.group); }
        await launch(id);
      }
      used.set(id, now());
      return status(id);
      }).finally(() => release?.());
    }],
    // ends whatever runs in it, at once
    stop: [['id'], ({ id }) => locked(nameOf(id) && id, async () => {
      line.cancel(id); // one still waiting to be woken is not
      if ((await there(id))?.running) await halt(id);
      return status(id);
    })],
    // stops it only if nothing runs in it
    sleep: [['id'], ({ id }) => locked(nameOf(id) && id, async () => {
      if (!(await there(id))?.running) return { slept: true };
      if (await busy(id)) return { slept: false };
      await halt(id);
      return { slept: true };
    })],
    // the container and network; the files too only when `data` says so
    remove: [['id', 'data'], ({ id, data }) => locked(nameOf(id) && id, async () => {
      const name = nameOf(id);
      if (await there(id)) await must(['rm', '-f', name], 'Removing the workspace failed');
      await docker(['network', 'rm', name]);
      if (data === true && !(await docker(['volume', 'inspect', name])).code) await must(['volume', 'rm', name], 'Removing the workspace’s files failed');
      used.delete(id); disk.delete(id);
      return {};
    })],
    // all of them added up, for the metrics: nothing says whose
    usage: [[], async () => {
      const all = (await Promise.all((await ids()).map(status))).filter(Boolean);
      const memoryBytes = [...(await memoryOf()).values()].reduce((sum, n) => sum + n, 0);
      const running = all.filter((w) => w.state === 'running').length;
      return { running, asleep: all.length - running, memoryBytes, diskBytes: all.reduce((sum, w) => sum + (w.disk.used || 0), 0) };
    }],
    status: [['id'], async ({ id }) => {
      if (id !== undefined) return status(id);
      const [all, memory] = await Promise.all([Promise.all((await ids()).map(status)), memoryOf()]);
      return all.filter(Boolean).map((w) => ({ ...w, memoryBytes: memory.get(w.id) ?? 0 }));
    }],
  };

  // every minute: unused ones are put to sleep, running ones measured
  async function sweep() {
    for (const id of await ids()) {
      await locked(id, async () => {
        const c = await there(id);
        if (!c?.running) return;
        if (!used.has(id)) used.set(id, now()); // the manager has just started: the half hour counts from now
        if (leftOpen(c.shut, interfaces)) return void await halt(id); // its fence misses a new public address; the next start makes it again
        if (!(now() - disk.get(id)?.at < MEASURE)) {
          // a size that cannot be had is not the old one: new work measures again, and is refused if it still cannot
          await measure(id).then((bytes) => {
            if (bytes > c.asked.limits.diskGb * 2 ** 30) console.warn(`workspaces: ${id} is over its ${c.asked.limits.diskGb} GB disk limit`);
          }, (e) => { disk.delete(id); console.error(`workspaces: ${id}: ${e.message}`); });
        }
        if (await busy(id)) used.set(id, now());
        else if (now() - used.get(id) >= idle) await halt(id);
      }).catch((e) => console.error(`workspaces: ${id}: ${e.message}`));
    }
  }

  // the runner of a running workspace, as a child process whose stdin and stdout are the connection
  async function attach(id, key) {
    if (!/^[0-9a-f]{64}$/.test(key || '')) throw fail(400, 'Not a request the manager takes: the key.');
    if (!(await there(id))?.running) throw fail(409, `The workspace ${id} is not running.`);
    const child = spawn('docker', ['exec', '-i', '--user', `${UID}:${UID}`, nameOf(id), '/bin/sh', '-c', BRIDGE], { stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdin.on('error', () => {});
    child.stdin.write(`${key}\n`);
    return child;
  }

  async function call(op, params = {}) {
    if (!Object.hasOwn(ops, op)) throw fail(400, 'Not a request the manager takes: the operation.');
    const [takes, fn] = ops[op];
    const extra = Object.keys(params).find((k) => !takes.includes(k));
    if (extra !== undefined) throw fail(400, `Not a request the manager takes: "${extra}".`);
    return fn(params);
  }

  return { call, attach, sweep };
}
