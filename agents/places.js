// Where a request's commands, files and git are: the host workspace (this server, as before accounts had workspaces),
// or the runner in the workspace of a person or of a team's project. Both offer the same functions.
// A workspace is not trusted: what it sends back is checked for size, type and path before it is used.
import { begin, now, span } from '../lib/trace.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { checkBranch, runTests } from './branch-check.js';
import { latestBuild } from './build.js';
import { fail } from './check.js';
import { changes, findFiles } from './folder.js';
import * as git from './git.js';
import { managerAttach, managerClient } from './manager-client.js';
import { openPipe } from './pipe.js';
import * as pipelineGit from './pipeline-git.js';
import * as job from './pipeline-run.js';
import { messages, prove, same, terminalKey, UPLOADS, within } from './runner.js';
import { setUp } from './setup.js';
import { run, screen, shell } from './terminal.js';

export const host = { ...git, setUp, changes, findFiles, latestBuild, run, screen, shell, checkBranch, ...pipelineGit,
  runCheck: (cwd, command, ms) => runTests(command, cwd, { ms }),
  pipeStart: (id, step, spec) => job.start(job.runDir(id), step, spec), pipeStatus: (id, step) => job.status(job.runDir(id), step),
  pipeStop: (id, step) => job.stop(job.runDir(id), step), pipeTail: (id, step, size) => job.tail(job.runDir(id), step, size),
  pipeForget: (id) => fs.rmSync(job.runDir(id), { recursive: true, force: true }) };

export const runnerKey = (secret, id) => prove(secret, 'homebot-runner', id);

// ---- what each answer must look like ----

const str = (max = 20_000) => z.string().max(max);
const int = z.number().int();
const pullUrl = str(500).regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/);
const nothing = z.null().transform(() => undefined);

