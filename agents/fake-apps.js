// A stand-in for the app platform, so browser tests and demos need no docker and no Prefect. The platform itself is the
// real one; docker, the apps' containers and the old apps' Prefect are pretended.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { secretsFileOf } from './secrets-file.js';
import { fileURLToPath } from 'node:url';
import { createAppApi } from './app-api.js';
import { appPorts, createAppBox } from './app-box.js';
import { createApps } from './apps.js';

// the demo app: its page asks its backend for a city's forecast; its flow runs each morning
const DEMO = {
  id: 'weather', name: 'Morning weather', description: 'Fetches the forecast and sends it to you', secrets: ['weather-key'],
  schedules: { run: { cron: '0 7 * * *', timezone: 'Asia/Kolkata' } }, webhook: 'run', settings: { run: { city: 'Delhi' } },
  files: {
    'main.py': 'from prefect import flow\nfrom homebot import app, data_dir, notify, step\n\n'
      + '@step\ndef fetch_forecast(city):\n    "Gets the day’s forecast."\n    return f"Forecast for {city} is ready."\n\n'
      + '@step\ndef warn_of_rain(report):\n    notify("Take an umbrella", report)\n\n'
      + '@step\ndef summarise(report):\n    return report\n\n'
      + '@step\ndef save(text):\n    (data_dir / "last.txt").write_text(text)\n\n'
      + '@flow\ndef run(city: str = "Delhi"):\n    report = fetch_forecast(city)\n    if "rain" in report:\n        warn_of_rain(report)\n    save(summarise(report))\n\n'
      + '@app.get("/api/forecast")\ndef ask(city: str):\n    return {"text": summarise(fetch_forecast(city))}\n',
    'requirements.txt': 'requests\n',
    'ui/index.html': '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Morning weather</title><link rel="stylesheet" href="style.css"></head>\n'
      + '<body><main><h1>Morning weather</h1><form id="ask"><label for="city">City</label><input id="city" value="Delhi"><button>Get forecast</button></form><pre id="out" aria-live="polite"></pre></main>\n'
      + '<script src="app.js"></script></body></html>\n',
    'ui/style.css': 'body { font: 16px system-ui, sans-serif; margin: 0; } main { max-width: 32rem; margin: 2rem auto; padding: 0 1rem; } form { display: flex; gap: .5rem; align-items: center; flex-wrap: wrap; } pre { white-space: pre-wrap; }\n',
    'ui/app.js': "const out = document.getElementById('out');\n"
      + "document.getElementById('ask').addEventListener('submit', async (e) => {\n  e.preventDefault();\n"
      + "  const r = await fetch('api/forecast?city=' + encodeURIComponent(document.getElementById('city').value));\n  out.textContent = (await r.json()).text;\n});\n",
  },
};
// for the canvas: a page with no backend, one step, and a long flow with branches and a loop
const PAGE = '<!doctype html><meta charset="utf-8"><title>Tally</title><button onclick="this.textContent++">0</button>\n';
const newsroom = [
  'from prefect import flow', 'from homebot import app, ask, notify, step', '',
  ...['load_settings', 'read_sources', 'fetch_page', 'pick_headlines', 'drop_seen', 'score_story', 'translate', 'fix_dates', 'group_topics', 'choose_top', 'write_summary', 'add_links',
    'render_digest', 'check_length', 'shorten', 'save_digest', 'update_archive', 'send_digest', 'record_sent', 'report_problem']
    .map((n) => `@step\ndef ${n}(x=None):\n    return ${n === 'write_summary' ? 'ask(x)' : n === 'send_digest' ? 'notify(x)' : 'x'}\n`),
  '@flow', 'def run(language: str = "en"):', '    settings = load_settings()', '    for source in read_sources(settings):', '        story = drop_seen(pick_headlines(fetch_page(source)))',
  '        score_story(story)', '    if language != "en":', '        translate()', '    else:', '        fix_dates()', '    digest = render_digest(add_links(write_summary(choose_top(group_topics()))))',
  '    if check_length(digest):', '        shorten(digest)', '    try:', '        update_archive(save_digest(digest))', '        record_sent(send_digest(digest))', '    except Exception:', '        report_problem()', '',
].join('\n');
const MORE = [
  { id: 'tally', name: 'Tally counter', description: 'A button that counts', files: { 'ui/index.html': PAGE, 'main.py': 'from homebot import app\n' } },
  { id: 'reading', name: 'Reading list', files: { 'main.py': 'from homebot import app, step\n\n@step\ndef list_books(*, limit=10):\n    return []\n\n@app.get("/api/books")\ndef books():\n    return list_books()\n' } },
  { id: 'newsroom', name: 'Morning digest', files: { 'main.py': newsroom } },
];
const names = ['giga-jackalope', 'fragrant-fossa', 'neat-mouflon', 'calm-otter', 'brisk-heron'];

