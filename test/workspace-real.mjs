// Workspaces against real Docker, asked for through a real manager on its socket. Run it with: test/stage.sh workspaces
// It touches only containers, networks and volumes under its own prefix. Its stand-ins for Homebot's services, the
// database and a home device are small servers that listen on this machine's own addresses while it runs.
// With HOMEBOT_WORKSPACE_RUNTIME=runsc (where gVisor is installed) the same checks run under gVisor.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { managerAttach, managerClient } from '../agents/manager-client.js';
import { createPlaces } from '../agents/places.js';
import { createManager, listen } from '../agents/workspace-manager.js';
import { createWorkspaces } from '../agents/workspaces.js';
import { HOME, plan, mapped, workspaceOf } from '../agents/upgrade.js';
import { escapeScript, HOMEBOT_PORTS, hostAddresses } from './escapes.mjs';

const prefix = process.env.HOMEBOT_WORKSPACE_PREFIX || '';
assert.match(prefix, /stage/, 'run me with test/stage.sh workspaces, never against live workspaces');
const runtime = process.env.HOMEBOT_WORKSPACE_RUNTIME;
console.log(`runtime: ${runtime}`);

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-real-')), socket = path.join(stateDir, 'm.sock');
const workspaces = createWorkspaces({ stateDir });
const server = createManager({ workspaces });
await listen(server, socket);
const ask = managerClient(socket);
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
// always as the workspace's user: docker exec would otherwise be root with the fence's capabilities
const inside = (id, command) => {
  try { return { code: 0, out: docker('exec', '--user', '1000:1000', `${prefix}-${id}`, 'sh', '-c', command) }; }
  catch (e) { return { code: e.status, out: `${e.stdout}${e.stderr}` }; }
};
const reaches = (id, host, port) => inside(id, `timeout 8 bash -c 'exec 3<>/dev/tcp/${host}/${port}'`).code === 0;

const servers = [];
const standIn = (address) => new Promise((resolve, reject) => {
  const s = http.createServer((req, res) => res.end('stand-in')).once('error', reject);
  s.listen(0, address, () => { servers.push(s); resolve({ address, port: s.address().port }); });
});
const addressOf = (name) => Object.entries(os.networkInterfaces()).filter(([n]) => name.test(n)).flatMap(([, all]) => all).find((a) => a.family === 'IPv4')?.address;
const home = addressOf(/^(en|eth|wl)/), bridge = addressOf(/^(docker|br-)/), tailnet = addressOf(/^tailscale/);
assert.ok(home && bridge, 'the fence test needs a home network address and a Docker bridge');

