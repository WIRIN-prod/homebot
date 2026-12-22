// The old apps: one shared Prefect worker runs them all. New apps are on the platform (app-box.js, app-api.js); these keep
// running until they are moved there, and the Board's own flow (runTask) stays here.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askUrl, notifyKey } from './ask.js';
import { fail } from './check.js';

export const ID_RE = /^[a-z][a-z0-9-]{1,40}$/;
export const SECRET_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const NOTIFY_MAX = 10; // notifications an app may send in an hour
export const CALL_MAX = 30; // calls a page may make to its app in a minute; its webhook has as many of its own
export const HOOK_BODY = 200_000; // what a webhook call may carry
export const HOOK_RE = /^[A-Za-z0-9_-]{43}$/;
const UI_TYPES = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json', svg: 'image/svg+xml', txt: 'text/plain; charset=utf-8' };
export const UI_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,80}(\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,80}){0,3}$/; // no hidden names, no "..", at most 4 deep
const RESULT = 'HOMEBOT_RESULT ';
const FINAL = ['COMPLETED', 'FAILED', 'CRASHED', 'CANCELLED'];
const clip = (s, n = 6000) => (s.length > n ? `… (cut)\n${s.slice(-n)}` : s);

// one call to Prefect's API
export const prefectClient = (api, fetcher = globalThis.fetch) => async function pf(p, body, method = body === undefined ? 'GET' : 'POST') {
  for (let attempt = 1; ; attempt++) {
    let r;
    try { r = await fetcher(`${api}${p}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) }); }
    catch { throw fail(503, 'Prefect is not running. Start it with: docker compose -f prefect/docker-compose.yml up -d'); }
    if (r.status === 503 && attempt < 4) { await new Promise((ok) => setTimeout(ok, 1000 * attempt)); continue; } // its SQLite file is briefly busy
    if (r.status === 204) return null;
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(r.status === 404 ? 404 : 502, `Prefect: ${typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail || data).slice(0, 300)}`);
    return data;
  }
};

// what an app may send to the user's phone and Homebot; the app platform holds its apps to the same
export function appNotifier(notices, now = Date.now) {
  const sent = new Map(); // app id: when it sent its notifications of the last hour
  return (m, id, { title, text = '', link = '' }) => {
    if (typeof title !== 'string' || !title.trim() || typeof text !== 'string' || typeof link !== 'string') throw fail(400, 'Send a title, and optionally text and link.');
    if (link && !/^\/(\?.*)?$/.test(link)) throw fail(400, 'A link opens a Homebot page, like "/?app=my-app".');
    if (m.muted) return { sent: false, why: 'this app’s notifications are off' };
    const at = now(), recent = (sent.get(id) || []).filter((t) => t > at - 3600_000);
    if (recent.length >= NOTIFY_MAX) return { sent: false, why: `an app can send ${NOTIFY_MAX} an hour` };
    sent.set(id, [...recent, at]);
    notices?.add({ kind: 'apps', title: `${m.name}: ${title.trim().slice(0, 100)}`, text, url: link || `/?app=${id}` });
    return { sent: true };
  };
}

// served at /apps/<id>/homebot.js: what an app's page calls its backend with
export const PAGE_HELPER = `// Homebot's helper for an app's page. homebot.call(parameters) runs the app with them and gives back what run returned.
(() => {
  const api = '/agents/api/apps/' + location.pathname.split('/')[2] + '/call';
  async function ask(url, body) {
    const r = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Homebot answered ' + r.status);
    return data;
  }
  window.homebot = {
    async call(parameters = {}) {
      let d = await ask(api, { parameters });
      while (d.pending) d = await ask(api + '/' + d.run); // Homebot waits a while on each ask
      if (d.error) throw Object.assign(new Error(d.error), { run: d.run, logs: d.logs });
      return 'result' in d ? d.result : { state: d.state, logs: d.logs };
    },
  };
})();
`;

export function createApps({
  dir = process.env.HOMEBOT_APPS || path.join(os.homedir(), '.config', 'homebot', 'apps'),
  api = process.env.PREFECT_API || 'http://127.0.0.1:4200/prefect/api',
  worker = process.env.PREFECT_WORKER || 'homebot-apps-worker',
  homebot = askUrl(), key = process.env.ASK_KEY || '', notices = null, now = Date.now,
  fetcher = globalThis.fetch,
  exec = (cmd, args, opts) => new Promise((resolve) => execFile(cmd, args, { maxBuffer: 4_000_000, ...opts }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: `${stdout}${stderr}` }))),
} = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const pf = prefectClient(api, fetcher);

  const appDir = (id) => { if (!ID_RE.test(id || '')) throw fail(400, 'An app id is lowercase letters, digits and dashes, starting with a letter (2 to 41 characters).'); return path.join(dir, id); };
  const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  const manifest = (id) => { try { return JSON.parse(read(path.join(appDir(id), 'app.json'))); } catch { return null; } };

  // `from homebot import notify`: each app's copy of notify.py holds its own key, which can only send that app's notifications
  const helper = fs.readFileSync(new URL('./notify.py', import.meta.url), 'utf8');
  const writeHelper = (folder, id) => fs.writeFileSync(path.join(folder, 'homebot.py'), id && homebot && key
    ? helper.replace('URL = ""', `URL = "${homebot}/notify/${id}"`).replace('KEY = ""', `KEY = "${notifyKey(key, id)}"`) : helper);
  for (const id of fs.readdirSync(dir)) if (manifest(id)) try { writeHelper(appDir(id), id); } catch {} // so a changed ASK_KEY reaches the apps; a folder it cannot write must not stop the service
  const send = appNotifier(notices, now);

  const uiDir = (id) => path.join(appDir(id), 'ui');
  const hasUi = (id) => { try { return fs.statSync(path.join(uiDir(id), 'index.html')).isFile(); } catch { return false; } };
  const uiFiles = (id) => { try { return fs.readdirSync(uiDir(id), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(uiDir(id), path.join(f.parentPath ?? f.path, f.name))).sort(); } catch { return []; } };

  const deployments = async () => (await pf('/deployments/filter', { deployments: { tags: { all_: ['homebot-app'] } }, limit: 200 })) || [];
  const deploymentOf = async (id) => { appDir(id); const d = (await deployments()).find((x) => x.name === id); if (!d) throw fail(404, `There is no app called ${id}.`); return d; };
  const brief = (r, names = null) => r && { ...(names ? { app: names.get(r.deployment_id) } : {}), id: r.id, state: r.state?.type, name: r.state?.name, at: Date.parse(r.start_time || r.expected_start_time || r.created) || 0, seconds: Math.round(r.total_run_time || 0), message: (r.state?.message || '').slice(0, 300),
    run: r.name || '', flow: r.flow_id || '', deploymentId: r.deployment_id || '', params: Object.keys(r.parameters || {}).length };
  const DONE = ['COMPLETED', 'FAILED', 'CRASHED', 'RUNNING', 'PENDING', 'CANCELLING', 'CANCELLED'];

  // waits for a run to finish; then what it handed to result(), or its error, or its state and last log lines
  const calls = new Map(); // app id: when its page called it in the last minute
  const hooks = new Map(); // app id: when its webhook was called in the last minute
  async function settle(id, run, wait) {
    const until = Date.now() + wait;
    let r = await pf(`/flow_runs/${run}`);
    while (!FINAL.includes(r.state?.type) && Date.now() < until) { await new Promise((ok) => setTimeout(ok, 1000)); r = await pf(`/flow_runs/${run}`); }
    const state = r.state?.type || 'PENDING';
    if (!FINAL.includes(state)) return { run, pending: true, state };
    const lines = async () => (await pf('/logs/filter', { logs: { flow_run_id: { any_: [run] } }, sort: 'TIMESTAMP_DESC', limit: 200 })) || [];
    let logs = await lines();
    // logs reach Prefect in batches, so the last ones can come a moment after the run is marked done
    for (let i = 0; state === 'COMPLETED' && !logs.some((l) => String(l.message).startsWith(RESULT)) && i < 3; i++) { await new Promise((ok) => setTimeout(ok, 1000)); logs = await lines(); }
    const found = logs.find((l) => String(l.message).startsWith(RESULT));
    if (state === 'COMPLETED' && found) {
      try { return { run, state, result: JSON.parse(String(found.message).slice(RESULT.length)) }; } catch {} // cut off or not JSON: fall through to the log lines
    }
    const tail = logs.filter((l) => !String(l.message).startsWith(RESULT)).slice(0, 20).reverse().map((l) => String(l.message).slice(0, 1000));
    if (state === 'COMPLETED') return { run, state, logs: tail };
    const why = state === 'CANCELLED' ? 'The run was cancelled; another run of this app may still have been going. Try again in a moment.' : (r.state?.message || `The run ended ${state.toLowerCase()}.`);
    return { run, state, error: why.slice(0, 2000), logs: tail };
  }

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
          active: !d.paused && (!sc || sc.active !== false), paused: !!d.paused, secrets: m.secrets || [], ui: hasUi(d.name), last: brief(recent.find((r) => r.deployment_id === d.id)),
          next: Date.parse(upcoming.find((r) => r.deployment_id === d.id)?.expected_start_time) || 0 };
      }).sort((a, b) => a.name.localeCompare(b.name));
    },
    async get(id, { withUi = false } = {}) {
      const d = await deploymentOf(id);
      const dir_ = appDir(id);
      const runs = (await pf('/flow_runs/filter', { deployments: { id: { any_: [d.id] } }, sort: 'START_TIME_DESC', limit: 20 })).map((r) => brief(r));
      const m = manifest(id) || { id, name: id }; // withUi is an agent asking: the webhook's address is not for its chat
      return { ...m, ...(withUi && m.hook ? { hook: 'on' } : {}), deployment: d.id, paused: !!d.paused, schedules: d.schedules, parameterSchema: d.parameter_openapi_schema?.properties || {}, parameters: d.parameters || {},
        code: read(path.join(dir_, 'main.py')), requirements: read(path.join(dir_, 'requirements.txt')), runs, ui: hasUi(id), uiFiles: uiFiles(id),
        ...(withUi ? { uiCode: Object.fromEntries(uiFiles(id).map((f) => [f, read(path.join(dir_, 'ui', f))])) } : {}) };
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
    // an app's own page asks its backend: run the flow with these settings and wait up to `wait` ms for what run returned
    async call(id, parameters = {}, { wait = 60_000 } = {}) {
      const at = now(), recent = (calls.get(id) || []).filter((t) => t > at - 60_000);
      if (recent.length >= CALL_MAX) throw fail(429, `An app's page may call it ${CALL_MAX} times a minute. Wait a moment.`);
      calls.set(id, [...recent, at]);
      const { run } = await api_.run(id, parameters);
      return settle(id, run, wait);
    },
    // a call that was still going: ask again with its run
    async callStatus(id, runId, { wait = 20_000 } = {}) {
      if (!/^[0-9a-f-]{36}$/.test(runId || '')) throw fail(400, 'Bad run.');
      const d = await deploymentOf(id);
      const r = await pf(`/flow_runs/${runId}`);
      if (r?.deployment_id !== d.id) throw fail(404, 'That run is not this app\'s.');
      return settle(id, runId, wait);
    },
    // a file of the app's front end, or null; only regular files inside its ui folder, never through a symlink
    uiFile(id, name) {
      if (!ID_RE.test(id || '') || !UI_NAME.test(name || '') || name.split('/').some((p) => p === '.' || p === '..')) return null;
      const type = UI_TYPES[name.split('.').pop().toLowerCase()];
      if (!type) return null;
      try {
        const root = uiDir(id);
        if (!fs.lstatSync(appDir(id)).isDirectory() || !fs.lstatSync(root).isDirectory()) return null; // lstat: a symlinked folder is not a folder
        const file = path.join(root, name);
        if (fs.realpathSync(file) !== path.join(fs.realpathSync(root), name) || !fs.lstatSync(file).isFile()) return null;
        return { body: fs.readFileSync(file), type };
      } catch { return null; }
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
      fs.writeFileSync(path.join(appDir(id), 'app.json'), JSON.stringify({ ...m, muted }, null, 2));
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
      fs.mkdirSync(path.join(dir, '.trash'), { recursive: true });
      if (fs.existsSync(from)) fs.renameSync(from, path.join(dir, '.trash', `${id}-${Date.now()}`));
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
      const seen = new Set(); let since = new Date().toISOString();
      const tick = async () => {
        const from = since; since = new Date().toISOString();
        try {
          const ds = await deployments(); if (!ds.length) return;
          const failed = await pf('/flow_runs/filter', { deployments: { id: { any_: ds.map((d) => d.id) } }, flow_runs: { state: { type: { any_: ['FAILED', 'CRASHED'] } }, end_time: { after_: from } }, limit: 50 });
          for (const r of failed) if (!seen.has(r.id)) { seen.add(r.id); const app = ds.find((d) => d.id === r.deployment_id)?.name || 'app'; if (!manifest(app)?.muted) onFailed({ app, run: brief(r) }); }
        } catch {}
      };
      const timer = setInterval(tick, every); timer.unref?.();
      return () => clearInterval(timer);
    },
    // Tasks' flow: deployed from task-flow.py when it is missing or changed, then started for one task
    async runTask(parameters, key) {
      const id = 'homebot-task', target = path.join(dir, id);
      const code = fs.readFileSync(new URL('./task-flow.py', import.meta.url), 'utf8');
      const find = async () => ((await pf('/deployments/filter', { deployments: { tags: { all_: [id] } }, limit: 1 })) || [])[0];
      let d = await find();
      if (!d || read(path.join(target, 'main.py')) !== code) {
        fs.mkdirSync(target, { recursive: true });
        fs.writeFileSync(path.join(target, 'main.py'), code);
        fs.writeFileSync(path.join(target, 'prefect.yaml'), JSON.stringify({ name: id, 'prefect-version': '3.0.0', // httpx and prefect are in the image
          pull: [{ 'prefect.deployments.steps.set_working_directory': { directory: `/apps/${id}` } }],
          deployments: [{ name: id, description: 'Runs the steps of a Homebot task', entrypoint: 'main.py:run', work_pool: { name: 'homebot' }, parameters: {}, schedules: [], tags: [id] }] }, null, 2));
        const r = await exec('docker', ['exec', '-w', `/apps/${id}`, worker, 'prefect', '--no-prompt', 'deploy', '--all'], { timeout: 120_000 });
        if (r.code) throw fail(502, `Deploying the task flow failed:\n${clip(r.out, 3000)}`);
        d = await find();
        if (!d) throw fail(502, 'The task flow was deployed but Prefect does not list it.');
      }
      await api_.setSecret('homebot-task-key', key); // every time, so a changed ASK_KEY reaches the flow
      const r = await pf(`/deployments/${d.id}/create_flow_run`, { parameters, state: { type: 'SCHEDULED', name: 'Scheduled', message: 'Task' } });
      return { run: r.id };
    },
  };
  return api_;
}