// docker: containers remember their code; each gets an address that says which app it is
function fakeDocker() {
  const containers = new Map();
  let n = 1;
  const ok = (out = '') => ({ code: 0, out });
  const exec = async (cmd, args) => {
    const [verb] = args, last = args.at(-1);
    if (verb === 'run' && !args.includes('--rm')) {
      const name = args[args.indexOf('--name') + 1];
      containers.set(name, { code: args[args.indexOf('-v') + 1].split(':')[0], ip: `10.0.0.${++n}`, id: name.replace(/^hb-fake[.-](next\.)?/, '') });
    }
    if (verb === 'inspect' && args[2].startsWith('{{.Image}}')) return { code: 1, out: '' }; // nothing to renew
    if (verb === 'inspect') { const c = containers.get(last); return c ? ok(`true false 0 ${c.ip}\n`) : { code: 1, out: 'No such object' }; }
    if (verb === 'rm') for (const name of args.slice(2)) containers.delete(name);
    if (verb === 'rename') { containers.set(args[2], containers.get(args[1])); containers.delete(args[1]); }
    // the canvas's graph is read for real, with this machine's Python: it only parses (Node apps need the image's acorn)
    if (verb === 'exec' && args.includes('sh')) return ok(); // no open connections
    if (verb === 'exec') return ok(execFileSync('python3', ['-I', fileURLToPath(new URL('../apps-runtime/python/graph.py', import.meta.url)), containers.get(args[3]).code], { encoding: 'utf8' }));
    if (verb === 'logs') return ok('the app printed this');
    return ok();
  };
  return { exec, at: (ip) => [...containers.values()].find((c) => c.ip === ip) };
}
// what the flows' port of a container answers; a run is recorded at once, and { fail: true } fails it
function fakeFlows(docker, box) {
  const failed = new Map(); // app id: its failed runs
  const flowsOf = (code) => [...fs.readFileSync(path.join(code, fs.existsSync(path.join(code, 'main.py')) ? 'main.py' : 'flows.py'), 'utf8').matchAll(/@flow[^\n]*\n(?:async\s+)?def\s+(\w+)/g)].map((m) => m[1]);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  let runs = 0;
  return async (u, { body } = {}) => {
    const url = new URL(u), c = docker.at(url.hostname);
    if (url.pathname === '/busy') return json({ busy: false });
    if (url.pathname === '/health') return json({ state: 'ready', flows: flowsOf(c.code) });
    if (url.pathname === '/upcoming') return json(Object.keys(box().find({ id: c.id }).schedules || {}).map((flow) => ({ flow, at: new Date(Date.now() + 3600_000).toISOString() })));
    if (url.pathname === '/failed') return json(failed.get(c.id) || []);
    const flow = url.pathname === '/hook' ? 'run' : url.pathname.match(/^\/run\/(\w+)/)?.[1];
    if (!flow) return json({ ok: true });
    let sent; try { sent = JSON.parse(body || '{}'); } catch { sent = {}; }
    let at = Date.now();
    const run = crypto.randomUUID(), error = sent.fail ? 'RuntimeError: boom' : '';
    if (!c.id.startsWith('test.')) {
      // the steps of the flow as the canvas draws them; { slow: ms } goes through them one by one, that long each
      const names = box().graph(c.id)?.paths.find((p) => p.name === flow)?.nodes.map((n) => n.step) || [];
      const version = box().find({ id: c.id }).version, trigger = url.pathname === '/hook' ? 'webhook' : 'hand';
      const report = (steps, more) => box().record(c.id, { run, seq: Date.now() * 1000 + ++runs % 1000, trigger, name: flow, version, steps, ...more });
      // what a step got: the saved settings, and the secrets, as a careless app would pass them on
      const given = { ...box().find({ id: c.id }).settings?.[flow], ...JSON.parse(fs.readFileSync(secretsFileOf(path.join(c.code, '../../..'), c.id), 'utf8')) };
      const done = () => {
        report(names.map((name, i) => ({ name, input: given, output: `${name} done`, status: error && i === names.length - 1 ? 'failed' : 'ok', started: at - 1000, ended: at, ...(error && i === names.length - 1 ? { error } : {}) })),
          { status: error ? 'failed' : 'ok', started: at - 2000, ended: at, error, log: 'forecast sent to you' });
        if (error) failed.set(c.id, [...failed.get(c.id) || [], { id: run, flow, message: error }]);
      };
      const slow = Number(sent.slow) || 0;
      if (!slow) done();
      else {
        const walk = (i) => {
          if (i >= names.length) { at = Date.now(); return done(); }
          report(names.slice(0, i + 1).map((name, j) => ({ name, status: j < i ? 'ok' : 'running', started: at + j * slow, ...(j < i ? { ended: at + (j + 1) * slow } : {}) })), { status: 'running', started: at });
          setTimeout(() => { if (box().find({ id: c.id })) walk(i + 1); }, slow).unref();
        };
        walk(0);
      }
    }
    return json({ run, state: sent.slow ? 'RUNNING' : 'COMPLETED' }, url.pathname === '/hook' ? 202 : 200);
  };
}

