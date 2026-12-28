import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppBox } from '../app-box.js';
import { appOps } from '../app-ops.js';
import { managerAttach, managerClient } from '../manager-client.js';
import { VERSION as OPENCODE } from '../opencode-server.js';
import { createManager, listen } from '../workspace-manager.js';
import { createWorkspaces, running } from '../workspaces.js';

// `ps -e -o pid=,ppid=,stat=,args=` of a workspace where a terminal is open and nothing runs in it
const IDLE_PS = `      1     0 Ss /usr/bin/tini -- sh -c while :; do node /opt/homebot/agents/runner.js serve; sleep 1; done
      7     1 S  sh -c while :; do node /opt/homebot/agents/runner.js serve; sleep 1; done
      8     7 Sl node /opt/homebot/agents/runner.js serve
     20     8 Sl /usr/local/bin/node /opt/homebot/tmuxlab/server.js
     21    20 Ss+ tmux attach -t main~tl1
     22    20 S  git status
     28     1 Ss tmux new-session -d -s main
     30    28 Ss+ -bash
     50     0 Ss node /opt/homebot/agents/runner.js bridge
     60     0 Rs ps -e -o pid=,ppid=,stat=,args=
`;

const interfaces = () => ({ lo: [{ family: 'IPv4', address: '127.0.0.1', cidr: '127.0.0.1/8' }], wan: [{ family: 'IPv4', address: '203.0.113.7', cidr: '203.0.113.7/24' }] });

// a stand-in docker that keeps containers, networks and volumes
function fakeDocker() {
  const d = { containers: new Map(), networks: new Set(), volumes: new Map(), ran: [], quota: false, runtimes: 'runc runsc', processes: IDLE_PS, kb: 1000, fenceFails: false, addresses: interfaces };
  const ok = (out = '') => ({ code: 0, out }), no = (out) => ({ code: 1, out });
  d.exec = async (cmd, args) => {
    assert.equal(cmd, 'docker');
    d.ran.push(args);
    const [verb, sub] = args, last = args.at(-1);
    const value = (flag) => args[args.indexOf(flag) + 1];
    if (verb === 'info') return ok(`${d.runtimes}\n`);
    if (verb === 'network') { if (sub === 'inspect') return d.networks.has(last) ? ok() : no('not found'); if (sub === 'rm') d.networks.delete(last); else d.networks.add(last); return ok(); }
    if (verb === 'volume') {
      if (sub === 'inspect') return d.volumes.has(last) ? ok(args.includes('-f') ? `${d.volumes.get(last)}\n` : '') : no('No such volume');
      if (sub === 'rm') { d.volumes.delete(last); return ok(); }
      if (args.includes('--opt') && !d.quota) return no('quota size requested but no quota support');
      d.volumes.set(last, args.includes('homebot.disk=hard') ? 'hard' : 'soft'); return ok();
    }
    if (verb === 'image') return ok('sha256:image-1\n');
    if (verb === 'create') {
      const labels = Object.fromEntries(args.flatMap((a, i) => (a === '--label' ? [args[i + 1].split(/=(.*)/s).slice(0, 2)] : [])));
      d.containers.set(value('--name'), { running: false, labels, env: args.flatMap((a, i) => (a === '-e' ? [args[i + 1]] : [])), args });
      return ok();
    }
    if (verb === 'container' || verb === 'inspect') { const c = d.containers.get(last); return c ? ok(`${c.running}\t${JSON.stringify(c.labels)}\t${JSON.stringify(c.env)}\n`) : no('No such object'); }
    if (verb === 'start') { d.containers.get(last).running = !d.fenceFails; return ok(); }
    if (verb === 'stop') { d.containers.get(last).running = false; return ok(); }
    if (verb === 'rm') { for (const n of args.slice(2)) d.containers.delete(n); return ok(); }
    if (verb === 'exec' && args.includes('/proc/1/comm')) return d.containers.get(args.at(-3)).running ? ok('tini\n') : no('not running');
    if (verb === 'exec') return ok(d.processes);
    if (verb === 'run') return ok(`${d.kb}\t/home/homebot\n`);
    if (verb === 'ps') {
      const awake = args.includes('status=running');
      return ok([...d.containers.values()].filter((c) => !awake || c.running).map((c) => (awake ? `${c.labels['homebot.workspace-id']}\t${c.labels['homebot.group'] || ''}` : c.labels['homebot.workspace-id'])).join('\n'));
    }
    if (verb === 'logs') return ok('fence: no rules');
    return ok();
  };
  return d;
}