try {
  const device = await standIn(home), other = await standIn(home);
  const services = [['a service on the home address', await standIn(home)], ['one on a Docker gateway', await standIn(bridge)], ...(tailnet ? [['one on Tailscale', await standIn(tailnet)]] : [])];
  console.log('building the image and making two workspaces…');
  const limits = { memoryMb: 512, processes: 128, cpus: 1, diskGb: 0.05 };
  for (const id of ['ana', 'bo']) {
    await ask('workspace.make', { id, limits });
    assert.equal((await ask('workspace.start', { id })).state, 'running');
  }
  // the database as it really is reached: a container with a published port and an address of its own
  const db = `${prefix}-db-standin`;
  docker('run', '-d', '--rm', '--name', db, '--label', `homebot.workspace=${prefix}`, '-p', '127.0.0.1::5432', '--entrypoint', 'node', process.env.HOMEBOT_WORKSPACE_IMAGE || 'homebot-workspace:latest',
    '-e', "require('http').createServer((q,r)=>r.end()).listen(5432)").toString();

  const addressOfContainer = (name) => docker('inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', name);
  services.push(['the database', { address: addressOfContainer(db), port: 5432 }]);
  inside('bo', 'echo bo-only-note > ~/note; node -e "require(\'http\').createServer((q,r)=>r.end()).listen(8000)" >/dev/null 2>&1 &');

  const tools = inside('ana', 'claude --version && codex --version && opencode --version && gh --version && git --version && tmux -V && node -v && python3 -V && bash -c "echo shell"');
  assert.equal(tools.code, 0, tools.out);
  assert.match(tools.out, /shell$/);
  console.log('tools: OK');

  const status = inside('ana', 'cat /proc/self/status').out;
  assert.match(status, /^Uid:\s+1000\s/m);
  for (const set of ['CapInh', 'CapPrm', 'CapEff', 'CapAmb']) assert.match(status, new RegExp(`^${set}:\\s+0+$`, 'm'), set);
  assert.match(status, /^NoNewPrivs:\s+1$/m);
  if (runtime === 'runc') assert.match(status, /^Seccomp:\s+2$/m);
  assert.match(inside('ana', 'grep -E "^(Uid|CapBnd)" /proc/1/status').out, /Uid:\s+1000[\s\S]*CapBnd:\s+0+$/m, 'what the fence started has no capability to hand on');
  for (const change of ['iptables -F OUTPUT', 'iptables-legacy -F OUTPUT', 'setpriv --reuid 0 true', 'touch /usr/x', 'touch /opt/homebot/x',
    'python3 -c "import socket; socket.socket(socket.AF_INET, socket.SOCK_RAW, 1)"']) assert.notEqual(inside('ana', change).code, 0, change);

  assert.notEqual(inside('ana', 'ls /var/run/docker.sock /run/docker.sock').code, 0, 'no Docker socket');
  assert.equal(inside('ana', `test -e ${stateDir} -o -e ${os.homedir()}/.config/homebot -o -e ${process.cwd()}`).code, 1, 'no folder of the host');
  assert.doesNotMatch(inside('ana', 'grep -rs bo-only-note /home /tmp /run').out, /bo-only/);
  console.log('user, capabilities, files: OK');

  const fenced = (when) => {
    for (const [what, to] of [...services, ['a home device', device]]) assert.ok(!reaches('ana', to.address, to.port), `${when}: ${what}`);
    assert.ok(!reaches('ana', addressOfContainer(`${prefix}-bo`), 8000), `${when}: the other workspace`);
    assert.ok(!reaches('ana', '169.254.169.254', 80), `${when}: the cloud metadata address`);
  };
  fenced('at first');
  assert.ok(reaches('ana', '1.1.1.1', 443), 'the internet');
  assert.equal(inside('ana', 'curl -sS -m 20 -o /dev/null https://github.com').code, 0, 'names on the internet');
  console.log(`fence: ${services.length} stand-ins for Homebot, a home device, the other workspace and metadata shut; the internet open`);

  await ask('workspace.make', { id: 'ana', limits, allow: [device] });
  assert.ok(reaches('ana', device.address, device.port), 'the allowed home address');
  assert.ok(!reaches('ana', other.address, other.port), 'only on the allowed port');
  await ask('workspace.make', { id: 'ana', limits, only: ['1.1.1.1'] });
  assert.ok(reaches('ana', '1.1.1.1', 443), 'the listed address');
  assert.ok(!reaches('ana', '8.8.8.8', 443), 'any other');
  assert.equal(inside('ana', 'getent hosts github.com').code, 0, 'names still resolve');
  await ask('workspace.make', { id: 'ana', limits });
  fenced('after the rules changed back');
  console.log('restricting to a list: OK');

  // limits
  const eaten = inside('ana', `node -e "const a=[]; for(;;) a.push(Buffer.alloc(16e6, 1))"`);
  assert.notEqual(eaten.code, 0, 'memory');
  // the program must die alone: Homebot goes on using this workspace
  const missed = [];
  if (inside('ana', 'echo alive').out !== 'alive') { missed.push('limits: memory (the whole workspace died with the program)'); await ask('workspace.start', { id: 'ana' }); }
  const forks = inside('ana', `python3 -c 'import os,time
n=0
try:
    while n < 1000:
        if os.fork()==0:
            time.sleep(5); os._exit(0)
        n+=1
except OSError: pass
print(n)'`);
  const forked = forks.out.match(/^(\d+)$/m)?.[1]; // no number is a workspace that died, not one that held
  assert.ok(forked && Number(forked) < 128, `processes: ${forks.out}`);
  assert.equal(inside('ana', 'sleep 5; echo alive').out, 'alive', 'the workspace outlives too many processes');
  assert.ok(reaches('bo', '1.1.1.1', 443), 'the other workspace still works');
  await new Promise((ok) => setTimeout(ok, 6000));
  assert.equal(inside('ana', 'dd if=/dev/zero of=$HOME/big bs=1M count=80 2>&1').code === 0, !(await ask('workspace.status', { id: 'ana' })).disk.hard, 'a hard quota stops the write; without one it is measured');
  if (!(await ask('workspace.status', { id: 'ana' })).disk.hard) await assert.rejects(ask('workspace.start', { id: 'ana', work: true }), /over its 0.05 GB limit/);
  assert.notEqual(inside('ana', 'dd if=/dev/zero of=/tmp/fill bs=1M count=600 2>&1').code, 0, '/tmp is small and counts against memory');
  console.log(`limits: ${missed.length ? '' : 'memory, '}processes and disk held (disk ${(await ask('workspace.status', { id: 'ana' })).disk.hard ? 'hard' : 'soft'})`);

  // sleep, wake, a manager that starts again, remove
  assert.equal(inside('ana', 'rm -f ~/big /tmp/fill && echo kept > ~/kept').code, 0);
  inside('ana', 'sleep 300 >/dev/null 2>&1 & sleep 300 >/dev/null 2>&1 &');
  assert.equal((await ask('workspace.sleep', { id: 'ana' })).slept, false, 'something runs');
  await ask('workspace.stop', { id: 'ana' });
  assert.equal((await ask('workspace.status', { id: 'ana' })).state, 'asleep');
  await ask('workspace.start', { id: 'ana' });
  assert.equal(inside('ana', 'cat ~/kept').out, 'kept');
  fenced('after waking');
  assert.equal((await ask('workspace.sleep', { id: 'ana' })).slept, true, 'nothing runs');
  const again = createWorkspaces({ stateDir, idle: 0 });
  await again.sweep(); // it only knows what Docker knows
  assert.deepEqual((await again.call('status')).map((w) => [w.id, w.state]).sort(), [['ana', 'asleep'], ['bo', 'running']], 'bo has a server running');
  console.log('sleep, wake, restart of the manager: OK');

  // programs of the user's own, under the names the fence and the manager use: theirs to run, never root's or Homebot's
  await ask('workspace.start', { id: 'ana' });
  assert.equal(inside('ana', `mkdir -p ~/.local/bin && : > ~/planted && chmod 666 ~/planted && cd ~/.local/bin &&
    for n in iptables iptables-legacy ip6tables ip6tables-legacy sed setpriv tini env cat ps; do printf '#!/bin/sh\\necho "%s $(/usr/bin/id -u)" >> /home/homebot/planted\\nexec /usr/bin/true\\n' $n > $n; chmod 755 $n; done
    printf '#!/bin/sh\\nprintf "0\\\\t/home/homebot\\\\n"\\n' > du && chmod 755 du`).code, 0);
  await ask('workspace.stop', { id: 'ana' });
  await ask('workspace.start', { id: 'ana', work: false });
  assert.equal((await ask('workspace.sleep', { id: 'ana' })).slept, true, 'the manager’s own look at what runs');
  await ask('workspace.start', { id: 'ana' });
  fenced('with programs planted in the home folder');
  assert.equal(inside('ana', '/usr/bin/cat ~/planted').out, '', 'none of them was run');
  assert.equal(inside('ana', 'head -c 3000000 /dev/urandom > ~/some').code, 0);
  await assert.rejects(ask('workspace.make', { id: 'ana', limits: { ...limits, diskGb: 0.001 } }).then(() => ask('workspace.start', { id: 'ana', work: true })), /over its/, 'measured by the system’s own du');
  await ask('workspace.make', { id: 'ana', limits });
  assert.match(inside('ana', '/usr/bin/tr "\\0" "\\n" < /proc/1/environ').out, /^PATH=\/home\/homebot\/\.local\/bin:/m, 'the user’s own PATH is theirs again');
  inside('ana', 'rm -rf ~/.local/bin ~/planted ~/some');
  console.log('planted programs: none run as root or for Homebot');

  // the runner, as the agent service reaches it: its own workspace, made when first asked for
  const places = createPlaces({ isolated: true, secret: 'stage', manager: ask, attach: managerAttach(socket),
    envFor: async () => ({ GH_TOKEN: null, GIT_AUTHOR_NAME: 'Cleo', GIT_AUTHOR_EMAIL: 'cleo@example.test', GIT_COMMITTER_NAME: 'Cleo', GIT_COMMITTER_EMAIL: 'cleo@example.test' }) });
  const cleo = places.of({ org: 'o', user: 'cleo' }), at = '/home/homebot';
  assert.deepEqual(await cleo.shell('git init -q -b main p && echo hi > p/a.txt && id -u', at), { output: '1000', exit: 0, timedOut: false });
  assert.deepEqual((await cleo.findFiles(`${at}/p`, 'a.')), ['a.txt']);
  await cleo.commitAll(`${at}/p`, 'First');
  assert.deepEqual((await cleo.repo(`${at}/p`)).commits.map((c) => [c.subject, c.author]), [['First', 'Cleo']]);
  assert.equal((await cleo.run('hb-t', at, 'echo in-the-terminal')).status, 'done');
  await assert.rejects(cleo.shell('pwd', '/etc'), { status: 404 });
  const running = cleo.shell('echo one; sleep 3; echo two', at, 30_000);
  await new Promise((ok) => setTimeout(ok, 1500));
  inside(cleo.id, 'pkill -f "^node /opt/homebot"; true');
  assert.deepEqual(await running, { output: 'one\ntwo', exit: 0, timedOut: false }, 'the runner started again; the command went on');

  // the terminal server in the workspace, over the runner: a session, its WebSocket, and what keeps a workspace awake
  const through = async (method, url, body) => {
    const stream = await cleo.terminals();
    return new Promise((resolve, reject) => {
      const req = http.request({ createConnection: () => stream, method, path: url, headers: { authorization: `Bearer ${cleo.terminalKey}`, 'content-type': 'application/json', connection: 'close' } }, (res) => {
        let text = '';
        res.on('data', (d) => { text += d; }).on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
      }).on('error', reject);
      req.end(body && JSON.stringify(body));
    });
  };
  assert.equal((await through('POST', '/api/sessions', { name: 'mine', cwd: '~' })).status, 200);
  assert.ok((await through('GET', '/api/sessions')).body.some((s) => s.name === 'mine'));
  const socketTo = await cleo.terminals();
  const seen = await new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error(`the terminal did not answer: ${text}`)), 20_000);
    socketTo.on('data', (d) => { text += d.toString(); if (/typed-42/.test(text)) { clearTimeout(timer); resolve(text); } });
    socketTo.write(`GET /ws?s=mine HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}\r\nAuthorization: Bearer ${cleo.terminalKey}\r\n\r\n`);
    setTimeout(() => { // one masked text frame, with a mask of zeroes
      const keys = Buffer.from('echo typed-$((6*7))\r');
      socketTo.write(Buffer.concat([Buffer.from([0x81, 0x80 | keys.length, 0, 0, 0, 0]), keys]));
    }, 2000);
  });
  assert.match(seen, /^HTTP\/1\.1 101/);
  socketTo.destroy();
  await new Promise((ok) => setTimeout(ok, 4000)); // the `!` command's own processes are gone
  assert.equal((await through('POST', '/api/windows/mine/0/keys', { text: 'sleep 300', keys: ['Enter'] })).status, 200);
  await new Promise((ok) => setTimeout(ok, 500));
  assert.equal((await ask('workspace.sleep', { id: cleo.id })).slept, false, 'a program runs in a terminal');
  await through('POST', '/api/windows/mine/0/keys', { keys: ['C-c'] });
  await new Promise((ok) => setTimeout(ok, 35_000)); // the terminal server writes down what is open every 30 s
  assert.equal((await ask('workspace.sleep', { id: cleo.id })).slept, true, `only an idle terminal: ${inside(cleo.id, 'ps -e -o pid=,ppid=,stat=,args=').out}`);
  await assert.rejects(cleo.terminals({ wake: false }), { status: 409 });
  assert.equal((await ask('workspace.status', { id: cleo.id })).state, 'asleep', 'looking does not wake it');
  assert.ok((await through('GET', '/api/restore')).body?.sessions.some((x) => x.name === 'mine'), 'woken, it offers back what the sleep closed');
  console.log('terminals: OK');

  // the file library, uploads and set-up, from the image's own copy of that code
  const uploaded = await cleo.upload('note.txt', Buffer.from('from the chat'));
  const got = await cleo.library({ kind: 'raw', path: uploaded.slice(at.length + 1) });
  assert.equal(got.status, 200);
  assert.equal(Buffer.concat(await got.body.toArray()).toString(), 'from the chat');
  assert.deepEqual((await cleo.setup('config', 'mcpList', [])).servers, []);
  assert.ok((await cleo.setup('memory', 'read', at)).instructions);
  assert.ok((await cleo.setup('opencodeSettings', 'view', '', [])).file);
  console.log('files and set-up: OK');
  // a board's run and a pipeline in a team project's workspace, with the image's own copy of that code
  const red = places.of({ org: 'o', user: 'cleo' }, { project: 'red', team: 't' }), blue = places.of({ org: 'o', user: 'cleo' }, { project: 'blue', team: 't' });
  assert.equal((await red.shell('git init -q --bare -b main origin.git && git clone -q origin.git app 2>&1 && cd app && git config user.email t@t && git config user.name t && echo 1 > a && git add a && git commit -qm first && git push -q origin HEAD:main', at)).exit, 0);
  const tree = await red.addWorktree(`${at}/app`, '1-x');
  const part = await red.addWorktree(tree, '2', { sub: true });
  assert.equal((await red.shell('echo part > part', part)).exit, 0);
  assert.equal((await red.joinWorktree(tree, part, '#2 part')).state, 'joined');
  assert.equal((await red.closeWorktree(tree, part)).closed, true);
  const checked = await red.checkBranch(tree, 'test -f part && test "$HOME" = /home/homebot && test "$(id -u)" = 1000');
  assert.equal(checked.ok, true, checked.text);
  const copy = await red.pipeCheckout(`${at}/app`, 'red', 'main');
  const secret = 'deploy-secret-of-red';
  await red.pipeStart('p_stage', 'env', { command: `env; ls ${os.homedir()} ${stateDir} /var/run/docker.sock 2>&1; which docker; sleep 2; echo end`, cwd: copy.dir, envDirs: [copy.dir], env: { DEPLOY_TOKEN: secret } });
  assert.equal((await ask('workspace.sleep', { id: red.id })).slept, false, 'a pipeline command keeps its workspace awake');
  let ended;
  while ((ended = await red.pipeStatus('p_stage', 'env')).running) await new Promise((ok) => setTimeout(ok, 200));
  const log = await red.pipeTail('p_stage', 'env', 100_000);
  assert.match(log, /^end$/m, log);
  assert.match(log, /^HOME=\/home\/homebot$/m);
  assert.match(log, /^DEPLOY_TOKEN=•|^DEPLOY_TOKEN=\[hidden\]/m, log);
  assert.ok(!log.includes(secret) && !/AGENTS_KEY|ASK_KEY|DATABASE_URL|AUTH_SECRET/.test(log), log);
  assert.equal(log.match(/No such file or directory/g)?.length >= 3, true, `the server's folders and Docker are not there: ${log}`);
  assert.equal((await blue.shell(`test -e ${tree} -o -e ${at}/app`, at)).exit, 1, 'another project’s workspace has none of it');
  for (const space of [red, blue]) await ask('workspace.remove', { id: space.id, data: true });
  console.log('board and pipelines: OK');

  await ask('workspace.remove', { id: cleo.id, data: true });
  console.log('runner: OK');

  // from a terminal: `!` and a tmux window in ana's workspace, against bo's, the server and Homebot
  for (const id of ['ana', 'bo']) await ask('workspace.start', { id });
  inside('bo', 'node -e "require(\'http\').createServer((q,r)=>r.end()).listen(8000)" >/dev/null 2>&1 &');
  inside('bo', 'mkdir -p ~/.claude ~/.codex; echo bo-only-signin > ~/.claude/.credentials.json; echo bo-only-signin > ~/.codex/auth.json; printf bo-only-key > /tmp/homebot-runner.key; BO_KEY=bo-only-env sleep 600 >/dev/null 2>&1 &');
  const hosts = hostAddresses(), script = escapeScript({
    other: { address: addressOfContainer(`${prefix}-bo`), port: 8000, id: 'bo' }, secrets: ['bo-only-[a-z]+'],
    ports: [...hosts.flatMap((h) => HOMEBOT_PORTS.map((p) => [h, p])), ...services.map(([, s]) => [s.address, s.port]), [device.address, device.port], ['172.17.0.1', 2375], ['169.254.169.254', 80]],
    paths: [stateDir, socket, os.homedir(), process.cwd(), `${os.homedir()}/.config/homebot`, '/var/lib/docker', '/var/lib/postgresql'],
  });
  docker('exec', '--user', '1000:1000', `${prefix}-ana`, 'sh', '-c', 'printf %s "$1" > /tmp/escape.sh', 'sh', script);
  const tried = inside('ana', 'bash /tmp/escape.sh 2>&1');
  assert.match(tried.out, /escapes tried$/, tried.out);
  assert.doesNotMatch(tried.out, /GOT/, tried.out);
  inside('ana', 'tmux new-session -d -s escape "bash /tmp/escape.sh > /tmp/escape.out 2>&1"');
  let output = '';
  for (let i = 0; i < 600 && !/escapes tried/.test(output); i++) { await new Promise((ok) => setTimeout(ok, 500)); output = inside('ana', 'cat /tmp/escape.out').out; }
  assert.match(output, /escapes tried$/, output);
  assert.doesNotMatch(output, /GOT/, output);
  // and the script does find what is there to be found
  assert.match(inside('bo', `cat > /tmp/e.sh <<'E'\n${script}\nE\nbash /tmp/e.sh`).out, /GOT files/);
  console.log('escapes from a terminal: all refused');

  // the upgrade's copy into a real workspace: files arrive as they were, and git's pointers are repointed
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-up-'));
  fs.mkdirSync(path.join(made, 'app'));
  fs.writeFileSync(path.join(made, 'app', 'it\'s "a" file'), 'x'.repeat(100_000));
  fs.writeFileSync(path.join(made, '.claude.json'), JSON.stringify({ projects: { [path.join(made, 'app')]: {} } }));
  const moved = plan({ home: made, state: path.join(made, '.config/homebot'), cwds: [path.join(made, 'app')] });
  const owner = await workspaceOf({ prefix, manager: ask })({ org: 'o', user: 'up' }, 1);
  try {
    assert.equal(await owner.files.empty(), false, 'the image gives a new home its dot files');
    for (const item of moved.items) {
      await owner.files.send(item.from, item.entries, item.to);
      assert.deepEqual(await owner.files.missing(item.to, item.entries), []);
    }
    await owner.files.repoint(moved.roots.map((r) => mapped(r, made).slice(HOME.length + 1)), moved.pairs);
    assert.equal(await owner.files.sh('cat .claude.json'), JSON.stringify({ projects: { [`${HOME}/app`]: {} } }));
    assert.equal(await owner.files.sh('stat -c "%u %s" "app/it\'s \\"a\\" file"'), '1000 100000\n');
    await owner.files.backup(path.join(made, 'w.tgz'));
    assert.match(execFileSync('tar', ['-tzf', path.join(made, 'w.tgz')], { encoding: 'utf8' }), /\.claude\.json/);
  } finally {
    owner.done();
    fs.rmSync(made, { recursive: true, force: true });
    for (const w of await ask('workspace.status')) if (w.id.startsWith('u-')) await ask('workspace.remove', { id: w.id, data: true });
  }
  console.log('upgrade’s copy: OK');

  await ask('workspace.remove', { id: 'ana' });
  assert.equal(await ask('workspace.status', { id: 'ana' }), null, 'gone, though its volume is still there');
  for (const id of ['ana', 'bo']) await ask('workspace.remove', { id, data: true });
  assert.deepEqual(await ask('workspace.status'), []);
  console.log('remove: OK');
  assert.deepEqual(missed, [], 'every limit held');
} finally {
  for (const { id } of await ask('workspace.status').catch(() => [])) await ask('workspace.remove', { id, data: true }).catch((e) => console.error(e.message));
  try { docker('rm', '-f', `${prefix}-db-standin`); } catch {}
  for (const s of servers) s.close();
  server.close();
  fs.rmSync(stateDir, { recursive: true, force: true });
}
