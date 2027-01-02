// A project's pipeline: once a pull request is merged, its check steps run in a clean copy of merged main, you give the OK,
// and its deploy steps run in the project's own folder at exactly the tested commit. Prefect walks each half with the task flow
// (a run answers order, start and status like a ticket); the commands run on their own (pipeline-run.js), so a restart keeps them.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { askUrl } from './ask.js';
import { fail } from './check.js';
import { host } from './places.js';
import { cannotRun } from '../lib/pipeline.js';
import { STEP_ID } from './tasks.js';

const RUNS = 30; // kept per project
const SEEN = 500; // pull requests that have had their start
const ACTIVE = ['queued', 'preparing', 'checking', 'waiting', 'quiet', 'deploying'];
const NO_PREFECT = 'Waiting for a free place in Prefect.';
const HOMEBOT = fileURLToPath(new URL('..', import.meta.url)); // the checkout this service runs from
const LOCKED = 'These commands run on this server, so they are locked. To change them: take HOMEBOT_SERVER_PIPELINE out of agents.env on the server, restart homebot-agents, save, and put it back.';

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

// busy: what a restart of Homebot would stop now, each { chat, name }. A name is told only to who may see that chat.
export function createPipelines({ projects, apps, busy: working = () => [], notify = null, notices = null, now = Date.now, detached,
  // server.project (HOMEBOT_SERVER_PIPELINE): the one project whose pipeline stays on this server, in server.dir, with workspaces too
  server = {}, file = path.join(os.homedir(), '.config', 'homebot', 'pipelines.json'), initial = null, keep = null, homebot = askUrl(), key = process.env.ASK_KEY || '' }) {
  let state = initial; // from the tables, once they hold it (tables.js)
  if (!state) try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`${file} is damaged. Fix or move it; it will not be overwritten.`);
    state = { pipelines: {}, runs: [], seen: [] };
  }
  const writeFile = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };
  const save = () => (keep ? keep(state, writeFile) : writeFile());
  const find = (id) => state.runs.find((r) => r.id === id);
  const get = (id) => { const r = find(String(id)); if (!r) throw fail(404, 'No such run.'); return r; };
  const project = (id) => projects().find((p) => p.id === id && p.cwd);
  const onServer = (id) => !!server.project && id === server.project;
  // that project's `cwd` is a path in its workspace once its owner has moved
  const folder = (p) => (onServer(p.id) ? server.dir || HOMEBOT : p.cwd);
  const of = (projectId) => state.runs.filter((r) => r.project === projectId); // newest first
  const newer = (run) => of(run.project).slice(0, of(run.project).indexOf(run)).some((r) => ['checking', 'waiting', 'quiet', 'built'].includes(r.state));
  // With workspaces (runIn), a run's git and commands are in the project's workspace; otherwise on this server
  let placeFor = null;
  const copies = path.join(path.dirname(file), 'pipeline-checkouts');
  const local = { ...host, pipeCheckout: (cwd, key, base) => host.pipeCheckout(cwd, key, base, copies), pipeUnsaved: (cwd) => host.pipeUnsaved(cwd, copies) };
  // whose: a private project's folder is its owner's; a team's is the project's, reached as whoever gave the OK or started it
  const workAt = async (run) => {
    if (!placeFor || onServer(run.project)) return local;
    const p = project(run.project);
    return placeFor(run.project, (p?.team ? run.okBy || run.user || p.by : p?.by) || '');
  };
  const forget = (run) => (placeFor ? workAt(run).then((w) => w.pipeForget(run.id)).catch((e) => console.error(e.message)) : local.pipeForget(run.id));
  const missing = (e, cwd) => (placeFor && /That folder (does not exist|is outside)/.test(e.message) ? new Error(`The project’s folder (${cwd}) is not in its workspace. Clone it there first.`) : e);
  const busy = new Set(); // projects whose clean copy is in use by this process
  const beginning = new Set(); // run/step being started: it has no files yet

  const titled = (run) => (run.n ? `#${run.n} ${run.title}` : run.title);
  const tell = (kind, run, head, text) => {
    const linked = run.ticket || run.id;
    notices?.add({ kind, title: `${head}: ${titled(run)}`, text, url: `/?s=${linked}`, ...(head === 'Needs you' ? { session: linked } : {}), project: run.project });
    const sent = head === 'Needs you' ? 'needs' : head === 'Deploy failed' || head === 'Build failed' ? 'broke' : 'done';
    try { Promise.resolve(notify?.({ kind: sent, title: titled(run), text, project: run.project })).catch(() => {}); } catch {}
  };

  let approves = null, records = null; // guard
  const NOT_APPROVER = 'Whoever gave the OK may no longer approve a deploy of this project.';
  const NOT_ON_SERVER = 'It runs on the server, which takes an organisation administrator and a project that is private to one.';
  const refused = async (run) => !!(approves && run.okBy) && !await approves(run.okBy, run.project);
  function end(run, how, line = '') {
    queue?.cancel(`pipe:${run.id}`);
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
    run.runId = crypto.randomBytes(8).toString('hex'); // a key of this run's own for the flow (ask.js)
    save();
    try { run.prefect = (await apps.runTask({ task: run.id, homebot }, key, run.runId)).run; }
    catch (e) { return `Prefect could not be reached: ${e.message}`.slice(0, 600); }
    save();
    return '';
  }

  async function prepare(run) {
    busy.add(run.project);
    try {
      const p = project(run.project);
      if (!p) throw new Error('The project has no folder.');
      const w = await workAt(run);
      const got = await w.pipeCheckout(folder(p), run.project, run.base || '').catch((e) => { throw missing(e, folder(p)); });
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

  let queue = null; // queue.js
  const teamOf = (id) => projects().find((p) => p.id === id)?.team || '';
  const jobOf = (run) => ({ id: `pipe:${run.id}`, kind: 'pipelines', person: run.user || '', team: teamOf(run.project), first: run.by === 'you', since: run.created });
  // one check run at a time for each project
  function advance(projectId) {
    if (busy.has(projectId) || of(projectId).some((r) => ['preparing', 'checking'].includes(r.state))) return;
    const next = of(projectId).findLast((r) => r.state === 'queued');
    if (!next) return;
    const release = queue ? queue.claim({ ...jobOf(next), start: () => advance(projectId) }) : () => {};
    if (!release) {
      const said = queue.say(`pipe:${next.id}`);
      if (next.line !== said) { next.line = said; save(); }
      return;
    }
    Object.assign(next, { state: 'preparing', line: '' });
    save();
    prepare(next).finally(release);
  }

  function create(projectId, more) {
    const run = { id: `p_${crypto.randomBytes(5).toString('hex')}`, project: projectId, created: now(), state: 'queued', line: '', sha: '',
      steps: state.pipelines[projectId].map((s) => ({ ...s, state: 'waiting', line: '' })), ...(onServer(projectId) ? { server: true } : {}), ...more };
    for (const r of of(projectId)) if (r.state === 'queued') end(r, 'replaced', 'A newer merge contains this.');
    state.runs.unshift(run);
    for (const old of of(projectId).slice(RUNS).filter((r) => !ACTIVE.includes(r.state))) {
      state.runs = state.runs.filter((r) => r !== old);
      forget(old);
    }
    save();
    advance(projectId);
    return run;
  }

  const restartLeft = (run) => run.steps.some((s) => s.restarts && s.group === 'deploy' && s.state !== 'done');
  const unseen = () => false; // nobody looking: counted only, which is what is kept and what Prefect is told
  const chatsText = (n, what = '') => `${n} ${what}chat${n === 1 ? '' : 's'}`;
  const seenOf = (all, see) => all.filter((w) => see(w.chat)).map((w) => w.name);
  function quietLine(all, see = unseen) {
    const names = seenOf(all, see).slice(0, 5), more = all.length - names.length;
    return `Waiting for quiet: ${names.length ? `${names.join(', ')}${more ? ` and ${more} more` : ''}` : chatsText(all.length)}.`;
  }
  function listed(all, see = unseen) {
    const names = seenOf(all, see), more = all.length - names.length;
    return more ? [...names, chatsText(more, 'other ')] : names;
  }
  const holding = new Set(); // runs on their way from quiet to deploying
  // your OK is given, but a restart now would stop work: no Prefect run is held until there is none
  function hold(run, all) {
    const line = quietLine(all);
    if (run.state === 'quiet' && run.line === line) return;
    Object.assign(run, { state: 'quiet', line, prefect: '' });
    save();
  }

  // the tested commit is what the folder is on now, or the run says what it is on instead
  async function landed(run) {
    try {
      const head = await (await workAt(run)).pipeHead(folder(project(run.project)));
      return head === run.sha ? `The project’s folder is on the deployed commit ${run.sha.slice(0, 7)}.`
        : `The project’s folder is on ${head.slice(0, 7)}, not the deployed commit ${run.sha.slice(0, 7)}.`;
    } catch { return 'The project’s folder could not be checked after the deploy.'; }
  }

  const phase = { check: 'checking', deploy: 'deploying' };

  // a running command that has ended: the step, and perhaps the run, is over
  async function settle(run, step) {
    const open = () => step.state === 'running' && run.state === phase[step.group] && !beginning.has(`${run.id}/${step.id}`);
    if (!open()) return;
    const st = await (await workAt(run)).pipeStatus(run.id, step.id);
    if (st?.running || !open()) return; // another call may have settled it meanwhile
    if (!st) { step.state = 'waiting'; return save(); } // the service stopped before the command did: it is started again
    Object.assign(step, { state: st.passed ? 'done' : 'failed', ended: st.endedAt });
    if (!st.passed) {
      step.line = `${step.name} failed (${st.timedOut ? 'it took too long' : st.lost ? 'it was cut off' : `exit ${st.code}`}).`;
      const why = placeFor && !onServer(run.project) && cannotRun(step.command);
      if (why) step.line += ` ${why}`;
      return failed(run, step.line);
    }
    save();
    if (run.steps.some((s) => s.group === step.group && s.state !== 'done')) return;
    if (step.group === 'check') return tested(run);
    const where = await landed(run);
    if (run.state !== 'deploying') return;
    end(run, 'deployed', where);
    tell('board', run, 'Deployed', where);
  }

  async function begin(run, step) {
    const mark = `${run.id}/${step.id}`;
    beginning.add(mark);
    Object.assign(step, { state: 'running', started: now() });
    run.line = '';
    save();
    try {
      const p = project(run.project);
      if (!p) throw new Error('The project has no folder.');
      const w = await workAt(run), at = folder(p);
      // on the server every step asks again, a check too: who started it or gave the OK, and whose the project is now
      if (onServer(run.project) && approves && !await approves(run.okBy || run.user || '', run.project)) throw new Error(NOT_ON_SERVER);
      if (step.group === 'deploy') {
        if (await refused(run)) throw new Error(NOT_APPROVER);
        const found = await w.repo(at);
        if (found.branch !== found.main || await w.pipeHead(at) !== run.sha) throw new Error('The project’s folder moved off the tested commit.');
        // before the first deploy step only: a later one may find what an earlier one wrote
        if (found.dirty && !run.steps.some((s) => s.group === 'deploy' && s.state === 'done')) throw new Error('The project’s folder has uncommitted changes. Commit or remove them, then use Run again.');
      }
      if (run.state !== phase[step.group]) return;
      const cwd = step.group === 'check' ? run.dir : at;
      const env = await w.secrets?.() || {}; // only a workspace is handed any
      await w.pipeStart(run.id, step.id, { command: step.command, cwd, envDirs: [...new Set([cwd, at])], env, ...(detached === undefined ? {} : { detached }) });
      if (run.state !== phase[step.group]) await w.pipeStop(run.id, step.id); // stopped while it was being started
    } catch (e) {
      if (run.state === phase[step.group]) { step.line = `${step.name}: ${e.message}`; failed(run, step.line); }
    } finally { beginning.delete(mark); }
  }

  // your OK, or the quiet it was waiting for: bring the folder to the tested commit and ask Prefect
  async function deploy(run) {
    Object.assign(run, { state: 'deploying', line: NO_PREFECT, prefect: '' }); // before any wait: a second OK finds it taken
    save();
    const begun = run.steps.some((s) => s.group === 'deploy' && s.state === 'done'); // the folder is already there, and a step may have written in it
    const back = (why) => {
      if (run.state !== 'deploying') return;
      Object.assign(run, { state: 'waiting', line: why, ok: 0 });
      if (newer(run)) end(run, 'replaced', `${why} A newer run contains this.`);
      save();
      throw fail(409, why);
    };
    const unrecorded = async () => { try { await records?.(run); return ''; } catch (e) { return e.message; } };
    const why = await refused(run) ? NOT_APPROVER : await unrecorded() || (begun ? '' : await bring(run));
    if (why) back(why);
    if (run.state !== 'deploying') return;
    const unreached = await launch(run);
    if (unreached) back(`${unreached} ${begun ? 'The rest was not deployed.' : 'Nothing was deployed.'}`);
  }

  // why the project's folder cannot be deployed from; otherwise it is brought to the tested commit
  async function bring(run) {
    const p = project(run.project);
    if (!p) return 'The project has no folder.';
    try { return await (await workAt(run)).pipeBring(folder(p), run.sha); }
    catch (e) { return `The project’s folder could not be brought to the tested commit: ${e.message}`; }
  }

  async function warnings(run) {
    const p = project(run.project);
    if (!p) return [];
    try { return await (await workAt(run)).pipeUnsaved(folder(p)); }
    catch (e) { return [`The worktrees could not be checked: ${e.message}`]; }
  }

  const slim = ({ dir, runId, okBy, user, ...r }, see) => {
    const all = see && r.state === 'quiet' ? working() : [];
    return { ...r, ...(all.length ? { line: quietLine(all, see) } : {}), steps: r.steps.map(({ command, ...s }) => s) };
  };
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
  const tail = async (run, step, size) => {
    try { return await (await workAt(run)).pipeTail(run.id, step.id, size); } catch { return ''; }
  };
  const needKey = () => { if (!homebot || !key) throw fail(503, 'Pipelines run on Prefect, which reaches Homebot through the ask endpoint. Set ASK_BIND and ASK_KEY for the agent service (see the guide).'); };

  // the setting changes only with a restart. A run from the other side has commands saved, or checks run, somewhere else
  for (const r of state.runs.filter((x) => ACTIVE.includes(x.state) && !!x.server !== onServer(x.project))) end(r, 'stopped', 'HOMEBOT_SERVER_PIPELINE changed before this run was over. Use Run again.');

  // after a restart: a copy half made is made again; commands kept running and are read from their files
  for (const r of state.runs) {
    if (r.state === 'preparing' || (r.state === 'checking' && !r.prefect)) r.state = 'queued';
    else if (r.state === 'deploying' && !r.prefect) Object.assign(r, { state: 'waiting', ok: 0, line: 'Homebot restarted before the deploy began. Give the OK again.' });
  }
  for (const id of new Set(state.runs.map((r) => r.project))) setImmediate(advance, id);
  // a restarting deploy can finish just before the old service goes, and its notices go with it: say it again
  for (const r of state.runs) {
    if (r.state === 'deployed' && now() - r.finished < 120_000 && r.steps.some((s) => s.restarts)) {
      notices?.add({ kind: 'board', title: `Deployed: ${titled(r)}`, text: r.line, url: `/?s=${r.ticket || r.id}`, project: r.project });
    }
  }

  const api = {
    // with accounts: fn(user, project) says whether they may still approve a deploy there
    guard(fn, record) { approves = fn; records = record; }, // record(run) throws when the deploy cannot be written down
    runIn(fn) { placeFor = fn; }, // with workspaces: fn(project, user) is the workspace that project's runs are in
    view: (projectId = '', see = unseen) => (projectId
      ? { steps: state.pipelines[projectId] || [], runs: of(projectId).map((r) => slim(r, see)), ...(onServer(projectId) ? { server: true } : placeFor ? { workspaces: true } : {}) }
      : { pipelines: state.pipelines, runs: state.runs.map((r) => slim(r, see)) }),
    onServer,
    savePipeline(projectId, steps) {
      if (!project(projectId)) throw fail(404, 'No such project.');
      if (onServer(projectId)) throw fail(409, LOCKED);
      const clean = checkSteps(steps);
      if (clean.length) state.pipelines[projectId] = clean; else delete state.pipelines[projectId];
      save();
      return clean;
    },
    // a ticket's pull request was merged: one run for each pull request. base: the branch it went into
    merged({ ticket, n, title, project: projectId, pr, base, user }) {
      if (!state.pipelines[projectId] || !pr || !base || !homebot || !key) return;
      const start = `${projectId} ${pr}`; // for each project, so one cannot use up another's
      if (state.seen.includes(start) || state.seen.includes(pr)) return; // a bare link: kept before projects were
      state.seen = [...state.seen, start].slice(-SEEN);
      create(projectId, { ticket, n, title, pr, base, by: 'merge', ...(user ? { user } : {}) });
    },
    startByHand(projectId, user = '') {
      needKey();
      if (!state.pipelines[projectId] || !project(projectId)) throw fail(404, 'That project has no pipeline.');
      return slim(create(projectId, { ticket: '', title: project(projectId).label || projectId, by: 'you', ...(user ? { user } : {}) }));
    },
    again(id, user = '') {
      needKey();
      const old = get(id);
      if (['queued', 'preparing', 'checking', 'quiet', 'deploying'].includes(old.state)) throw fail(409, 'This run is not over yet.');
      if (!state.pipelines[old.project] || !project(old.project)) throw fail(404, 'That project has no pipeline.');
      if (old.state === 'waiting') end(old, 'replaced', 'Run again.');
      return slim(create(old.project, { ticket: old.ticket, n: old.n, title: old.title, pr: old.pr, by: 'you', ...(user ? { user } : {}) }));
    },
    // your OK: nothing else starts a deploy. when: 'now' does not wait before a step that restarts Homebot
    async ok(id, { when = 'quiet' } = {}, by = '') {
      needKey();
      const run = get(id);
      if (run.state !== 'waiting' && !(run.state === 'quiet' && when === 'now')) throw fail(409, 'This run is not waiting for your OK.');
      const list = of(run.project), others = list.filter((r) => r !== run && ['quiet', 'deploying'].includes(r.state));
      if (others.some((r) => r.state === 'deploying' || list.indexOf(r) < list.indexOf(run))) throw fail(409, 'A deploy of this project is already running.');
      for (const r of others) end(r, 'replaced', 'A newer run was given the OK.');
      Object.assign(run, { ok: now(), okBy: by, quiet: when !== 'now' && restartLeft(run) });
      const names = run.quiet ? working() : [];
      if (names.length) hold(run, names);
      else await deploy(run);
      return slim(run);
    },
    // every few seconds: start what was waiting for quiet
    queueWith(q) { queue = q; },
    // the check runs under way, which count against the limits
    // deleted for good (data-delete.js). A workspace's logs go with its volume
    purge({ projects }) {
      for (const run of state.runs.filter((r) => projects.has(r.project))) { if (ACTIVE.includes(run.state)) end(run, 'stopped', 'Deleted.'); if (!placeFor || onServer(run.project)) local.pipeForget(run.id); }
      state.runs = state.runs.filter((r) => !projects.has(r.project));
      for (const id of projects) delete state.pipelines[id];
      save();
    },
    // finished runs older than `before` in these projects (data-delete.js); `logs`: only their step logs. `dry`: how many
    clear({ projects, before, logs = false, dry = false }) {
      const old = state.runs.filter((r) => projects.has(r.project) && r.created < before && !ACTIVE.includes(r.state) && !(logs && r.cleared));
      if (dry) return old.length;
      for (const run of old) { forget(run); run.cleared = true; }
      if (!logs) state.runs = state.runs.filter((r) => !old.includes(r));
      if (old.length) save();
      return old.length;
    },
    running: () => state.runs.filter((r) => ['preparing', 'checking'].includes(r.state)).map(jobOf),
    // a removed or suspended person's runs that wait for their turn
    queuedFor: (user) => state.runs.filter((x) => x.user === user && x.state === 'queued').length,
    // their runs that have not reached the deploy, and those of their own projects: nothing more of them runs
    async stopFor(user) {
      const own = (r) => { const p = project(r.project); return !!p && !p.team && p.by === user; };
      for (const r of state.runs.filter((x) => (x.user === user || own(x)) && ['queued', 'preparing', 'checking'].includes(x.state))) {
        const going = r.steps.filter((s) => s.state === 'running');
        end(r, 'stopped', 'Whoever started it was removed or suspended.');
        // a team project's workspace is reached as anyone who still may; a person's own is stopped whole (removal.js)
        try { if (going.length && (project(r.project)?.team || onServer(r.project))) { const w = await workAt({ ...r, user: '', okBy: '' }); for (const s of going) await w.pipeStop(r.id, s.id); } }
        catch (e) { console.error(`pipelines: ${e.message}`); }
        advance(r.project);
      }
      save();
    },
    async quiet() {
      for (const id of new Set(state.runs.filter((r) => r.state === 'queued').map((r) => r.project))) advance(id); // also after a restart
      for (const run of state.runs.filter((r) => r.state === 'quiet')) {
        if (holding.has(run.id) || run.state !== 'quiet') continue;
        const names = working();
        if (names.length) { hold(run, names); continue; }
        holding.add(run.id);
        try { await deploy(run); }
        catch (e) { if (run.state === 'waiting') tell('blocked', run, 'Needs you', e.message); }
        finally { holding.delete(run.id); }
      }
    },
    async stop(id) {
      const run = get(id);
      if (!ACTIVE.includes(run.state)) throw fail(409, 'This run is over.');
      const going = run.steps.filter((s) => s.state === 'running');
      end(run, 'stopped', 'Stopped.');
      const held = !busy.has(run.project); // keep the copy until its command is gone
      if (held) busy.add(run.project);
      try { if (going.length) { const w = await workAt(run); for (const s of going) await w.pipeStop(run.id, s.id); } }
      finally { if (held) busy.delete(run.project); }
      advance(run.project);
      return slim(run);
    },
    // step: the one whose log is open, sent long; a failed one long enough to find what went wrong in; the others send their end. ok: also what the OK dialog shows
    async detail(id, { step = '', ok = true, see = unseen } = {}) {
      const run = get(id);
      for (const s of run.steps) await settle(run, s).catch((e) => console.error(e.message));
      const next = nextOf(run);
      return { ...slim(run, see), label: project(run.project)?.label || run.project,
        next: next && { id: next.id, ticket: next.ticket, n: next.n, title: next.title },
        // shortcut: the end of a log only (200,000 characters); the whole file is in the run's folder
        steps: await Promise.all(run.steps.map(async ({ command, ...s }) => ({ ...s, log: s.state === 'waiting' ? '' : await tail(run, s, s.id === step ? 200_000 : s.state === 'failed' ? 50_000 : 4000) }))),
        ...(ok && run.state === 'waiting' ? { restarts: restartLeft(run), working: restartLeft(run) ? listed(working(), see) : [], warnings: await warnings(run), prs: contained(run), deploy: run.steps.filter((s) => s.group === 'deploy').map(({ name, command }) => ({ name, command })) } : { warnings: [] }) };
    },
    // the newest run of each ticket, for its card
    byTicket: () => Object.fromEntries([...state.runs].reverse().filter((r) => r.ticket).map((r) => [r.ticket, { id: r.id, state: r.state }])),
    // what merging a pull request of this project starts, or ''
    startsOn: (projectId) => (state.pipelines[projectId] && homebot && key ? project(projectId)?.label || projectId : ''),
    // runs waiting for your OK, for the board's count
    waiting: () => state.runs.filter((r) => r.state === 'waiting').map((r) => ({ id: r.ticket || r.id, name: titled(r), line: r.line || 'Waiting for your OK to deploy.', state: 'needs', project: r.project })),
    // every minute or so: commands that ended while Prefect was not asking
    sweep: () => { for (const r of state.runs) for (const s of r.steps) settle(r, s).catch((e) => console.error(e.message)); },

    projectOf: (id) => get(id).project,
    // what Prefect calls, as for a ticket
    runId: (id) => get(id).runId,
    order(id) {
      const run = get(id), group = run.state === 'deploying' ? 'deploy' : 'check';
      const steps = run.steps.filter((s) => s.group === group);
      return { steps: steps.map((s, i) => ({ id: s.id, name: s.name, after: i ? [steps[i - 1].id] : [] })) };
    },
    start: (id, stepId) => api.status(id, stepId), // no gate: the OK is between the two Prefect runs
    async status(id, stepId) {
      const run = get(id), step = run.steps.find((s) => s.id === stepId);
      if (!step) throw fail(404, 'No such step.');
      await settle(run, step);
      const mine = run.steps.filter((s) => s.group === step.group);
      if (step.state === 'waiting' && run.state === phase[step.group] && mine.slice(0, mine.indexOf(step)).every((s) => s.state === 'done')) {
        const names = run.quiet && step.restarts ? working() : []; // a chat may have started since
        if (names.length) hold(run, names); else await begin(run, step);
      }
      // 'later' ends this Prefect run without failing it; another is started once it is quiet
      if (step.group === 'deploy' && run.state === 'quiet' && step.state !== 'done') return { state: 'later', line: run.line, name: step.name };
      const over = step.state === 'done' || step.state === 'failed' || run.state !== phase[step.group];
      const said = step.state === 'done' ? 'done' : over ? 'failed' : step.state;
      return { state: said, line: step.line || (said === 'failed' ? run.line : ''), name: step.name };
    },
  };
  return api;
}