function setup(options = {}) {
  const docker = fakeDocker(), clock = { at: 1_000_000 }, stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
  const workspaces = createWorkspaces({ exec: docker.exec, stateDir, prefix: 't', dns: ['192.168.1.1'], interfaces: () => docker.addresses(), now: () => clock.at, wait: 0, poll: 1, ...options });
  return { docker, clock, workspaces, stateDir, call: workspaces.call };
}

test('a workspace is made held to its limits, with no host folder, no socket and only the fence’s capabilities', async () => {
  const { docker, call, stateDir } = setup();
  const made = await call('make', { id: 'ana' });
  assert.equal(made.state, 'asleep');
  assert.deepEqual(made.disk, { used: null, limit: 10 * 2 ** 30, hard: false, over: false });
  const { args, env } = docker.containers.get('t-ana');
  const line = args.join(' ');
  for (const flag of ['--runtime runsc', '--read-only', '--cap-drop ALL', '--security-opt no-new-privileges', '--memory 4096m', '--memory-swap 4096m', '--cpus 2', '--ulimit nproc=512:512', '--pids-limit 2048', '--network t-ana']) assert.ok(line.includes(flag), flag);
  assert.deepEqual(args.filter((a, i) => args[i - 1] === '-v'), ['t-ana:/home/homebot', `${stateDir}/t-resolv.conf:/etc/resolv.conf:ro`]);
  assert.deepEqual(args.filter((a, i) => args[i - 1] === '--cap-add'), ['NET_ADMIN', 'SETUID', 'SETGID', 'SETPCAP', 'NET_RAW']);
  assert.ok(!line.includes('docker.sock') && !line.includes('unconfined') && !line.includes('--privileged') && !line.includes('--publish'));
  assert.ok(env.includes('HOMEBOT_UID=1000') && env.includes('HOMEBOT_OPEN=192.168.1.1:53') && env.includes('HOMEBOT_LEGACY=1'));
  assert.ok(env.includes('HOMEBOT_SHUT=203.0.113.7 168.63.129.16'));
  assert.ok(!env.some((e) => e.startsWith('HOMEBOT_ONLY=')));
  assert.equal(fs.readFileSync(path.join(stateDir, 't-resolv.conf'), 'utf8'), 'nameserver 192.168.1.1\n');
});

test('under gVisor the process limit is the user’s, with room above it: at the container’s own, gVisor dies', async () => {
  const line = async (runtime, processes) => {
    const { docker, call } = setup({ runtime });
    await call('make', { id: 'ana', limits: { processes } });
    return docker.containers.get('t-ana').args.join(' ');
  };
  const small = await line('runsc', 300), large = await line('runsc', 4000), plain = await line('runc', 300);
  assert.ok(small.includes('--ulimit nproc=300:300') && small.includes('--pids-limit 2048'), small);
  assert.ok(large.includes('--ulimit nproc=4000:4000') && large.includes('--pids-limit 5024'), large);
  assert.ok(plain.includes('--pids-limit 300') && !plain.includes('--ulimit'), plain);
});

