// Apps as the screens and the agents' tools see them: the platform's (app-box.js), and the old ones (apps.js) that have
// not been moved yet, which keep running as they did.
import { ID_RE } from './apps.js';
import { fail } from './check.js';

const TAKEN = ['overview', 'runs', 'flows', 'secrets', 'homebot-task']; // /api/apps/<these> mean something else
const STATE = { ok: 'COMPLETED', failed: 'FAILED', running: 'RUNNING', cut: 'CRASHED' }; // the screens' words
const WINDOWS = [86400, 604800, 2592000];
const seconds = (r) => (r.ended ? Math.max(0, Math.round((r.ended - r.started) / 1000)) : 0);
const brief = (r) => ({ id: r.run, state: STATE[r.status], name: r.name, at: r.started, seconds: seconds(r), message: (r.error || '').slice(0, 300) });
const due = (app, r) => ({ app, id: `${app}.${r.flow}.${r.at}`, state: 'SCHEDULED', name: r.flow, at: r.at, seconds: 0, message: '' });

export const GUIDE = `An app is a small web app of its own: a page, a backend and saved data, in a container of its own, at its own address.
You write it as a map of file name to text, "files", and pass the same map to app_test and then app_create or app_update.

Files
- The backend: main.py (Python, FastAPI) or server.js (Node.js, plain ES modules, no web framework), never both.
- The page: ui/index.html and whatever it loads (ui/app.js, ui/style.css, ...), served at /. Any HTML, CSS and JavaScript,
  libraries included (from a CDN, or written into ui/). No build step.
- Packages: requirements.txt (Python; prefect, fastapi, uvicorn and httpx are there already) and package.json (Node.js),
  one name per line or the usual "dependencies".
- At most 100 files, 2 MB each, 10 MB in all. Text only. A request to the app may carry at most 10 MB.

The page
- Call your backend with relative addresses: fetch('api/items'). Keep your routes under /api/; /_homebot/ belongs to Homebot.
- No cookies: Homebot removes them both ways. Keep what the browser must remember in localStorage. Do not build a sign-in;
  only people signed in to Homebot reach the app.
- Make it work on a phone too.

Python (main.py)
    from homebot import app, step, secret, data_dir, notify

    @step
    def fetch_prices(city, *, limit=10):     # keyword-only arguments with plain defaults are the step's settings
        ...

    @app.get("/api/prices")                  # app is a FastAPI app
    def prices(city: str = "Delhi"):
        return fetch_prices(city)

Node.js (server.js)
    import { app, step, secret, dataDir, HttpError, notify } from 'homebot';

    const fetchPrices = step('fetchPrices', (city, { limit }) => ..., { settings: { limit: 10 } });
    app.get('/api/prices/{city}', ({ params, query, body, headers }) => fetchPrices(params.city));
    // what a route returns is the JSON answer; throw new HttpError(403, '...') to answer with a status

Steps: the user sees the app as a flow of steps. Make one step for each meaningful action (fetch, summarise, save, send),
with a clear name that is its own in the app. A route calls steps; it is not a step itself.
The canvas is read from your code without running it, so app_test fails code it cannot read:
- Call a step by its own name where it is used. Do not keep it in a variable, list or object, or pass it on as a value
  (choose between steps with if). Define steps at the top level, not inside functions, classes or objects.
- Write route paths, step names and the flow in start("...") as plain strings, and Node step settings as plain values.
- A step's comment or docstring is its description.

Data: only the folder data_dir (Node: dataDir) is kept, over restarts and updates. SQLite from the standard library
(Node: node:sqlite) works there. Everything else is read-only or thrown away.

Secrets: secret("name") reads one (lowercase letters, digits, dashes). List the names in "secrets"; the user types the
values on the app's page. Never ask for a key in chat and never put one in code. Each app has its own.

Settings the user may change: a step's (or a flow's) arguments. Pass their defaults in "settings", like
{"fetch_prices": {"limit": 10}, "run": {"city": "Delhi"}}. A value the user saved is kept when you update the app.

Triggers
- A click on the page calls a route, which calls steps.
- A schedule, a webhook or a long background job runs a Prefect flow (always Python): a @flow function in main.py, or,
  for a Node.js app, in flows.py beside server.js. Give each flow a timeout_seconds; steps inside it may be @task.
      from prefect import flow
      @flow(timeout_seconds=900)
      def run(city: str = "Delhi"): ...
  A flow is known by its function's name; call the main one run.
- Schedule: "schedules": {"run": {"cron": "0 9 * * *", "timezone": "Asia/Kolkata"}}.
- Webhook: "webhook": "run". The user turns it on and copies its address on the app's page; tell them so. The flow gets the
  posted JSON in an argument called payload, if it has one. Never trust a payload.
- From a route: start("run", city="Paris") and run_state(id) (Node: start('run', {city: 'Paris'}), runState(id)).

Homebot
- notify(title, text="", link="") sends a notification to the user's phone and Homebot, at most 10 an hour.
- ask(prompt) asks Claude and returns text. It works only when the user has turned the app's Claude switch on, up to a daily limit.
- The app reaches the internet, but not devices on the home network unless the user allows them.
- Only the user can change what an app may do: opening it without sign-in to anyone on their network, the devices at home
  it may reach, and the Claude switch with its daily limit. They are on the app's Settings tab, under Access, all off at
  first, and no tool changes them. When an app needs one, ask the user in words (for a device, give its address and port).

app_test builds the app, starts it on empty data and tries what you list in "calls". Always list calls that show it
works, for example [{"method": "POST", "path": "/api/items", "body": {"text": "milk"}},
{"path": "/api/items", "contains": "milk"}, {"flow": "run", "parameters": {"city": "Delhi"}}]. A call passes with a
2xx answer (or "status"), holding "contains" when given; a flow must complete. A test never gets the real secrets (a
saved one holds a placeholder there, others are missing) and cannot reach devices at home, so do not list a call that
needs either. Fix what the output says, then app_create.

The user reads name and description on the card that asks to create it: write both in plain words. Ask the user only
what you cannot sensibly decide yourself. If it needs access they must allow (a device at home), say so in "access".

To change an app: app_get gives its files; send all of them back, changed, to app_test and then app_update.
With app_create and app_update give "reason", one line saying what this version does or changes; the user sees it in the
app's list of versions and can go back to any of the last 10.

An app unused for 30 minutes sleeps (it is stopped) and starts again on the next visit, schedule or webhook. So do not
count on anything in memory or on a timer of your own: keep it in data_dir, and use a schedule for work at a time.
After creating or changing one, give the user its link from the answer.`;