function answers(root) {
  const inRoot = str(4096).refine((p) => path.resolve(p) === p && within(p, root));
  const relative = str(4096).refine((p) => !path.isAbsolute(p) && !p.split('/').includes('..'));
  const detail = z.object({ number: int, title: str(), url: pullUrl, state: str(100), draft: z.boolean(), repo: str(300), base: str(1000), head: str(1000), sha: str(100), fork: z.boolean(),
    mergeable: str(100).nullish(), why: str(), checks: z.object({ passed: int, failed: int, pending: int }), review: str(100), methods: z.array(z.enum(['squash', 'rebase', 'merge'])).max(3), deleteBranch: z.boolean() });
  return {
    repo: z.union([z.object({ repo: z.literal(false) }), z.object({ repo: z.literal(true), root: inRoot, branch: str(1000), detached: z.boolean(), upstream: z.boolean(), ahead: int, behind: int, dirty: int,
      branches: z.array(str(1000)).max(200), main: str(1000), vsMain: z.object({ ref: str(1000), ahead: int, behind: int }).nullable(),
      commits: z.array(z.object({ hash: str(100), subject: str(100_000), author: str(1000), at: z.number() })).max(20),
      web: str(500).regex(/^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+)?$/), origin: z.boolean() })]),
    changes: z.object({ repo: z.boolean(), status: str(), diff: str(200_100) }),
    findFiles: z.array(relative).max(20),
    latestBuild: z.object({ file: inRoot, size: z.number(), at: z.number() }).nullable(),
    diffOf: z.object({ diff: str(400_100), cut: z.boolean(), files: z.array(relative).optional(), state: str(100).regex(/^[0-9a-f]+:[0-9a-f]+$/).optional() }),
    commitAll: nothing, switchBranch: nothing, pushBranch: nothing, pullBranch: nothing,
    createPullRequest: str(500).regex(/^(https:\/\/\S+)?$/),
    pullRequest: z.object({ number: int, title: str(), state: str(100), url: pullUrl, baseRefName: str(1000), headRefName: str(1000), isCrossRepository: z.boolean() }).nullable(),
    openPulls: z.array(z.object({ number: int, title: str(), url: pullUrl, headRefName: str(1000), isDraft: z.boolean() })).max(20).nullable(),
    prDetail: detail,
    prFeedback: z.object({ number: int, url: pullUrl, state: str(100), branch: str(1000), fork: z.boolean(), more: z.boolean(),
      items: z.array(z.object({ id: str(320), mark: str(64), kind: z.enum(['check', 'comment', 'review']), author: str(200), file: str(4000), line: int.nullable(), link: str(2000), text: str(5000), cut: z.boolean() })).max(300) }),
    mergePullRequest: detail.extend({ deleted: z.boolean() }),
    addWorktree: inRoot,
    setUp: z.object({ ok: z.boolean(), text: str() }),
    worktrees: z.array(z.object({ dir: inRoot, branch: str(1000), size: z.number().nullable(), why: str(), ignored: z.array(str(5000)).max(500) })).max(1000),
    removeWorktree: nothing,
    joinWorktree: z.object({ state: z.enum(['joined', 'nothing', 'conflict']), files: z.array(relative).max(10_000).optional() }),
    closeWorktree: z.object({ closed: z.boolean(), why: str().optional() }),
    checkBranch: z.object({ ok: z.boolean(), broken: z.boolean().optional(), text: str(200_000), tested: str(2000) }),
    runCheck: z.object({ passed: z.boolean(), timedOut: z.boolean(), output: str() }),
    pipeHead: str(100), pipeBring: str(2000), pipeUnsaved: z.array(str(5000)).max(500),
    pipeCheckout: z.object({ sha: str(100).regex(/^[0-9a-f]+$/), dir: inRoot }).nullable(),
    forget: nothing, archive: z.object({ bytes: int.nonnegative() }),
    pipeStart: nothing, pipeStop: nothing, pipeForget: nothing, pipeTail: str(300_000),
    pipeStatus: z.object({ running: z.boolean(), passed: z.boolean().optional(), code: int.nullish(), timedOut: z.boolean().optional(), stopped: z.boolean().optional(),
      lost: z.boolean().optional(), startedAt: z.number().optional(), endedAt: z.number().optional() }).nullable(),
    shell: z.object({ output: str(), exit: int.nullable(), timedOut: z.boolean() }),
    run: z.object({ status: z.enum(['done', 'waiting', 'running']), exit: int.optional(), screen: str(5000) }),
    screen: str(5000),
    claudeHistory: z.array(z.looseObject({ id: str(1000), kind: str(50) })).max(100_000),
    claudeFork: str(200).regex(/^[\w-]*$/),
    claudeSetup: z.object({ untrusted: str(4096).optional(), denies: z.array(z.object({ action: str(100), resource: str(300), effect: z.literal('deny') })).max(300), mcp: z.record(str(200), z.looseObject({})),
      memory: z.object({ autoMemoryEnabled: z.boolean().optional() }), commands: z.array(z.object({ insert: str(500), name: str(500), description: str() })).max(2000) }),
    signedIn: z.object({ claude: z.boolean(), codex: z.boolean() }),
    openCodeGuard: str(4096),
    openCodeTrust: nothing, openCodeKey: nothing,
    // what a workspace says about its files: the headers are made from it here, so it is held to this
    library: z.object({ status: z.union([z.literal([200, 206, 400, 403, 404, 413, 415, 416, 500])]), error: str(500).optional(), data: z.record(z.string(), z.unknown()).optional(),
      ext: str(1000).optional(), name: str(1000).optional(), size: int.nonnegative().optional(), start: int.nonnegative().optional(), end: int.optional() }),
    upload: inRoot.refine((p) => path.dirname(p) === path.join(root, UPLOADS)),
    terminals: z.null(), receive: z.null(),
    // settings and memory, shown to whoever's workspace it is; nothing here acts on them but their own OpenCode
    setup: z.union([z.null(), z.boolean(), z.array(z.unknown()), z.record(z.string(), z.unknown())]),
  };
}