test('make is idempotent; a change replaces the container and keeps the files', async () => {
  const { docker, call } = setup();
  await call('make', { id: 'ana' });
  await call('start', { id: 'ana' });
  const creates = () => docker.ran.filter((a) => a[0] === 'create').length;
  await call('make', { id: 'ana' });
  assert.equal(creates(), 1);
  const changed = await call('make', { id: 'ana', only: ['1.1.1.1', '140.82.112.0/20'], allow: [{ address: '192.168.1.20', port: 8123 }], limits: { memoryMb: 512 } });
  assert.equal(creates(), 2);
  assert.equal(changed.state, 'running', 'what was running runs again, behind the new rules');
  const { env } = docker.containers.get('t-ana');
  assert.ok(env.includes('HOMEBOT_ONLY=1.1.1.1 140.82.112.0/20') && env.includes('HOMEBOT_OPEN=192.168.1.1:53 192.168.1.20:8123'));
  assert.equal(docker.volumes.size, 1);
  assert.ok(!docker.ran.some((a) => a[0] === 'volume' && a[1] === 'rm'));
  await call('make', { id: 'ana', only: [] });
  assert.ok(docker.containers.get('t-ana').env.includes('HOMEBOT_ONLY='), 'an empty list shuts the internet');
});

test('a new public address of the machine stops a workspace, and the next start makes its fence again', async () => {
  const { docker, call, workspaces } = setup();
  await call('make', { id: 'ana' });
  await call('start', { id: 'ana' });
  docker.addresses = () => ({ wan: [{ family: 'IPv4', address: '198.51.100.9', cidr: '198.51.100.9/24' }] });
  await workspaces.sweep();
  assert.equal(docker.containers.get('t-ana').running, false);
  await call('start', { id: 'ana' });
  assert.ok(docker.containers.get('t-ana').env.includes('HOMEBOT_SHUT=198.51.100.9 168.63.129.16'));
});

test('sleeps when unused and nothing runs; wakes on use; a restarted manager counts anew', async () => {
  const { docker, clock, call, workspaces, stateDir } = setup();
  await call('make', { id: 'ana' });
  await call('start', { id: 'ana' });
  docker.processes = `${IDLE_PS}40 30 S sleep 600\n`;
  clock.at += 31 * 60_000;
  await workspaces.sweep();
  assert.equal(docker.containers.get('t-ana').running, true, 'something runs in it');
  assert.equal((await call('sleep', { id: 'ana' })).slept, false);
  docker.processes = IDLE_PS;
  const restarted = createWorkspaces({ exec: docker.exec, stateDir, prefix: 't', dns: ['192.168.1.1'], interfaces, now: () => clock.at });
  await restarted.sweep();
  assert.equal(docker.containers.get('t-ana').running, true, 'the half hour counts from the restart');
  clock.at += 31 * 60_000;
  await restarted.sweep();
  assert.equal(docker.containers.get('t-ana').running, false);
  assert.equal((await restarted.call('start', { id: 'ana' })).state, 'running');
});

test('a soft disk limit refuses new work when over; a hard one is asked for first', async () => {
  const { docker, call } = setup();
  await call('make', { id: 'ana', limits: { diskGb: 1 } });
  docker.kb = 2 * 1024 * 1024;
  await assert.rejects(call('start', { id: 'ana', work: true }), (e) => e.status === 507);
  assert.equal((await call('start', { id: 'ana' })).disk.over, true, 'it still starts, to be cleared out');
  docker.quota = true;
  assert.equal((await call('make', { id: 'bo' })).disk.hard, true);
  assert.ok(docker.ran.some((a) => a.includes('size=10240m')));
});

test('remove keeps the files unless told otherwise', async () => {
  const { docker, call } = setup();
  await call('make', { id: 'ana' });
  await call('remove', { id: 'ana' });
  assert.deepEqual([docker.containers.size, docker.networks.size, docker.volumes.size], [0, 0, 1]);
  assert.equal(await call('status', { id: 'ana' }), null);
  await call('remove', { id: 'ana', data: true });
  assert.equal(docker.volumes.size, 0);
});