export function createAppApi({ box, old, sites = process.env.HOMEBOT_SITES || 'https://homebot.local:18443', appDomain = process.env.HOMEBOT_APP_DOMAIN || '', now = Date.now }) {
  const onBox = (id) => (ID_RE.test(id || '') ? box.find({ id }) : null);
  const oldIds = () => old.ids().filter((id) => !onBox(id));
  const isOld = (id) => !onBox(id) && oldIds().includes(id);
  const need = (id) => { const m = onBox(id); if (m) return m; throw isOld(id) ? fail(409, `“${id}” is not moved to the new platform yet, so it cannot be changed.`) : fail(404, `There is no app called ${id}.`); };
  const fresh = (id) => {
    if (TAKEN.includes(id)) throw fail(400, `“${id}” is a name Homebot uses itself. Pick another.`);
    if (isOld(id)) throw fail(409, `There is an app called ${id} that is not moved to the new platform yet. Pick another name.`);
  };

  // the two addresses, on Homebot's first one; the screens work them out from the address they are on instead
  function links(m) {
    const home = new URL(sites.split(/[\s,]+/).filter(Boolean)[0]);
    const apart = appDomain && `https://${m.id}.${appDomain}/`;
    return { link: apart || `https://${home.hostname}:${m.port}/`, nameLink: apart || `https://${m.id}.${home.host}/`, page: `/?app=${m.id}`, ...(appDomain ? { domain: appDomain } : {}) };
  }
  const running = async (id) => { try { return (await box.get(id)).running; } catch { return false; } };

  async function row(id) {
    const m = box.find({ id }), [flow, schedule] = Object.entries(m.schedules || {})[0] || [];
    const [last] = box.runs(id, { limit: 1 });
    const [up, next] = await Promise.all([running(id), box.upcoming(id)]);
    return { id, name: m.name, description: m.description || '', cron: schedule?.cron || '', timezone: schedule?.timezone || '', flow: flow || '', active: !m.paused, paused: !!m.paused, asleep: !!m.asleep,
      secrets: m.secrets || [], missing: (m.secrets || []).filter((s) => !box.secretNames(id).includes(s)), ui: box.hasPage(id), port: m.port, ...(appDomain ? { domain: appDomain } : {}), running: up,
      starting: box.waking(id), stopped: m.stopped || '', wakeFailed: m.wakeFailed || '', hooked: !!m.hook, schedules: Object.values(m.schedules || {}).map((s) => s.cron).filter(Boolean), last: last && brief(last), next: next[0]?.at || 0 };
  }

  // the old apps, from Prefect; their folders alone when it does not answer, so they never hide the others
  async function oldRows() {
    const ids = oldIds();
    if (!ids.length) return [];
    const listed = await old.list().catch(() => []);
    // an agent reads this list, and the webhook's token is not for its chat
    const own = (id) => { const { hook, ...m } = old.manifest(id); return { ...m, active: false }; };
    return ids.map((id) => ({ ...(listed.find((a) => a.id === id) || own(id)), id, notMoved: true }));
  }

  async function get(id, { agent = false } = {}) {
    if (isOld(id)) return { ...await old.get(id, { withUi: agent }), notMoved: true };
    const m = need(id);
    const { hook, due: _, ...rest } = m;
    const [up, next] = await Promise.all([running(id), box.upcoming(id)]);
    const incomplete = box.graph(id)?.incomplete;
    const { used, limit } = box.claudeUse(id);
    return { ...rest, claudeUsed: used, claudeLimit: limit, ...(incomplete ? { canvasIncomplete: incomplete } : {}), ...(hook ? { hook: agent ? 'on' : hook } : {}), ...links(m), running: up, ui: box.hasPage(id), secretsSet: box.secretNames(id), files: box.files(id), versions: agent ? box.versions(id).map(({ chat, ...v }) => v) : box.versions(id), // a version's chat is not for agents
      runs: box.runs(id, { limit: 20 }).map(brief), upcoming: next.map((r) => due(id, r)) };
  }

  // one run, shaped like an old app's, so one screen shows both
  function runOf(id, run) {
    need(id);
    const r = box.runOf(id, run);
    const printed = r.log || r.steps.map((s) => s.log).filter(Boolean).join('\n');
    return { ...brief(r), app: id, trigger: r.trigger,
      steps: r.steps.map((s) => ({ name: s.name, state: STATE[s.status], seconds: seconds(s), runs: 1, ms: s.ended ? Math.max(0, s.ended - s.started) : 0,
        ...('input' in s ? { input: s.input } : {}), ...('output' in s ? { output: s.output } : {}), ...(s.error ? { error: s.error } : {}) })),
      logs: [...printed.split('\n'), ...(r.error ? [r.error] : [])].filter(Boolean).map((message) => ({ logger: 'prefect.flow_runs', message })) };
  }

  // what the canvas polls, read from files only: the graph, the recent runs and one run's steps. Without a run asked
  // for it is the newest one of the running version, so after an update the new code shows, idle.
  function canvas(id, run) {
    const m = need(id);
    const list = box.runs(id, { limit: 20 });
    const pick = run || (list[0] && (!list[0].version || list[0].version === m.version) ? list[0].run : '');
    const r = pick ? box.runOf(id, pick) : null;
    const step = (s) => ({ name: s.name, status: s.status, ms: s.ended ? Math.max(0, s.ended - s.started) : 0, ...(s.error ? { error: s.error } : {}) });
    return { version: m.version, graph: box.graph(id, r?.version), runs: list.map((x) => ({ ...brief(x), version: x.version })),
      run: r && { ...brief(r), run: r.run, trigger: r.trigger, name: r.name, version: r.version, status: r.status, started: r.started, ...(r.ended ? { ended: r.ended } : {}),
        ...(r.error ? { error: r.error } : {}), ...(r.dropped ? { dropped: r.dropped } : {}), steps: r.steps.map(step) } };
  }

  const summary = (m) => ({ id: m.id, name: m.name, version: m.version, ...links(m) });
  const keep = async (args, how) => { if (how === 'create') fresh(args.id); else need(args.id); return summary(await box[how](args)); };

  return {
    box, // for what ends an app's keys when someone loses it (removal.js)
    old,
    isOld,
    ids: () => [...box.list().map((m) => m.id), ...oldIds()],
    guide: () => GUIDE,
    test: async (args) => { fresh(args.id); return box.test(args); },
    create: (args) => keep(args, 'create'),
    update: (args) => keep(args, 'update'),
    list: async () => [...await Promise.all(box.list().map((m) => row(m.id))), ...await oldRows()].sort((a, b) => a.name.localeCompare(b.name)),
    get,
    runOf,
    canvas,
    // for the agents: one run in full, and what the app's container printed
    async logs(id, run) {
      if (isOld(id)) return old.runDetail(run || (await old.get(id)).runs[0]?.id);
      need(id);
      const latest = run || box.runs(id, { limit: 1 })[0]?.run;
      return { run: latest ? box.runOf(id, latest) : null, containerLog: await box.logs(id).catch((e) => e.message) };
    },
    run: async (id, parameters, flow) => (isOld(id) ? old.run(id, parameters) : (need(id), box.runFlow(id, flow, parameters))),
    // names only, never values
    secrets: () => Object.fromEntries(box.list().map((m) => {
      const set = box.secretNames(m.id);
      return [m.id, { set, missing: (m.secrets || []).filter((s) => !set.includes(s)) }];
    })),
    setSecret: async (id, name, value) => { need(id); await box.setSecret(id, name, value); },
    pause: async (id, paused) => (isOld(id) ? old.pause(id, paused) : (need(id), box.pause(id, paused))),
    mute: async (id, muted) => (isOld(id) ? old.mute(id, muted) : (need(id), box.mute(id, muted))),
    hook: async (id, on) => { need(id); await box.setHook(id, on); },
    schedule: async (id, flow, s) => { need(id); await box.setSchedule(id, flow, s); },
    settings: async (id, settings) => { need(id); await box.setSettings(id, settings); },
    start: async (id) => { need(id); await box.start(id); },
    back: async (id, version, copy) => { need(id); await box.goBack(id, version, { copy }); },
    awake: async (id, on) => { need(id); await box.setAwake(id, on); },
    // the owner's access switches, for the screens only: no agent tool reaches these
    anyone: async (id, on) => { need(id); await box.setAnyone(id, on); },
    devices: async (id, devices) => { need(id); await box.setDevices(id, devices); },
    claude: async (id, on, limit) => { need(id); await box.setClaude(id, on, limit); },
    remove: async (id) => (isOld(id) ? old.remove(id) : (need(id), box.remove(id))),
    hooked: (id, token, raw) => (onBox(id) ? box : old).hooked(id, token, raw),
    notify: (id, message) => (onBox(id) ? box : old).notify(id, message),

    // the dashboard: recent runs, what is due next, steps that ran and failed, and how many apps are up
    async overview(window = 86400, visible = () => true) {
      const range = WINDOWS.includes(Number(window)) ? Number(window) : 86400;
      const ids = box.list().map((m) => m.id).filter(visible);
      const records = ids.flatMap((id) => box.runs(id, { since: now() - range * 1000 }).map((r) => ({ app: id, ...r })));
      const [next, up] = await Promise.all([Promise.all(ids.map(async (id) => (await box.upcoming(id)).map((r) => due(id, r)))), Promise.all(ids.map(running))]);
      const before = oldIds().filter(visible);
      const was = before.length ? await old.overview(range).catch(() => null) : null;
      const theirs = (list = []) => list.filter((r) => before.includes(r.app));
      return { window: range,
        runs: [...records.map((r) => ({ app: r.app, ...brief(r) })), ...theirs(was?.runs)].sort((a, b) => a.at - b.at).slice(-200),
        upcoming: [...next.flat(), ...theirs(was?.upcoming)].sort((a, b) => a.at - b.at).slice(0, 20),
        steps: { total: records.reduce((n, r) => n + r.steps, was?.steps.total || 0), failed: records.reduce((n, r) => n + r.failedSteps, was?.steps.failed || 0) },
        apps: { total: ids.length, running: up.filter((on, i) => on || box.find({ id: ids[i] }).asleep).length } };
    },
  };
}