// these may be asked again when the connection is lost; a change may not, since it might have happened
const READS = ['worktrees', 'repo', 'changes', 'findFiles', 'latestBuild', 'diffOf', 'pullRequest', 'openPulls', 'prDetail', 'prFeedback', 'screen', 'claudeHistory', 'claudeSetup', 'signedIn', 'openCodeGuard', 'pipeHead', 'pipeUnsaved', 'pipeStatus', 'pipeTail'];
// a long chat is bigger than anything else a workspace answers with
const BIG = { archive: { line: 1_000_000, total: Infinity }, claudeHistory: { line: 64_000_000, total: 64_000_000 }, library: { line: 32_000_000, total: 32_000_000 }, setup: { line: 32_000_000, total: 32_000_000 } };
// these reach GitHub or make commits, so they get the owner's token and name
const SIGNED = ['commitAll', 'createPullRequest', 'prDetail', 'prFeedback', 'mergePullRequest', 'pullRequest', 'openPulls', 'pushBranch', 'pullBranch', 'run', 'shell', 'joinWorktree', 'checkBranch', 'pipeCheckout', 'pipeBring', 'pipeStart'];

// these start something that goes on running and writing
const NEW_WORK = ['shell', 'run', 'checkBranch', 'runCheck', 'setUp', 'pipeStart'];

// ---- the service's side of a runner ----