test('no workspace starts without its runtime, or before its fence is up', async () => {
  const none = setup();
  none.docker.runtimes = 'runc';
  await assert.rejects(none.call('make', { id: 'ana' }), (e) => e.status === 503 && /runsc/.test(e.message));
  assert.equal(none.docker.containers.size, 0);
  const broken = setup();
  await broken.call('make', { id: 'ana' });
  broken.docker.fenceFails = true;
  await assert.rejects(broken.call('start', { id: 'ana' }), (e) => e.status === 502 && /fence: no rules/.test(e.message));
});

test('the manager refuses anything outside its set', async () => {
  const { docker, call, workspaces } = setup();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apps-'));
  const apps = appOps({ dir, prefix: 't', exec: docker.exec, interfaces, ask: '' });
  const refused = [
    call('exec', { id: 'ana' }), call('__proto__', {}), call('constructor', {}),
    ...['../x', 'A', '-a', 'a b', '', undefined, ['a']].map((id) => call('make', { id })),
    call('make', { id: 'ana', image: 'alpine' }), call('make', { id: 'ana', mounts: ['/:/h'] }), call('start', { id: 'ana', args: ['--privileged'] }),
    call('make', { id: 'ana', limits: { memoryMb: 1e9 } }), call('make', { id: 'ana', limits: { cpus: '2' } }), call('make', { id: 'ana', limits: { runtime: 1 } }),
    call('make', { id: 'ana', only: ['github.com'] }), call('make', { id: 'ana', only: ['1.2.3.4 -j ACCEPT'] }), call('make', { id: 'ana', only: ['1.2.3.0/33'] }),
    ...['127.0.0.1', '10.215.0.2', '10.213.0.2'].map((address) => call('make', { id: 'ana', allow: [{ address, port: 80 }] })),
    apps('shell', {}), apps('run', { id: 'todo', slot: 'live', image: 'alpine' }), apps('run', { id: 'todo', slot: 'other' }), apps('run', { id: '../..', slot: 'live' }),
    apps('run', { id: 'todo', slot: 'test', hash: '../../..' }), apps('install', { id: 'todo', hash: '0'.repeat(16), tool: 'sh' }),
    apps('signal', { id: 'todo', action: 'exec' }), apps('remove', { id: 'todo', slots: ['../x'] }), apps('logs', { id: 'todo', slot: 'constructor' }),
  ];
  for (const [i, asked] of refused.entries()) await assert.rejects(asked, (e) => e.status === 400, `request ${i}`);
  assert.ok(!docker.ran.some((a) => ['create', 'run', 'exec', 'start'].includes(a[0])), 'Docker was asked for nothing');
  // a link in an app's folder would mount whatever it points to
  fs.mkdirSync(path.join(dir, 'todo', 'versions'), { recursive: true });
  fs.symlinkSync('/etc', path.join(dir, 'todo', 'versions', '1'));
  await assert.rejects(apps('run', { id: 'todo', slot: 'live', version: 1 }), (e) => /is a link/.test(e.message));
  assert.ok(!docker.ran.some((a) => a[0] === 'run'));
  await workspaces.sweep();
});

