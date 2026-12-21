// A stand-in for the Apps service, so browser tests and demos need no Prefect or docker.
import { createApps, GUIDE } from './apps.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// the demo app's own page: asks its backend for a city's forecast and shows what came back
const DEMO_UI = {
  'index.html': '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Morning weather</title><link rel="stylesheet" href="style.css"></head>\n'
    + '<body><main><h1>Morning weather</h1><form id="ask"><label for="city">City</label><input id="city" value="Delhi"><button>Get forecast</button></form><pre id="out" aria-live="polite"></pre></main>\n'
    + '<script src="homebot.js"></script><script src="app.js"></script></body></html>\n',
  'style.css': 'body { font: 16px system-ui, sans-serif; margin: 0; } main { max-width: 32rem; margin: 2rem auto; padding: 0 1rem; } form { display: flex; gap: .5rem; align-items: center; flex-wrap: wrap; } pre { white-space: pre-wrap; }\n',
  'app.js': "const out = document.getElementById('out');\n"
    + "document.getElementById('ask').addEventListener('submit', async (e) => {\n  e.preventDefault(); out.textContent = 'Asking…';\n"
    + "  try { const r = await homebot.call({ city: document.getElementById('city').value }); out.textContent = 'Forecast for ' + r.parameters.city + ' is ready.'; }\n"
    + "  catch (err) { out.textContent = 'Failed: ' + err.message; }\n});\n",
};