// `connect`: a new stream to the runner. `env`: what SIGNED requests carry, asked for each time
export function remote({ connect, peek = () => connect(), key, root, env = async () => ({}), pause = 500 }) {
  const schema = answers(root);

  // one request on one connection. `raw`: a good answer hands the connection over instead of ending it, with the answer
  const once = (op, ...rest) => span(`workspace ${op}`, { 'homebot.operation': op }, () => onceNow(op, ...rest), { kind: 'client' });

  async function onceNow(op, args, extra, out, ms, { dial = () => connect(NEW_WORK.includes(op)), raw = false, signal } = {}) {
    const socket = await dial();
    // whoever asked no longer wants it: the runner sees the connection go and stops
    signal?.addEventListener('abort', () => socket.destroy(), { once: true });
    if (signal?.aborted) socket.destroy();
    const take = out?.();
    return new Promise((resolve, reject) => {
      const mine = crypto.randomBytes(16).toString('hex');
      let theirs, step = 0, failed, asked;
      const end = (settle, value) => { clearTimeout(timer); settle(value); socket.destroy(); };
      const send = (m) => socket.write(`${JSON.stringify(m)}\n`);
      const timer = setTimeout(() => socket.destroy(fail(504, 'The workspace did not answer in time.')), ms);
      socket.on('error', (e) => { failed = e; }).on('close', () => {
        clearTimeout(timer);
        reject(failed?.status ? failed : Object.assign(fail(502, 'The connection to the workspace was lost. Check what happened before trying again.'), { lost: true }));
      });
      const stop = messages(socket, BIG[op] || {}, (m) => {
        if (typeof m.error === 'string') return end(reject, Object.assign(new Error(m.error.slice(0, 2000)), Number.isInteger(m.status) && m.status >= 400 && m.status < 600 ? { status: m.status } : {}));
        if (step === 0) {
          theirs = String(m.nonce);
          step = 1;
          return void send({ nonce: mine, proof: prove(key, 'service', theirs, mine) });
        }
        if (step === 1) {
          if (!same(m.proof, prove(key, 'runner', mine, theirs))) return end(reject, fail(502, 'The workspace does not hold its key.'));
          step = 2;
          asked = now();
          return void send({ op, args, env: extra });
        }
        if (typeof m.out === 'string') return take?.(m.out);
        // The runner cannot reach the collector and is not believed with ids: only how long it took, never more than we waited.
        if (Array.isArray(m.took) && asked) {
          const at = now(), ms = Math.min(Math.max(Number(m.took[1] - m.took[0]) || 0, 0), at - asked);
          begin(`runner ${op}`, { 'homebot.operation': op }, { kind: 'server', service: 'homebot-runner', start: at - ms }).end({ at });
        }
        const read = schema[raw && op === 'upload' ? 'receive' : op].safeParse(m.result);
        if (read.success && raw) { clearTimeout(timer); stop(); resolve({ socket, result: read.data }); }
        else if (read.success) end(resolve, read.data);
        else end(reject, fail(502, 'The workspace sent an answer that cannot be right.'));
      });
    });
  }

  async function call(op, args, { out, ms = 600_000, tries = READS.includes(op) ? 3 : 1, until, signal } = {}) {
    const extra = SIGNED.includes(op) ? await env() : undefined;
    while (args.length && args.at(-1) === undefined) args.pop();
    for (let i = 1; ; i++) {
      try { return await once(op, args, extra, out, ms, { signal }); } catch (e) {
        if ((e.status && !e.lost) || (until ? Date.now() > until : i >= tries)) throw e;
        await new Promise((ok) => setTimeout(ok, pause));
      }
    }
  }

  const space = Object.fromEntries(Object.keys(schema).filter((op) => !['library', 'upload', 'receive', 'terminals', 'archive'].includes(op)).map((op) => [op, (...args) => call(op, args)]));
  // a project's tests can take a quarter of an hour
  space.checkBranch = (cwd, command = '', { signal, tested = '', ms } = {}) => call('checkBranch', [cwd, command, tested, ms], { ms: (ms || 900_000) + 300_000, signal });
  // copying and the setup command, a quarter of an hour; not SIGNED: no GitHub token
  space.setUp = (from, dir, what, { signal } = {}) => call('setUp', [from, dir, what], { ms: 1_800_000, signal });
  // asked again under the same job, the runner goes on telling about the command it already started, from the start
  space.runCheck = (cwd, command, ms) => call('runCheck', [cwd, command, ms], { ms: ms + 30_000 }); // not SIGNED: no GitHub token
  space.shell = (command, cwd, ms = 60_000, onOutput) => {
    let told = 0;
    const out = () => { // one for each try
      let got = 0;
      return (text) => { got += text.length; if (got > told) { onOutput?.(text.slice(told - got)); told = got; } };
    };
    return call('shell', [{ job: crypto.randomBytes(16).toString('hex'), command, cwd, ms }], { out, ms: ms + 30_000, until: Date.now() + ms + 30_000 });
  };
  // a connection to the terminal server in the workspace; without `wake`, one that is asleep refuses with 409
  space.terminals = async ({ wake = true } = {}) => (await once('terminals', [], undefined, undefined, 60_000, { dial: wake ? connect : peek, raw: true })).socket;
  // the files under the workspace's home, as library.js answers for this server's; a body is streamed
  space.library = async (ask) => {
    const { socket, result } = await once('library', [ask], undefined, undefined, 60_000, { raw: true });
    if (result.status !== 200 && result.status !== 206) { socket.destroy(); return result; }
    if (result.data) { socket.destroy(); return result; }
    socket.write('{"go":true}\n');
    return { ...result, body: socket };
  };
  space.upload = async (name, data) => {
    const { socket } = await once('upload', [name, data.length], undefined, undefined, 120_000, { raw: true });
    return new Promise((resolve, reject) => {
      socket.on('close', () => reject(fail(502, 'The file did not reach the workspace.')));
      socket.setTimeout(120_000, () => socket.destroy());
      messages(socket, {}, (m) => {
        const read = schema.upload.safeParse(m.result);
        if (read.success) resolve(read.data);
        else reject(fail(502, typeof m.error === 'string' ? m.error.slice(0, 500) : 'The workspace sent an answer that cannot be right.'));
        socket.destroy();
      });
      socket.write(data);
      socket.write('\n');
    });
  };
  // the home folder's files (archive.js), each piece handed to `write` as it comes
  space.archive = (write) => call('archive', [], { out: () => (text) => write(Buffer.from(text, 'base64')), ms: 3_600_000 });
  space.terminalKey = terminalKey(key);
  space.suggestMessage = (cwd, ask) => git.suggestMessage(cwd, ask, space);
  // an agent's process there, with `back` answering what it asks (pipe.js)
  space.pipe = async (back) => openPipe({ connect: () => connect(true), key, back });
  return space;
}

// ---- whose workspace ----

