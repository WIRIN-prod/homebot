// A project's pipeline: once a pull request is merged, its check steps run in a clean copy of merged main, you give the OK,
// and its deploy steps run in the project's own folder at exactly the tested commit. Prefect walks each half with the task flow
// (a run answers order, start and status like a ticket); the commands run on their own (pipeline-run.js), so a restart keeps them.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askUrl } from './ask.js';
import { fail } from './check.js';
import { repo } from './git.js';
import * as commands from './pipeline-run.js';
import { STEP_ID } from './tasks.js';

const RUNS = 30; // kept per project
const SEEN = 500; // pull requests that have had their start
const ACTIVE = ['queued', 'preparing', 'checking', 'waiting', 'deploying'];
const NO_PREFECT = 'Waiting for a free place in Prefect.';

const git = (cwd, ...args) => new Promise((resolve, reject) => {
  execFile('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { timeout: 120_000, maxBuffer: 4_000_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    (error, out, err) => (error ? reject(new Error(String(err || error.message).trim().slice(0, 600))) : resolve(out.trim())));
});

export function checkSteps(steps) {
  if (!Array.isArray(steps) || steps.length > 20) throw fail(400, 'A pipeline has up to 20 steps.');
  const clean = steps.map((s) => {
    if (!s || !STEP_ID.test(s.id || '') || typeof s.name !== 'string' || !s.name.trim() || s.name.length > 40) throw fail(400, 'Give every step a name of up to 40 characters (and an id of lowercase letters, digits and dashes).');
    if (typeof s.command !== 'string' || !s.command.trim() || s.command.length > 4000) throw fail(400, `${s.name}: write its command, up to 4,000 characters.`);
    if (!['check', 'deploy'].includes(s.group)) throw fail(400, `${s.name}: it is either a check or a deploy step.`);
    return { id: s.id, name: s.name.trim(), command: s.command.trim(), group: s.group, restarts: s.restarts === true };
  });
  if (new Set(clean.map((s) => s.id)).size !== clean.length) throw fail(400, 'Two steps share an id.');
  return [...clean.filter((s) => s.group === 'check'), ...clean.filter((s) => s.group === 'deploy')];
}

export function createPipelines({ projects, apps, notify = null, notices = null, now = Date.now, detached,
  file = path.join(os.homedir(), '.config', 'homebot', 'pipelines.json'), homebot = askUrl(), key = process.env.ASK_KEY || '' }) {
  let state;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`${file} is damaged. Fix or move it; it will not be overwritten.`);
    state = { pipelines: {}, runs: [], seen: [] };
  }
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };
  const find = (id) => state.runs.find((r) => r.id === id);
  const get = (id) => { const r = find(String(id)); if (!r) throw fail(404, 'No such run.'); return r; };
  const project = (id) => projects().find((p) => p.id === id && p.cwd);
  const of = (projectId) => state.runs.filter((r) => r.project === projectId); // newest first
  const newer = (run) => of(run.project).slice(0, of(run.project).indexOf(run)).some((r) => ['checking', 'waiting', 'built'].includes(r.state));
  const busy = new Set(); // projects whose clean copy is in use by this process
  const beginning = new Set(); // run/step being started: it has no files yet

  const titled = (run) => (run.n ? `#${run.n} ${run.title}` : run.title);
  const tell = (kind, run, head, text) => {
    const linked = run.ticket || run.id;
    notices?.add({ kind, title: `${head}: ${titled(run)}`, text, url: `/?s=${linked}`, ...(head === 'Needs you' ? { session: linked } : {}) });
    const sent = head === 'Needs you' ? 'needs' : head === 'Deploy failed' || head === 'Build failed' ? 'broke' : 'done';
    try { Promise.resolve(notify?.({ kind: sent, title: titled(run), text })).catch(() => {}); } catch {}
  };

  function end(run, how, line = '') {
    Object.assign(run, { state: how, line, finished: now() });
    for (const s of run.steps) if (s.state === 'running') Object.assign(s, { state: 'failed', ended: now() });
    save();
  }
  function failed(run, line) {
    const deploying = run.state === 'deploying';
    end(run, 'failed', line);
    tell('blocked', run, deploying ? 'Deploy failed' : 'Build failed', line);
    advance(run.project);
  }

  // the checks passed: ask for the OK, unless there is nothing to deploy
  function tested(run) {
    if (!run.steps.some((s) => s.group === 'deploy')) { end(run, 'built'); tell('board', run, 'Built', 'Its checks passed.'); }
    else {
      Object.assign(run, { state: 'waiting', line: '' });
      save();
      tell('blocked', run, 'Needs you', 'Built and tested. Waiting for your OK to deploy.');
    }
    advance(run.project);
  }

  // Prefect runs the steps of one group; the flow asks order, start and status
  async function launch(run) {
    try { run.prefect = (await apps.runTask({ task: run.id, homebot }, key)).run; }
    catch (e) { return `Prefect could not be reached: ${e.message}`.slice(0, 600); }
    save();
    return '';
  }

  // the clean copy of merged main, one per project so installed packages are reused
  async function checkout(run, p) {
    const found = await repo(p.cwd);
    if (!found.repo) throw new Error('The project’s folder is not a git repository.');
    if (run.base && run.base !== found.main) return null;
    await git(found.root, 'fetch', 'origin', found.main);
    const sha = await git(found.root, 'rev-parse', '--verify', `refs/remotes/origin/${found.main}`);
    const dir = path.join(path.dirname(file), 'pipeline-checkouts', crypto.createHash('sha256').update(`${run.project}\n${found.root}`).digest('hex').slice(0, 16));
    // only ever reset a folder that really is our copy, never a repository around it
    const ours = fs.existsSync(dir) && await git(dir, 'rev-parse', '--show-toplevel').catch(() => '') === fs.realpathSync(dir);
    if (ours) {
      await git(dir, 'reset', '--hard', '--quiet');
      await git(dir, 'checkout', '--detach', '--force', '--quiet', sha);
      await git(dir, 'clean', '-fdq'); // ignored files (installed packages) stay
    } else {
      fs.rmSync(dir, { recursive: true, force: true });
      await git(found.root, 'worktree', 'prune');
      await git(found.root, 'worktree', 'add', '--detach', dir, sha);
    }
    return { sha, dir: path.join(dir, path.relative(found.root, fs.realpathSync(p.cwd))) };
  }

  async function prepare(run) {
    busy.add(run.project);
    try {
      const p = project(run.project);
      if (!p) throw new Error('The project has no folder.');
      const got = await checkout(run, p);
      if (run.state !== 'preparing') return;
      if (!got) { state.runs = state.runs.filter((r) => r !== run); return save(); } // it went into another branch
      // only now is it known to count: what it replaces stops waiting for the OK
      for (const r of of(run.project)) if (r !== run && r.state === 'waiting' && r.created <= run.created) end(r, 'replaced', 'A newer merge contains this.');
      Object.assign(run, { sha: got.sha, dir: got.dir, state: 'checking', line: NO_PREFECT });
      save();
      if (!run.steps.some((s) => s.group === 'check')) return tested(run);
      const why = await launch(run);
      if (why && run.state === 'checking') failed(run, why);
    } catch (e) {
      if (run.state === 'preparing') failed(run, e.message);
    } finally {
      busy.delete(run.project);
      advance(run.project);
    }
  }

  // one check run at a time for each project
  function advance(projectId) {
    if (busy.has(projectId) || of(projectId).some((r) => ['preparing', 'checking'].includes(r.state))) return;
    const next = of(projectId).findLast((r) => r.state === 'queued');
    if (!next) return;
    next.state = 'preparing';
    save();
    prepare(next);
  }

  function create(projectId, more) {
    const run = { id: `p_${crypto.randomBytes(5).toString('hex')}`, project: projectId, created: now(), state: 'queued', line: '', sha: '',
      steps: state.pipelines[projectId].map((s) => ({ ...s, state: 'waiting', line: '' })), ...more };
    for (const r of of(projectId)) if (r.state === 'queued') end(r, 'replaced', 'A newer merge contains this.');
    state.runs.unshift(run);
    for (const old of of(projectId).slice(RUNS).filter((r) => !ACTIVE.includes(r.state))) {
      state.runs = state.runs.filter((r) => r !== old);
      fs.rmSync(commands.runDir(old.id), { recursive: true, force: true });
    }
    save();
    advance(projectId);
    return run;
  }

  const phase = { check: 'checking', deploy: 'deploying' };

  // a running command that has ended: the step, and perhaps the run, is over
  function settle(run, step) {
    if (step.state !== 'running' || run.state !== phase[step.group] || beginning.has(`${run.id}/${step.id}`)) return;
    const st = commands.status(commands.runDir(run.id), step.id);
    if (st?.running) return;
    if (!st) { step.state = 'waiting'; return save(); } // the service stopped before the command did: it is started again
    Object.assign(step, { state: st.passed ? 'done' : 'failed', ended: st.endedAt });
    if (!st.passed) {
      step.line = `${step.name} failed (${st.timedOut ? 'it took too long' : st.lost ? 'it was cut off' : `exit ${st.code}`}).`;
      return failed(run, step.line);
    }
    save();
    if (run.steps.some((s) => s.group === step.group && s.state !== 'done')) return;
    if (step.group === 'check') return tested(run);
    end(run, 'deployed');
    tell('board', run, 'Deployed', 'Deployed.');
  }

  async function begin(run, step) {
    const at = `${run.id}/${step.id}`;
    beginning.add(at);
    Object.assign(step, { state: 'running', started: now() });
    run.line = '';
    save();
    try {
      const p = project(run.project);
      if (!p) throw new Error('The project has no folder.');
      if (step.group === 'deploy') {
        const found = await repo(p.cwd);
        if (found.branch !== found.main || await git(p.cwd, 'rev-parse', 'HEAD') !== run.sha) throw new Error('The project’s folder moved off the tested commit.');
      }
      if (run.state !== phase[step.group]) return;
      const cwd = step.group === 'check' ? run.dir : p.cwd;
      commands.start(commands.runDir(run.id), step.id, { command: step.command, cwd, envDirs: [...new Set([cwd, p.cwd])], ...(detached === undefined ? {} : { detached }) });
    } catch (e) {
      if (run.state === phase[step.group]) { step.line = `${step.name}: ${e.message}`; failed(run, step.line); }
    } finally { beginning.delete(at); }
  }

  // why the project's folder cannot be deployed from; otherwise it is brought to the tested commit
  async function bring(run) {
    const p = project(run.project);
    if (!p) return 'The project has no folder.';
    try {
      const found = await repo(p.cwd);
      if (!found.repo || found.branch !== found.main || found.detached) return `The project’s folder is not on ${found.main || 'main'}. Switch it, then give the OK again.`;
      if (found.dirty) return 'The project’s folder has uncommitted changes. Commit or remove them, then give the OK again.';
      await git(p.cwd, 'fetch', 'origin', found.main);
      await git(p.cwd, 'merge', '--ff-only', '--no-autostash', run.sha);
      if (await git(p.cwd, 'rev-parse', 'HEAD') !== run.sha) return `The project’s ${found.main} has commits the tested one does not. Push them, then use Run again.`;
    } catch (e) { return `The project’s folder could not be brought to the tested commit: ${e.message}`; }
    return '';
  }

  // other worktrees with work nobody committed: it is not in what is about to be deployed
  async function warnings(run) {
    const p = project(run.project);
    if (!p) return [];
    try {
      const root = (await repo(p.cwd)).root;
      const dirs = (await git(root, 'worktree', 'list', '--porcelain')).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
      const copies = path.join(path.dirname(file), 'pipeline-checkouts') + path.sep;
      const found = await Promise.all(dirs.filter((d) => d !== root && !path.resolve(d).startsWith(copies) && fs.existsSync(d))
        .map(async (d) => ((await git(d, 'status', '--porcelain').catch(() => '')) ? `${d} has uncommitted work.` : '')));
      return found.filter(Boolean);
    } catch (e) { return [`The worktrees could not be checked: ${e.message}`]; }
  }

  const slim = ({ dir, ...r }) => ({ ...r, steps: r.steps.map(({ command, ...s }) => s) });
  // a replaced run is contained in the next newer one that was not itself replaced
  const nextOf = (run) => (run.state === 'replaced' ? of(run.project).slice(0, of(run.project).indexOf(run)).findLast((r) => r.state !== 'replaced') : undefined);
  // the pull requests in this run that no earlier deploy had
  function contained(run) {
    const list = of(run.project), older = list.slice(list.indexOf(run) + 1);
    const last = older.findIndex((r) => r.state === 'deployed');
    const sent = new Set(older.slice(last < 0 ? older.length : last).map((r) => r.pr));
    const found = [run, ...older.slice(0, last < 0 ? older.length : last)].filter((r) => r.pr && !sent.has(r.pr));
    return [...new Map(found.map((r) => [r.pr, { pr: r.pr, n: r.n, title: r.title }])).values()];
  }
  const tail = (run, step, size) => {
    try { return fs.readFileSync(path.join(commands.runDir(run.id), `${step.id}.log`), 'utf8').slice(-size); } catch { return ''; }
  };
  const needKey = () => { if (!homebot || !key) throw fail(503, 'Pipelines run on Prefect, which reaches Homebot through the ask endpoint. Set ASK_BIND and ASK_KEY for the agent service (see the guide).'); };

  // after a restart: a copy half made is made again; commands kept running and are read from their files
  for (const r of state.runs) {
    if (r.state === 'preparing' || (r.state === 'checking' && !r.prefect)) r.state = 'queued';
    else if (r.state === 'deploying' && !r.prefect) Object.assign(r, { state: 'waiting', ok: 0, line: 'Homebot restarted before the deploy began. Give the OK again.' });
  }
  for (const id of new Set(state.runs.map((r) => r.project))) setImmediate(advance, id);

  const api = {
    view: (projectId = '') => (projectId
      ? { steps: state.pipelines[projectId] || [], runs: of(projectId).map(slim) }
      : { pipelines: state.pipelines, runs: state.runs.map(slim) }),
    savePipeline(projectId, steps) {
      if (!project(projectId)) throw fail(404, 'No such project.');
      const clean = checkSteps(steps);
      if (clean.length) state.pipelines[projectId] = clean; else delete state.pipelines[projectId];
      save();
      return clean;
    },
    // a ticket's pull request was merged: one run for each pull request. base: the branch it went into
    merged({ ticket, n, title, project: projectId, pr, base }) {
      if (!state.pipelines[projectId] || !pr || !base || state.seen.includes(pr) || !homebot || !key) return;
      state.seen = [...state.seen, pr].slice(-SEEN);
      create(projectId, { ticket, n, title, pr, base, by: 'merge' });
    },
    startByHand(projectId) {
      needKey();
      if (!state.pipelines[projectId] || !project(projectId)) throw fail(404, 'That project has no pipeline.');
      return slim(create(projectId, { ticket: '', title: project(projectId).label || projectId, by: 'you' }));
    },
    again(id) {
      needKey();
      const old = get(id);
      if (['queued', 'preparing', 'checking', 'deploying'].includes(old.state)) throw fail(409, 'This run is not over yet.');
      if (!state.pipelines[old.project] || !project(old.project)) throw fail(404, 'That project has no pipeline.');
      if (old.state === 'waiting') end(old, 'replaced', 'Run again.');
      return slim(create(old.project, { ticket: old.ticket, n: old.n, title: old.title, pr: old.pr, by: 'you' }));
    },
    // your OK: nothing else starts a deploy
    async ok(id) {
      needKey();
      const run = get(id);
      if (run.state !== 'waiting') throw fail(409, 'This run is not waiting for your OK.');
      if (of(run.project).some((r) => r.state === 'deploying')) throw fail(409, 'A deploy of this project is already running.');
      Object.assign(run, { state: 'deploying', line: NO_PREFECT, ok: now(), prefect: '' }); // before any wait: a second OK finds it taken
      save();
      const back = (why) => {
        if (run.state !== 'deploying') return;
        Object.assign(run, { state: 'waiting', line: why, ok: 0 });
        if (newer(run)) end(run, 'replaced', `${why} A newer run contains this.`);
        save();
        throw fail(409, why);
      };
      const why = await bring(run);
      if (why) back(why);
      if (run.state !== 'deploying') return slim(run);
      const unreached = await launch(run);
      if (unreached) back(`${unreached} Nothing was deployed.`);
      return slim(run);
    },
    async stop(id) {
      const run = get(id);
      if (!ACTIVE.includes(run.state)) throw fail(409, 'This run is over.');
      const going = run.steps.filter((s) => s.state === 'running');
      end(run, 'stopped', 'Stopped.');
      const held = !busy.has(run.project); // keep the copy until its command is gone
      if (held) busy.add(run.project);
      try { for (const s of going) await commands.stop(commands.runDir(run.id), s.id); }
      finally { if (held) busy.delete(run.project); }
      advance(run.project);
      return slim(run);
    },
    // step: the one whose log is open, sent long; the others send their end. ok: also what the OK dialog shows
    async detail(id, { step = '', ok = true } = {}) {
      const run = get(id);
      for (const s of run.steps) settle(run, s);
      const next = nextOf(run);
      return { ...slim(run), label: project(run.project)?.label || run.project,
        next: next && { id: next.id, ticket: next.ticket, n: next.n, title: next.title },
        // shortcut: the end of a log only (200,000 characters); the whole file is in the run's folder
        steps: run.steps.map(({ command, ...s }) => ({ ...s, log: tail(run, s, s.id === step ? 200_000 : 4000) })),
        ...(ok && run.state === 'waiting' ? { warnings: await warnings(run), prs: contained(run), deploy: run.steps.filter((s) => s.group === 'deploy').map(({ name, command }) => ({ name, command })) } : { warnings: [] }) };
    },
    // the newest run of each ticket, for its card
    byTicket: () => Object.fromEntries([...state.runs].reverse().filter((r) => r.ticket).map((r) => [r.ticket, { id: r.id, state: r.state }])),
    // what merging a pull request of this project starts, or ''
    startsOn: (projectId) => (state.pipelines[projectId] && homebot && key ? project(projectId)?.label || projectId : ''),
    // runs waiting for your OK, for the board's count
    waiting: () => state.runs.filter((r) => r.state === 'waiting').map((r) => ({ id: r.ticket || r.id, name: titled(r), line: r.line || 'Waiting for your OK to deploy.', state: 'needs' })),
    // every minute or so: commands that ended while Prefect was not asking
    sweep: () => { for (const r of state.runs) for (const s of r.steps) settle(r, s); },

    // what Prefect calls, as for a ticket
    order(id) {
      const run = get(id), group = run.state === 'deploying' ? 'deploy' : 'check';
      const steps = run.steps.filter((s) => s.group === group);
      return { steps: steps.map((s, i) => ({ id: s.id, name: s.name, after: i ? [steps[i - 1].id] : [] })) };
    },
    start: (id, stepId) => api.status(id, stepId), // no gate: the OK is between the two Prefect runs
    async status(id, stepId) {
      const run = get(id), step = run.steps.find((s) => s.id === stepId);
      if (!step) throw fail(404, 'No such step.');
      settle(run, step);
      const mine = run.steps.filter((s) => s.group === step.group);
      if (step.state === 'waiting' && run.state === phase[step.group] && mine.slice(0, mine.indexOf(step)).every((s) => s.state === 'done')) await begin(run, step);
      const over = step.state === 'done' || step.state === 'failed' || run.state !== phase[step.group];
      const said = step.state === 'done' ? 'done' : over ? 'failed' : step.state;
      return { state: said, line: step.line || (said === 'failed' ? run.line : ''), name: step.name };
    },
  };
  return api;
}