export function fakeApps({ demo = false, ...options } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-apps-'));
  const deployments = []; const runs = []; const blocks = []; const flows = [];
  const names = ['giga-jackalope', 'fragrant-fossa', 'neat-mouflon', 'calm-otter', 'brisk-heron'];
  let n = 0; const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const now = () => new Date().toISOString();
  const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const fetcher = async (u, { method = 'GET', body } = {}) => {
    const p = new URL(u).pathname.replace('/prefect/api', ''); const b = body ? JSON.parse(body) : {};
    if (p === '/deployments/filter') return json(deployments);
    if (p === '/flow_runs/filter') {
      const ids = b.deployments?.id?.any_; const fids = b.flows?.id?.any_; const types = b.flow_runs?.state?.type?.any_;
      return json(runs.filter((r) => (!ids || ids.includes(r.deployment_id)) && (!fids || fids.includes(r.flow_id)) && (!types || types.includes(r.state.type))).reverse());
    }
    let m;
    // a run hands back its settings through result(), as an app with a page would; { slow: ms } keeps it running that long
    if ((m = p.match(/^\/deployments\/([^/]+)\/create_flow_run$/))) { const r = { id: uuid(), finish: b.parameters?.slow ? Date.now() + Number(b.parameters.slow) : 0, name: names[runs.length % names.length], flow_id: deployments.find((d) => d.id === m[1]).flow_id, deployment_id: m[1], parameters: b.parameters, created: now(), start_time: now(), total_run_time: 2, state: b.parameters?.fail ? { type: 'FAILED', name: 'Failed', message: 'RuntimeError: boom' } : { type: b.parameters?.slow ? 'RUNNING' : 'COMPLETED', name: 'Completed', message: '' } }; runs.push(r); return json(r); }
    if ((m = p.match(/^\/deployments\/([^/]+)\/(pause|resume)_deployment$/))) { deployments.find((d) => d.id === m[1]).paused = m[2] === 'pause'; return json(null, 204); }
    if ((m = p.match(/^\/deployments\/([^/]+)\/schedules\/([^/]+)$/)) && method === 'DELETE') { const d = deployments.find((x) => x.id === m[1]); d.schedules = d.schedules.filter((x) => x.id !== m[2]); return json(null, 204); }
    if ((m = p.match(/^\/deployments\/([^/]+)$/)) && method === 'PATCH') { const d = deployments.find((x) => x.id === m[1]); if (b.schedules) d.schedules = b.schedules; if (b.parameters) { d.parameters = b.parameters; d.parameter_openapi_schema = { properties: Object.fromEntries(Object.entries(b.parameters).map(([k, v]) => [k, { default: v }])) }; } return json(null, 204); }
    if ((m = p.match(/^\/deployments\/([^/]+)$/)) && method === 'DELETE') { deployments.splice(deployments.findIndex((d) => d.id === m[1]), 1); return json(null, 204); }
    if ((m = p.match(/^\/flow_runs\/([^/]+)$/))) { const r = runs.find((x) => x.id === m[1]); if (r?.finish && r.finish < Date.now()) { r.finish = 0; r.state = { type: 'COMPLETED', name: 'Completed', message: '' }; } return json(r); }
    if (p === '/flows/filter') return json(flows);
    if (p === '/ui/flow_runs/count-task-runs') return json(Object.fromEntries(b.flow_run_ids.map((id) => [id, 2])));
    if ((m = p.match(/^\/flows\/([^/]+)$/))) return json(flows.find((f) => f.id === m[1]));
    if ((m = p.match(/^\/deployments\/([^/]+)$/))) return json(deployments.find((d) => d.id === m[1]));
    if (p === '/task_runs/count') return json(b.task_runs ? 0 : 6);
    if (p === '/work_pools/homebot/workers/filter') return json([{ status: 'ONLINE', last_heartbeat_time: now() }]);
    if (p === '/task_runs/filter') return json([{ name: 'fetch-abc', flow_run_id: b.flow_runs?.id?.any_?.[0], state: { type: 'COMPLETED' }, total_run_time: 1, run_count: 1 }, { name: 'save-def', flow_run_id: b.flow_runs?.id?.any_?.[0], state: { type: 'COMPLETED' }, total_run_time: 1, run_count: 1 }]);
    if (p === '/logs/filter') {
      const r = runs.find((x) => x.id === b.logs?.flow_run_id?.any_?.[0]);
      const list = ([{ timestamp: now(), level: 20, name: 'prefect.flow_runs', message: 'Beginning flow run' }, { timestamp: now(), level: 20, name: 'prefect.flow_runs', message: 'forecast sent to you' }, { timestamp: now(), level: 20, message: 'done' },
        ...(r?.state.type === 'COMPLETED' && !r.parameters?.quiet ? [{ timestamp: now(), level: 20, message: `HOMEBOT_RESULT ${JSON.stringify({ parameters: r.parameters || {} })}` }] : [])]);
      return json(b.sort === 'TIMESTAMP_DESC' ? list.reverse() : list);
    }
    if (p === '/block_documents/filter') return json(blocks);
    if (p === '/block_types/slug/secret') return json({ id: 'bt' });
    if (p === '/block_schemas/filter') return json([{ id: 'bs' }]);
    if (p === '/block_documents/') { blocks.push({ id: uuid(), name: b.name }); return json({}); }
    if ((m = p.match(/^\/block_documents\/([^/]+)$/))) { if (method === 'DELETE') blocks.splice(blocks.findIndex((x) => x.id === m[1]), 1); return json({}); }
    return json({ detail: `fake: ${p}` }, 404);
  };
  const exec = async (cmd, args) => {
    if (args[0] === 'run') return { code: 0, out: "RESULT 'ok'" };
    const id = path.basename(args[args.indexOf('-w') + 1]); const y = JSON.parse(fs.readFileSync(path.join(dir, id, 'prefect.yaml'), 'utf8')).deployments[0];
    const at = deployments.findIndex((d) => d.name === id);
    let flow = flows.find((f) => f.name === id); if (!flow) flows.push(flow = { id: uuid(), name: id, created: now(), tags: [] });
    const d = { id: at >= 0 ? deployments[at].id : uuid(), name: id, flow_id: flow.id, tags: ['homebot-app'], description: y.description, paused: false, parameters: y.parameters, parameter_openapi_schema: { properties: Object.fromEntries(Object.entries(y.parameters).map(([k, v]) => [k, { default: v }])) }, schedules: y.schedules.map((s, i) => ({ id: `s${i}`, active: true, schedule: s })) };
    if (at >= 0) deployments[at] = d; else deployments.push(d);
    return { code: 0, out: '' };
  };
  const apps = createApps({ dir, fetcher, exec, ...options });
  apps.guide = () => GUIDE;
  apps.dir = dir; // for tests that plant files by hand
  apps.runTask = async () => ({ run: uuid() }); // nothing walks the steps here; tests call start and status themselves
  // one example, so the screen has something to show
  const demo_ = { id: 'weather', name: 'Morning weather', description: 'Fetches the forecast and sends it to you', code: 'from prefect import flow\n@flow\ndef run(city: str = "Delhi"):\n    return city\n', requirements: 'requests', cron: '0 7 * * *', timezone: 'Asia/Kolkata', parameters: { city: 'Delhi' }, secrets: ['weather-key'], ui: DEMO_UI };
  if (demo) { const f = { id: uuid(), name: 'run', created: now(), tags: [] }; flows.push(f); runs.push({ id: uuid(), name: 'quiet-lynx', flow_id: f.id, deployment_id: null, parameters: { n: 1 }, created: now(), start_time: now(), total_run_time: 4, state: { type: 'COMPLETED', name: 'Completed', message: '' } }); }
  if (demo) apps.test(demo_).then(() => apps.create(demo_)).then(() => apps.run('weather', {}));
  return apps;
}