// what a command or git run in a workspace carries: its owner's GitHub token (the person's, or the project's or else
// the team's, never another's), and who commits
export const envOf = ({ secrets, db }) => async (who, team) => {
  const env = { GH_TOKEN: null, GIT_AUTHOR_NAME: null, GIT_AUTHOR_EMAIL: null, GIT_COMMITTER_NAME: null, GIT_COMMITTER_EMAIL: null };
  const held = team ? [{ kind: 'project', owner: team.project }, { kind: 'team', owner: team.team }] : [{ kind: 'person' }];
  for (const owner of secrets ? held : []) {
    const secret = { ...owner, name: 'GH_TOKEN' };
    if (!await secrets.has(who, secret)) continue;
    env.GH_TOKEN = await secrets.read(who, secret, { actor: team ? 'run' : 'person' });
    break;
  }
  const me = db && (await db.as(who, (c) => c.query('select name, email from users where id = $1', [who.user]))).rows[0];
  if (me) Object.assign(env, { GIT_AUTHOR_NAME: me.name || me.email, GIT_AUTHOR_EMAIL: me.email, GIT_COMMITTER_NAME: me.name || me.email, GIT_COMMITTER_EMAIL: me.email });
  return env;
};

export const idOf = (kind, ...parts) => `${kind}-${crypto.createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 32)}`;

// `isolated`: off, everything is in the host workspace. `secret`: what each workspace's key is made from
export function createPlaces({ isolated = false, secret = '', envFor = async () => ({}), choiceFor = async () => ({}), manager = managerClient(), attach = managerAttach(), root = '/home/homebot' } = {}) {
  // `work`: for something new that will run there, which a workspace over its disk limit is refused
  async function connect(id, who, team, work = false) {
    const start = () => manager('workspace.start', { id, ...(work ? { work } : {}) });
    try { await start(); } catch (e) {
      if (e.status !== 404) throw e;
      await manager('workspace.make', { id, ...(team ? { group: team.team } : {}), ...await choiceFor(who, team) });
      await start();
    }
    return attach(id, runnerKey(secret, id));
  }
  return {
    isolated,
    // for the administrator's screen: every workspace there is, stopping one, sleeping an idle one, and new rules for one
    all: async () => (isolated ? manager('workspace.status', {}) : []),
    halt: (id) => manager('workspace.stop', { id }),
    sleep: (id) => manager('workspace.sleep', { id }),
    remake: async (id, who, team = null) => manager('workspace.make', { id, ...(team ? { group: team.team } : {}), ...await choiceFor(who, team) }),
    // ends whatever runs in a person's own workspace, at once
    stop: (who) => (isolated ? manager('workspace.stop', { id: idOf('u', who.org, who.user) }).catch((e) => { if (e.status !== 404) console.error(`workspaces: ${e.message}`); }) : undefined),
    // whether there is one, and removing it with its files, for good
    exists: async (who, team = null) => isolated && !!await manager('workspace.status', { id: team ? idOf('p', who.org, team.project) : idOf('u', who.org, who.user) }),
    drop: (who, team = null) => (isolated ? manager('workspace.remove', { id: team ? idOf('p', who.org, team.project) : idOf('u', who.org, who.user), data: true }) : undefined),
    // a person's own workspace, or a team project's (`team`: { project, team }); `who`: { org, user } it is for
    of(who, team = null) {
      if (!isolated) return host;
      if (!secret || !who?.org || !who.user) throw fail(503, 'Whose workspace this is cannot be said.');
      const id = team ? idOf('p', who.org, team.project) : idOf('u', who.org, who.user);
      return {
        id, team,
        runtime: async () => (await manager('workspace.status', { id }))?.runtime,
        diskLimit: async () => (await manager('workspace.status', { id }))?.disk?.limit,
        // marks it as in use, waking it if need be
        awake: () => manager('workspace.start', { id }),
        // a look Homebot takes by itself leaves a sleeping workspace asleep again
        quietly: async (work) => {
          const was = (await manager('workspace.status', { id }))?.state;
          try { return await work(); } finally { if (was === 'asleep') await manager('workspace.sleep', { id }).catch(() => {}); }
        },
        ...remote({ connect: (work) => connect(id, who, team, work), peek: () => attach(id, runnerKey(secret, id)), key: runnerKey(secret, id), root, env: () => envFor(who, team) }),
      };
    },
  };
}
