// The old apps: one shared Prefect worker runs them all. New apps are on the platform (app-box.js, app-api.js); these keep
// running until they are moved there, and the Board's own flow (runTask) stays here.
import { traceparent } from '../lib/trace.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askUrl, notifyKey, runKey } from './ask.js';
import { fail } from './check.js';
import { managerClient } from './manager-client.js';
import { readOwn, trashIn, writeOwn } from './safe-fs.js';

export const ID_RE = /^[a-z][a-z0-9-]{1,40}$/;
export const SECRET_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const NOTIFY_MAX = 10; // notifications an app may send in an hour
export const CALL_MAX = 30; // calls an app's webhook takes in a minute
export const HOOK_BODY = 200_000; // what a webhook call may carry
export const HOOK_RE = /^[A-Za-z0-9_-]{43}$/;
export const UI_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,80}(\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,80}){0,3}$/; // no hidden names, no "..", at most 4 deep
const clip = (s, n = 6000) => (s.length > n ? `… (cut)\n${s.slice(-n)}` : s);

// one call to Prefect's API; `auth` is the user:password its server is started with (prefect/docker-compose.yml)
export const prefectClient = (api, fetcher = globalThis.fetch, auth = process.env.PREFECT_API_AUTH_STRING || '') => async function pf(p, body, method = body === undefined ? 'GET' : 'POST') {
  const headers = { 'content-type': 'application/json', ...(auth ? { authorization: `Basic ${Buffer.from(auth).toString('base64')}` } : {}) };
  for (let attempt = 1; ; attempt++) {
    let r;
    try { r = await fetcher(`${api}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) }); }
    catch { throw fail(503, 'Prefect is not running. Start it with: docker compose --env-file ~/.config/homebot/agents.env -f prefect/docker-compose.yml up -d'); }
    if (r.status === 503 && attempt < 4) { await new Promise((ok) => setTimeout(ok, 1000 * attempt)); continue; } // its SQLite file is briefly busy
    if (r.status === 204) return null;
    if (r.status === 401) throw fail(502, 'Prefect refused the sign-in. Set the same PREFECT_API_AUTH_STRING for it and for the agent service (see the guide).');
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(r.status === 404 ? 404 : 502, `Prefect: ${typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail || data).slice(0, 300)}`);
    return data;
  }
};

// what an app may send to the user's phone and Homebot; the app platform holds its apps to the same
export function hourly(now = Date.now) {
  const sent = new Map(); // app id: when it was let through in the last hour
  return (id) => {
    const at = now(), recent = (sent.get(id) || []).filter((t) => t > at - 3600_000);
    if (recent.length >= NOTIFY_MAX) return false;
    sent.set(id, [...recent, at]);
    return true;
  };
}
export function appNotifier(notices, now = Date.now) {
  const allow = hourly(now);
  return (m, id, { title, text = '', link = '' }) => {
    if (typeof title !== 'string' || !title.trim() || typeof text !== 'string' || typeof link !== 'string') throw fail(400, 'Send a title, and optionally text and link.');
    if (link && !/^\/(\?.*)?$/.test(link)) throw fail(400, 'A link opens a Homebot page, like "/?app=my-app".');
    if (m.muted) return { sent: false, why: 'this app’s notifications are off' };
    if (!allow(id)) return { sent: false, why: `an app can send ${NOTIFY_MAX} an hour` };
    notices?.add({ kind: 'apps', title: `${m.name}: ${title.trim().slice(0, 100)}`, text, url: link || `/?app=${id}`, app: id });
    return { sent: true };
  };
}

export function createApps({
  dir = process.env.HOMEBOT_APPS || path.join(os.homedir(), '.config', 'homebot', 'apps'),
  api = process.env.PREFECT_API || 'http://127.0.0.1:4200/prefect/api',
  homebot = askUrl(), key = process.env.ASK_KEY || '', notices = null, now = Date.now,
  fetcher = globalThis.fetch,
  engine = managerClient(), // the workspace manager, which alone talks to Docker
} = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const pf = prefectClient(api, fetcher);

  const appDir = (id) => { if (!ID_RE.test(id || '')) throw fail(400, 'An app id is lowercase letters, digits and dashes, starting with a letter (2 to 41 characters).'); return path.join(dir, id); };
  // the old apps' folders are mounted read-write into the shared worker, so no link in them is followed
  const read = (id, name) => { try { return readOwn(appDir(id), path.join(appDir(id), name)); } catch { return ''; } };
  const write = (id, name, text) => writeOwn(appDir(id), path.join(appDir(id), name), text);
  const manifest = (id) => { try { return JSON.parse(read(id, 'app.json')); } catch { return null; } };

  // `from homebot import notify`: each app's copy of notify.py holds its own key, which can only send that app's notifications
  const helper = fs.readFileSync(new URL('./notify.py', import.meta.url), 'utf8');
  const writeHelper = (id) => write(id, 'homebot.py', homebot && key
    ? helper.replace('URL = ""', `URL = "${homebot}/notify/${id}"`).replace('KEY = ""', `KEY = "${notifyKey(key, id)}"`) : helper);
  for (const id of fs.readdirSync(dir)) if (manifest(id)) try { writeHelper(id); } catch {} // so a changed ASK_KEY reaches the apps; a folder it cannot write must not stop the service
  const send = appNotifier(notices, now);

  const uiDir = (id) => path.join(appDir(id), 'ui');
  // walked by hand: a recursive readdir enters linked folders. A link is neither a file nor a directory here.
  const walk = (folder) => fs.readdirSync(folder, { withFileTypes: true }).flatMap((f) => f.isDirectory() ? walk(path.join(folder, f.name)) : f.isFile() ? [path.join(folder, f.name)] : []);
  const uiFiles = (id) => { try { return fs.lstatSync(uiDir(id)).isSymbolicLink() ? [] : walk(uiDir(id)).map((f) => path.relative(uiDir(id), f)).sort(); } catch { return []; } };

  const deployments = async () => (await pf('/deployments/filter', { deployments: { tags: { all_: ['homebot-app'] } }, limit: 200 })) || [];
  const deploymentOf = async (id) => { appDir(id); const d = (await deployments()).find((x) => x.name === id); if (!d) throw fail(404, `There is no app called ${id}.`); return d; };
  const brief = (r, names = null) => r && { ...(names ? { app: names.get(r.deployment_id) } : {}), id: r.id, state: r.state?.type, name: r.state?.name, at: Date.parse(r.start_time || r.expected_start_time || r.created) || 0, seconds: Math.round(r.total_run_time || 0), message: (r.state?.message || '').slice(0, 300),
    run: r.name || '', flow: r.flow_id || '', deploymentId: r.deployment_id || '', params: Object.keys(r.parameters || {}).length };
  const DONE = ['COMPLETED', 'FAILED', 'CRASHED', 'RUNNING', 'PENDING', 'CANCELLING', 'CANCELLED'];

  const hooks = new Map(); // app id: when its webhook was called in the last minute

  const api_ = {
    // the apps not moved to the platform yet, by their folders
    ids: () => fs.readdirSync(dir).filter((id) => ID_RE.test(id) && manifest(id)),
    manifest,
    async list() {
      const list = await deployments();
      if (!list.length) return [];
      const ids = list.map((d) => d.id);
      const [recent, upcoming] = await Promise.all([
        pf('/flow_runs/filter', { deployments: { id: { any_: ids } }, flow_runs: { state: { type: { any_: ['COMPLETED', 'FAILED', 'CRASHED', 'RUNNING', 'CANCELLED'] } } }, sort: 'START_TIME_DESC', limit: 200 }),
        pf('/flow_runs/filter', { deployments: { id: { any_: ids } }, flow_runs: { state: { type: { any_: ['SCHEDULED'] } } }, sort: 'EXPECTED_START_TIME_ASC', limit: 200 }),
      ]);
      return list.map((d) => {
        const m = manifest(d.name) || {};
        const sc = (d.schedules || [])[0];
        return { id: d.name, deployment: d.id, name: m.name || d.name, description: m.description || d.description || '', cron: sc?.schedule?.cron || m.cron || '', timezone: sc?.schedule?.timezone || m.timezone || '',
          active: !d.paused && (!sc || sc.active !== false), paused: !!d.paused, secrets: m.secrets || [], last: brief(recent.find((r) => r.deployment_id === d.id)),
          next: Date.parse(upcoming.find((r) => r.deployment_id === d.id)?.expected_start_time) || 0 };
      }).sort((a, b) => a.name.localeCompare(b.name));
    },
    async get(id, { withUi = false } = {}) {
      const d = await deploymentOf(id);
      const runs = (await pf('/flow_runs/filter', { deployments: { id: { any_: [d.id] } }, sort: 'START_TIME_DESC', limit: 20 })).map((r) => brief(r));
      const m = manifest(id) || { id, name: id }; // withUi is an agent asking: the webhook's address is not for its chat
      return { ...m, ...(withUi && m.hook ? { hook: 'on' } : {}), deployment: d.id, paused: !!d.paused, schedules: d.schedules, parameterSchema: d.parameter_openapi_schema?.properties || {}, parameters: d.parameters || {},
        code: read(id, 'main.py'), requirements: read(id, 'requirements.txt'), runs, uiFiles: uiFiles(id),
        ...(withUi ? { uiCode: Object.fromEntries(uiFiles(id).map((f) => [f, read(id, path.join('ui', f))])) } : {}) };
    },
    async run(id, parameters = {}, { message = 'Started by hand', max = 20_000 } = {}) {
      const d = await deploymentOf(id);
      if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters) || JSON.stringify(parameters).length > max) throw fail(400, 'parameters is an object.');
      const r = await pf(`/deployments/${d.id}/create_flow_run`, { parameters, state: { type: 'SCHEDULED', name: 'Scheduled', message } });
      return { run: r.id };
    },
    // a call to the app's webhook, from a caller that is not signed in: the token is all it has, and starting this app all it can do
    async hooked(id, token, raw = '') {
      const m = ID_RE.test(id || '') ? manifest(id) : null;
      if (!m?.hook || !HOOK_RE.test(token || '') || !crypto.timingSafeEqual(Buffer.from(m.hook), Buffer.from(token))) throw fail(404, 'Not found.');
      const at = now(), recent = (hooks.get(id) || []).filter((t) => t > at - 60_000);
      if (recent.length >= CALL_MAX) throw fail(429, `A webhook may be called ${CALL_MAX} times a minute.`);
      hooks.set(id, [...recent, at]);
      const d = await deploymentOf(id);
      if (d.paused) throw fail(409, 'This app is turned off.');
      // Prefect would cancel a second run without a word; the caller should know, so it can try again
      const going = await pf('/flow_runs/filter', { deployments: { id: { any_: [d.id] } }, flow_runs: { state: { type: { any_: ['RUNNING', 'PENDING'] } } }, limit: 1 });
      if (going.length) throw fail(409, 'This app is still running. Try again when it has finished.');
      let sent; try { sent = JSON.parse(raw || '{}'); } catch {}
      const payload = sent && typeof sent === 'object' && !Array.isArray(sent) ? sent : { text: raw };
      return api_.run(id, d.parameter_openapi_schema?.properties?.payload ? { payload } : {}, { message: 'Started by its webhook', max: HOOK_BODY * 2 });
    },
    // one run: its steps with their states, and its log
    async runDetail(runId) {
      if (!/^[0-9a-f-]{36}$/.test(runId || '')) throw fail(400, 'Bad run.');
      const [run, tasks, logs] = await Promise.all([pf(`/flow_runs/${runId}`), pf('/task_runs/filter', { flow_runs: { id: { any_: [runId] } }, sort: 'EXPECTED_START_TIME_ASC', limit: 200 }),
        pf('/logs/filter', { logs: { flow_run_id: { any_: [runId] } }, sort: 'TIMESTAMP_ASC', limit: 200 })]);
      const [flow, dep] = await Promise.all([run.flow_id ? pf(`/flows/${run.flow_id}`).catch(() => null) : null, run.deployment_id ? pf(`/deployments/${run.deployment_id}`).catch(() => null) : null]);
      return { ...brief(run), flowName: flow?.name || '', deployment: dep?.name || '', app: (dep?.tags || []).includes('homebot-app') ? dep.name : '', parameters: run.parameters || {},
        steps: tasks.map((t) => ({ name: t.name.replace(/-[0-9a-f]{3}$/, ''), state: t.state?.type, seconds: Math.round(t.total_run_time || 0), runs: t.run_count, at: Date.parse(t.start_time || t.expected_start_time) || 0 })),
        logs: logs.map((l) => ({ at: Date.parse(l.timestamp), level: l.level, logger: l.name, message: String(l.message).slice(0, 2000) })) };
    },
    // everything the dashboard shows: recent runs, what is due next, how many steps ran and failed, and whether the worker is polling
    async overview(seconds = 86400) {
      const window = [86400, 604800, 2592000].includes(Number(seconds)) ? Number(seconds) : 86400;
      const since = new Date(Date.now() - window * 1000).toISOString();
      const ds = await deployments();
      const names = new Map(ds.map((d) => [d.id, d.name]));
      const ids = ds.map((d) => d.id);
      const worker_ = async () => {
        try {
          const ws = await pf('/work_pools/homebot/workers/filter', {});
          const best = ws.filter((w) => w.status === 'ONLINE').sort((a, b) => Date.parse(b.last_heartbeat_time) - Date.parse(a.last_heartbeat_time))[0];
          return { online: !!best, polled: Date.parse((best || ws[0] || {}).last_heartbeat_time) || 0 };
        } catch { return { online: false, polled: 0 }; }
      };
      if (!ids.length) return { window, runs: [], upcoming: [], steps: { total: 0, failed: 0 }, worker: await worker_() };
      const mine = { deployments: { id: { any_: ids } } };
      const [runs, upcoming, worker] = await Promise.all([
        pf('/flow_runs/filter', { ...mine, flow_runs: { expected_start_time: { after_: since }, state: { type: { any_: ['COMPLETED', 'FAILED', 'CRASHED', 'RUNNING', 'PENDING', 'CANCELLING', 'CANCELLED'] } } }, sort: 'EXPECTED_START_TIME_ASC', limit: 200 }),
        pf('/flow_runs/filter', { ...mine, flow_runs: { state: { type: { any_: ['SCHEDULED'] } } }, sort: 'EXPECTED_START_TIME_ASC', limit: 20 }),
        worker_(),
      ]);
      const filter = { flow_runs: { id: { any_: runs.map((r) => r.id) } } };
      const [total, failed] = runs.length ? await Promise.all([pf('/task_runs/count', filter), pf('/task_runs/count', { ...filter, task_runs: { state: { type: { any_: ['FAILED', 'CRASHED'] } } } })]) : [0, 0];
      return { window, runs: runs.map((r) => brief(r, names)), upcoming: upcoming.map((r) => brief(r, names)), steps: { total, failed }, worker };
    },
    // every Prefect flow, not only Homebot's apps: its last and next run, its deployments and its recent activity
    async flows() {
      const [flows, deps, recent, upcoming] = await Promise.all([pf('/flows/filter', { limit: 200 }), pf('/deployments/filter', { limit: 200 }),
        pf('/flow_runs/filter', { flow_runs: { state: { type: { any_: DONE } } }, sort: 'START_TIME_DESC', limit: 200 }), // shortcut: the newest 200 runs across all flows feed the activity bars; query per flow when there are many busy flows
        pf('/flow_runs/filter', { flow_runs: { state: { type: { any_: ['SCHEDULED'] } } }, sort: 'EXPECTED_START_TIME_ASC', limit: 200 })]);
      return flows.map((f) => {
        const mine = recent.filter((r) => r.flow_id === f.id);
        return { id: f.id, name: f.name, created: Date.parse(f.created) || 0, tags: f.tags || [],
          deployments: deps.filter((d) => d.flow_id === f.id).map((d) => ({ id: d.id, name: d.name, app: (d.tags || []).includes('homebot-app') ? d.name : '' })),
          last: brief(mine[0]), next: brief(upcoming.find((r) => r.flow_id === f.id)), activity: mine.slice(0, 20).reverse().map((r) => brief(r)) };
      }).sort((a, b) => a.name.localeCompare(b.name));
    },
    // every flow run in a window (optionally one flow's), newest first, with names and task counts, as Prefect's Runs page lists them
    async runs(seconds = 604800, flowId = '') {
      const window = [86400, 604800, 2592000].includes(Number(seconds)) ? Number(seconds) : 604800;
      if (flowId && !/^[0-9a-f-]{36}$/.test(flowId)) throw fail(400, 'Bad flow.');
      const since = new Date(Date.now() - window * 1000).toISOString();
      const [list, flows, deps] = await Promise.all([
        pf('/flow_runs/filter', { flow_runs: { expected_start_time: { after_: since, before_: new Date().toISOString() } }, ...(flowId ? { flows: { id: { any_: [flowId] } } } : {}), sort: 'EXPECTED_START_TIME_DESC', limit: 200 }),
        pf('/flows/filter', { limit: 200 }), pf('/deployments/filter', { limit: 200 })]);
      const tasks = list.length ? await pf('/ui/flow_runs/count-task-runs', { flow_run_ids: list.map((r) => r.id) }) : {};
      const flowName = new Map(flows.map((f) => [f.id, f.name]));
      const dep = new Map(deps.map((d) => [d.id, d]));
      return { window, runs: list.map((r) => ({ ...brief(r), flowName: flowName.get(r.flow_id) || '', deployment: dep.get(r.deployment_id)?.name || '',
        app: (dep.get(r.deployment_id)?.tags || []).includes('homebot-app') ? dep.get(r.deployment_id).name : '', tasks: tasks[r.id] || 0 })) };
    },
    // the app page's Notifications switch: off keeps back what the app sends and its failed runs
    mute(id, muted) {
      const m = manifest(id); if (!m) throw fail(404, `There is no app called ${id}.`);
      write(id, 'app.json', JSON.stringify({ ...m, muted }, null, 2));
    },
    // what an app's own program sends (notify.py)
    notify(id, message) {
      const m = manifest(id); if (!m) throw fail(404, `There is no app called ${id}.`);
      return send(m, id, message);
    },
    async pause(id, paused) { const d = await deploymentOf(id); await pf(`/deployments/${d.id}/${paused ? 'pause' : 'resume'}_deployment`, {}); },
    async remove(id) {
      const d = await deploymentOf(id);
      await pf(`/deployments/${d.id}`, undefined, 'DELETE');
      const from = appDir(id);
      const trash = trashIn(dir);
      if (fs.existsSync(from)) fs.renameSync(from, path.join(trash, `${id}-${Date.now()}`));
    },
    // Removes the block older versions filled with ASK_KEY itself, which every app of the shared worker could read
    async dropOldKey() {
      const old = (await pf('/block_documents/filter', { block_types: { slug: { any_: ['secret'] } }, limit: 200 })).find((d) => d.name === 'homebot-task-key');
      if (old) await pf(`/block_documents/${old.id}`, undefined, 'DELETE');
      return !!old;
    },
    // secrets are Prefect Secret blocks; only the task flow's key is written now
    async setSecret(name, value) {
      if (!SECRET_RE.test(name || '')) throw fail(400, 'A secret’s name is lowercase letters, digits and dashes.');
      if (typeof value !== 'string' || !value || value.length > 20_000) throw fail(400, 'Give the secret’s value.');
      const type = await pf('/block_types/slug/secret');
      const [schema] = await pf('/block_schemas/filter', { block_schemas: { block_type_id: { any_: [type.id] } }, limit: 1 });
      const existing = (await pf('/block_documents/filter', { block_types: { slug: { any_: ['secret'] } }, limit: 200 })).find((d) => d.name === name);
      if (existing) await pf(`/block_documents/${existing.id}`, { data: { value }, merge_existing_data: false }, 'PATCH');
      else await pf('/block_documents/', { name, data: { value }, block_schema_id: schema.id, block_type_id: type.id });
    },
    // calls `onFailed({ app, run })` once for each run that fails from now on, except a muted app's
    watch(onFailed, every = 60_000) {
      const seen = new Set(), allow = hourly(now); let since = new Date().toISOString();
      const tick = async () => {
        const from = since; since = new Date().toISOString();
        try {
          const ds = await deployments(); if (!ds.length) return;
          const failed = await pf('/flow_runs/filter', { deployments: { id: { any_: ds.map((d) => d.id) } }, flow_runs: { state: { type: { any_: ['FAILED', 'CRASHED'] } }, end_time: { after_: from } }, limit: 50 });
          for (const r of failed) if (!seen.has(r.id)) { seen.add(r.id); const app = ds.find((d) => d.id === r.deployment_id)?.name || 'app'; if (!manifest(app)?.muted && allow(app)) onFailed({ app, run: brief(r) }); }
        } catch {}
      };
      const timer = setInterval(tick, every); timer.unref?.();
      return () => clearInterval(timer);
    },
    // Tasks' flow: deployed from task-flow.py when it is missing or changed, then started for one task
    async runTask(parameters, key, run) {
      const id = 'homebot-task', target = path.join(dir, id);
      const code = fs.readFileSync(new URL('./task-flow.py', import.meta.url), 'utf8');
      const find = async () => ((await pf('/deployments/filter', { deployments: { tags: { all_: [id] } }, limit: 1 })) || [])[0];
      let d = await find();
      if (!d || read(id, 'main.py') !== code) {
        fs.mkdirSync(target, { recursive: true });
        write(id, 'main.py', code);
        write(id, 'prefect.yaml', JSON.stringify({ name: id, 'prefect-version': '3.0.0', // httpx and prefect are in the image
          pull: [{ 'prefect.deployments.steps.set_working_directory': { directory: `/apps/${id}` } }],
          deployments: [{ name: id, description: 'Runs the steps of a Homebot task', entrypoint: 'main.py:run', work_pool: { name: 'homebot' }, parameters: {}, schedules: [], tags: [id] }] }, null, 2));
        const r = await engine('app.deployOld', { id });
        if (r.code) throw fail(502, `Deploying the task flow failed:\n${clip(r.out, 3000)}`);
        d = await find();
        if (!d) throw fail(502, 'The task flow was deployed but Prefect does not list it.');
      }
      // never ASK_KEY itself: apps can read this. The flow removes it when the run ends (task-flow.py).
      await api_.setSecret(`homebot-run-${parameters.task.replace('_', '-')}`, runKey(key, parameters.task, run));
      const trace = traceparent(); // the flow sends it back with each call about its steps
      const r = await pf(`/deployments/${d.id}/create_flow_run`, { parameters: trace ? { ...parameters, traceparent: trace } : parameters, state: { type: 'SCHEDULED', name: 'Scheduled', message: 'Task' } });
      return { run: r.id };
    },
  };
  return api_;
}