test('over the socket: its own user only, the same answers, the same refusals', async (t) => {
  const { docker, workspaces, stateDir } = setup();
  const socket = path.join(stateDir, 'm.sock');
  const server = createManager({ apps: appOps({ dir: stateDir, prefix: 't', exec: docker.exec, ask: '' }), workspaces });
  await listen(server, socket);
  t.after(() => server.close());
  assert.equal(fs.statSync(socket).mode & 0o777, 0o600);
  await assert.rejects(listen(createManager({ workspaces, apps: null }), socket), /already answers/);
  const ask = managerClient(socket);
  assert.equal((await ask('workspace.make', { id: 'ana' })).state, 'asleep');
  assert.equal((await ask('app.state', { id: 'todo', slot: 'live' })).code, 1);
  for (const op of ['workspace.exec', 'docker.run', 'workspace', 'app.run.x']) await assert.rejects(ask(op, {}), (e) => e.status === 400, op);
  await assert.rejects(ask('workspace.make', { id: 'ana', image: 'x' }), (e) => e.status === 400);
  // the app platform, given no stand-in docker, asks the manager
  const before = process.env.HOMEBOT_MANAGER_SOCKET;
  process.env.HOMEBOT_MANAGER_SOCKET = socket;
  t.after(() => { if (before === undefined) delete process.env.HOMEBOT_MANAGER_SOCKET; else process.env.HOMEBOT_MANAGER_SOCKET = before; });
  const box = createAppBox({ dir: path.join(stateDir, 'webapps'), prefix: 't' });
  docker.ran.length = 0;
  await box.test({ id: 'todo', files: { 'main.py': 'x = 1\n' } }).catch(() => {});
  assert.ok(docker.ran.some((a) => a[0] === 'build'), 'the app image is built by the manager');
  await assert.rejects(managerClient(path.join(stateDir, 'none'))('workspace.status'), (e) => e.status === 503 && /homebot-workspaces/.test(e.message));
});

test('a runner is reached through the manager: docker exec as the workspace’s user, the key on stdin only', async (t) => {
  const ran = [];
  const { docker, workspaces, stateDir } = setup({ spawn: (cmd, args, options) => { ran.push(args); return spawn('cat', [], options); } });
  const socket = path.join(stateDir, 'a.sock'), key = 'a'.repeat(64);
  const server = createManager({ apps: null, workspaces });
  await listen(server, socket);
  t.after(() => server.close());
  await workspaces.call('make', { id: 'ana' });
  const attach = managerAttach(socket);
  await assert.rejects(attach('ana', key), { status: 409 }, 'asleep');
  await workspaces.call('start', { id: 'ana' });
  await assert.rejects(attach('ana', 'x; rm -rf /'.padEnd(64, ' ')), { status: 400 });
  await assert.rejects(attach('../ana', key), { status: 400 });
  const stream = await attach('ana', key);
  let got = '';
  await new Promise((ok) => { stream.setEncoding('utf8').on('data', (d) => { if ((got += d).endsWith('hello\n')) ok(); }); stream.write('hello\n'); });
  assert.equal(got, `${key}\nhello\n`);
  stream.destroy();
  assert.deepEqual(ran[0].slice(0, 5), ['exec', '-i', '--user', '1000:1000', 't-ana']);
  assert.doesNotMatch(JSON.stringify([ran, docker.ran]), new RegExp(key));
});