// the old apps' Prefect: `plant` puts an app there as the old platform left it
export function fakeOldApps(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-apps-'));
  const deployments = []; const runs = []; const blocks = []; const flows = [];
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
    return json({ detail: `fake: ${p}` }, 404);
  };
  const apps = createApps({ dir, api: 'http://127.0.0.1:4200/prefect/api', fetcher, // the stand-in's own address, whatever PREFECT_API says
    exec: async () => ({ code: 0, out: '' }), ...options });
  apps.dir = dir; // for tests that plant files by hand
  apps.runTask = async () => ({ run: uuid() }); // nothing walks the steps here; tests call start and status themselves
  apps.plant = ({ id, name = id, ui = {}, parameters = {}, cron = '', timezone = 'UTC', ...more }) => {
    const folder = path.join(dir, id);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'app.json'), JSON.stringify({ id, name, parameters, cron, timezone, secrets: [], muted: false, ...more }));
    fs.writeFileSync(path.join(folder, 'main.py'), 'from prefect import flow\n@flow\ndef run():\n    return 1\n');
    for (const [file, text] of Object.entries(ui)) { fs.mkdirSync(path.dirname(path.join(folder, 'ui', file)), { recursive: true }); fs.writeFileSync(path.join(folder, 'ui', file), text); }
    const flow = { id: uuid(), name: id, created: now(), tags: [] };
    flows.push(flow);
    deployments.push({ id: uuid(), name: id, flow_id: flow.id, tags: ['homebot-app'], paused: false, parameters,
      parameter_openapi_schema: { properties: Object.fromEntries(Object.entries(parameters).map(([k, v]) => [k, { default: v }])) },
      schedules: cron ? [{ id: 's0', active: true, schedule: { cron, timezone } }] : [] });
  };
  // a run of a flow that is no app's, as the Board's is
  apps.plantRun = () => { const f = { id: uuid(), name: 'run', created: now(), tags: [] }; flows.push(f); runs.push({ id: uuid(), name: 'quiet-lynx', flow_id: f.id, deployment_id: null, parameters: { n: 1 }, created: now(), start_time: now(), total_run_time: 4, state: { type: 'COMPLETED', name: 'Completed', message: '' } }); };
  return apps;
}

export function fakeApps({ changed = null, demo = false, notices = null, now = Date.now, ...options } = {}) {
  const old = fakeOldApps({ notices, now, ...options });
  const docker = fakeDocker();
  let box;
  // the stand-in's ports come from near the end of the range: never the gate test's real apps, nor the last port, which it expects to be free
  box = createAppBox({ changed, dir: path.join(old.dir, '.webapps'), prefix: 'hb-fake', exec: docker.exec, fetcher: fakeFlows(docker, () => box), notices, now, wait: 0, poll: 1, ask: '', askKey: '',
    ports: appPorts().reverse().slice(1) });
  const api = createAppApi({ box, old, now });
  api.box = box;
  if (demo) {
    old.plantRun();
    old.plant({ id: 'digest', name: 'Old digest', description: 'Made before the new platform', cron: '30 8 * * *' });
    // each app's own page, and the demo's backend, served here in place of its container
    const servers = new Map(); // app id: its stand-in
    const serve = (id) => new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://app');
        if (url.pathname.startsWith('/api/')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify(url.pathname === '/api/forecast' ? { text: `Forecast for ${url.searchParams.get('city')} is ready.` } : []));
        }
        const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1), file = box.find({ id }) && box.files(id)[`ui/${name}`];
        res.writeHead(file ? 200 : 404, { 'content-type': { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript' }[name.split('.').pop()] || 'text/plain' });
        res.end(file || '');
      }).listen(0, '127.0.0.1', () => resolve(`127.0.0.1:${server.address().port}`));
      server.unref();
    });
    box.address = async (id) => { if (!box.find({ id })) return ''; if (!servers.has(id)) servers.set(id, serve(id)); return servers.get(id); };
    (async () => {
      for (const app of [DEMO, ...MORE]) { await api.test(app); await api.create(app); }
      // a second version of one, to go back from
      const tally = { ...MORE[0], files: { ...MORE[0].files, 'ui/index.html': PAGE.replace('Tally', 'Tally 2') }, reason: 'A new title', chat: { id: 'claude:demo', title: 'Rename the counter' } };
      await api.test(tally); await api.update(tally);
      await api.run(DEMO.id, {});
    })().catch((e) => console.error('demo apps:', e.message));
  }
  return api;
}