test('the workspace image carries the versions Homebot pins', () => {
  const file = fs.readFileSync(new URL('../../workspaces/Dockerfile', import.meta.url), 'utf8');
  assert.match(file, new RegExp(`^ARG OPENCODE=${OPENCODE.replaceAll('.', '\\.')}$`, 'm'));
  const sdk = JSON.parse(fs.readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')).packages['node_modules/@anthropic-ai/claude-agent-sdk'];
  assert.ok(sdk, 'the chats’ SDK');
  assert.match(file, /^ARG CLAUDE_CODE=\d+\.\d+\.\d+$/m);
  assert.match(file, /^ARG CODEX=\d+\.\d+\.\d+$/m);
});

test('the workspace image has every module of Homebot’s that the runner reaches', () => {
  const copied = fs.readFileSync(new URL('../../workspaces/Dockerfile', import.meta.url), 'utf8').match(/^COPY --from=agents runner\.js .*$/m)[0].split(' ').slice(2, -1);
  const seen = new Set(), queue = ['runner.js'];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    assert.ok(copied.includes(file), `${file} is not in the workspace image`);
    const source = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const [, name] of source.matchAll(/(?:^import [^'\n]*?from |^import |await import\()'\.\/([\w.-]+)'/gm)) queue.push(name);
    for (const [, name] of source.matchAll(/new URL\('\.\/([\w.-]+\.json)', import\.meta\.url\)/g)) assert.ok(copied.includes(name), name);
  }
});

test('what counts as something running in a workspace', () => {
  assert.equal(running(IDLE_PS), false, 'an idle terminal, one being watched and a list being asked for do not');
  for (const [what, line] of [['a program in a terminal', '40 30 S+ claude'], ['one in place of the shell', '40 28 S+ vim notes'], ['a script of shell builtins', '40 28 S+ bash loop.sh'],
    ['a shell that is busy', '40 28 R+ -bash'], ['one left behind', '40 1 S node server.js'], ['a `!` command', '40 8 S bash -c sleep 9'], ['a job in the background of an idle shell', '40 30 S sleep 99']]) {
    assert.equal(running(`${IDLE_PS}${line}\n`), true, what);
  }
  assert.equal(running(''), true, 'what cannot be read counts as busy');
});

test('usage adds every workspace up, and says nothing about whose', async () => {
  const { docker, workspaces } = setup();
  await workspaces.call('make', { id: 'a' });
  await workspaces.call('start', { id: 'a', work: true });
  await workspaces.call('make', { id: 'b' });
  const exec = docker.exec;
  const stats = createWorkspaces({ prefix: 't', interfaces, exec: async (cmd, args) => (args[0] === 'stats' ? { code: 0, out: 't-a\t1.5MiB / 4GiB\nsomething-else\t9GiB / 16GiB\n' } : exec(cmd, args)) });
  assert.deepEqual(await stats.call('usage'), { running: 1, asleep: 1, memoryBytes: 1.5 * 1024 ** 2, diskBytes: 0 });
});

test('waking one over the limit puts an idle one to sleep first, else it waits in line and says so', async () => {
  const { docker, clock, call } = setup({ awakeMost: 2, awakeTeam: 1, available: () => 2 ** 33, roomWait: 30, retry: 5 });
  for (const [id, group] of [['red1', 'red'], ['red2', 'red'], ['ana', ''], ['bob', '']]) await call('make', { id, ...(group ? { group } : {}) });
  const up = (id) => docker.containers.get(`t-${id}`).running;
  await call('start', { id: 'red1' });
  await call('start', { id: 'ana' });
  docker.processes = `${IDLE_PS}     99     1 S  sleep 600\n`; // busy: nothing is put to sleep
  await assert.rejects(call('start', { id: 'bob' }), (e) => e.status === 429 && /limit of 2 awake workspaces/.test(e.message));
  docker.processes = IDLE_PS;
  clock.at += 120_000;
  await call('start', { id: 'bob' }); // the longest unused goes
  assert.deepEqual([up('red1'), up('ana'), up('bob')], [false, true, true]);
  clock.at += 120_000;
  await call('start', { id: 'red1' });
  clock.at += 120_000;
  await call('start', { id: 'red2' }); // a team has one: its own idle one makes way
  assert.deepEqual([up('red1'), up('red2')], [false, true]);
});

test('without memory for it, a workspace is not woken', async () => {
  const { call } = setup({ available: () => 0, roomWait: 20, retry: 5 });
  await call('make', { id: 'ana' });
  await assert.rejects(call('start', { id: 'ana' }), (e) => e.status === 429);
});

test('two who wake the same workspace at once both get it', async () => {
  const { docker, call } = setup({ available: () => 2 ** 33 });
  await call('make', { id: 'ana' });
  await Promise.all([call('start', { id: 'ana' }), call('start', { id: 'ana' })]);
  assert.equal(docker.containers.get('t-ana').running, true);
});

test('what runs as root, or for the manager, is never looked up in the workspace user’s folders', async () => {
  const fence = fs.readFileSync(new URL('../../apps-runtime/fence.sh', import.meta.url), 'utf8');
  const fixed = fence.indexOf('\nPATH=/usr/sbin:/usr/bin:/sbin:/bin\n');
  assert.ok(fixed > 0 && fixed < fence.indexOf('"$ipt"'), 'the fence sets its own PATH before it runs anything');
  assert.match(fence, /^exec setpriv [\s\S]*-- \/usr\/bin\/env PATH="\$user_path" \/usr\/bin\/tini /m, 'the user’s PATH comes back only once root is gone');
  const { docker, call, workspaces } = setup();
  await call('make', { id: 'ana' });
  await call('start', { id: 'ana', work: true });
  await workspaces.sweep();
  for (const args of docker.ran.filter((a) => a[0] === 'exec')) assert.match(args[args.indexOf('t-ana') + 1], /^\/bin\//, args.join(' '));
  const du = docker.ran.find((a) => a[0] === 'run').join(' ');
  for (const flag of ['--entrypoint /usr/bin/du', '--runtime runsc', '--memory 512m', '--cpus 1', '--pids-limit 32', '--network none']) assert.ok(du.includes(flag), flag);
});

test('a process list that cannot be real counts as busy', () => {
  assert.equal(running(`${IDLE_PS}      1     1 S  sleep 1\n`), true);
  assert.equal(running('      1     1 Ss /usr/bin/tini\n'), true, 'a process that is its own parent');
  assert.equal(running(IDLE_PS.repeat(3000)), true, 'more lines than a workspace can have');
});

test('at a team’s limit only that team’s workspaces make room', async () => {
  const { docker, clock, call } = setup({ awakeMost: 9, awakeTeam: 1, available: () => 2 ** 33, roomWait: 30, retry: 5 });
  for (const [id, group] of [['ana', ''], ['red1', 'red'], ['red2', 'red']]) await call('make', { id, ...(group ? { group } : {}) });
  await call('start', { id: 'ana' });
  clock.at += 60_000;
  await call('start', { id: 'red1' });
  clock.at += 120_000;
  await call('start', { id: 'red2' });
  assert.deepEqual(['ana', 'red1', 'red2'].map((id) => docker.containers.get(`t-${id}`).running), [true, false, true]);
});

test('asked to wake one that is already starting, it waits with it, and the limit counts it', async () => {
  const { docker, call } = setup({ awakeMost: 1, available: () => 2 ** 33, roomWait: 20, retry: 5 });
  await call('make', { id: 'ana' });
  await call('make', { id: 'bo' });
  const exec = docker.exec;
  let launched, go;
  const starting = new Promise((ok) => { launched = ok; }), held = new Promise((ok) => { go = ok; });
  docker.exec = async (cmd, args) => { if (args[0] === 'start' && args[1] === 't-ana') { launched(); await held; } return exec(cmd, args); };
  const slow = createWorkspaces({ exec: (...a) => docker.exec(...a), stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ws-')), prefix: 't', dns: ['192.168.1.1'], interfaces, awakeMost: 1, available: () => 2 ** 33, roomWait: 20, retry: 5, poll: 1 });
  const first = slow.call('start', { id: 'ana' });
  await starting;
  const second = slow.call('start', { id: 'ana' });
  await assert.rejects(slow.call('start', { id: 'bo' }), (e) => e.status === 429);
  go();
  assert.deepEqual((await Promise.all([first, second])).map((w) => w.state), ['running', 'running']);
});

test('a size that cannot be measured refuses new work, and does not keep an unused workspace awake', async () => {
  const { docker, clock, call, workspaces } = setup();
  await call('make', { id: 'ana' });
  await call('start', { id: 'ana', work: true });
  const exec = docker.exec;
  docker.exec = async (cmd, args) => (args[0] === 'run' ? { code: 1, out: 'timed out' } : exec(cmd, args));
  const failing = createWorkspaces({ exec: (...a) => docker.exec(...a), stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ws-')), prefix: 't', dns: ['192.168.1.1'], interfaces, now: () => clock.at });
  await failing.sweep();
  clock.at += 31 * 60_000;
  await failing.sweep();
  assert.equal(docker.containers.get('t-ana').running, false);
  await assert.rejects(failing.call('start', { id: 'ana', work: true }), (e) => e.status === 502);
  assert.equal((await workspaces.call('status', { id: 'ana' })).state, 'asleep');
});
