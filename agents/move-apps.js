// Moves an old app (apps.js: the shared Prefect worker) onto the platform (app-box.js), one app at a time:
//   node --env-file="$HOME/.config/homebot/agents.env" agents/move-apps.js <app> [--check]
// The old app is paused while the new one is built and tested, and removed only once the new one runs. Until then a
// failure puts it back. What has been done is kept in <webapps>/.moving/<app>.json, so it can be run again at any point.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { secretsFileOf } from './secrets-file.js';
import { fileURLToPath } from 'node:url';
import { createAppBox } from './app-box.js';
import { ID_RE, prefectClient, SECRET_RE } from './apps.js';
import { askUrl, notifyKey } from './ask.js';
import { readOwn, trashIn } from './safe-fs.js';

const ASK_SECRET = 'homebot-ask-key'; // the master key: never copied, the app is given its own under this name
const KEPT = (name) => name === 'homebot-task-key' || name.startsWith('homebot-run-'); // the Board's: never read, copied or listed
const STARTED = ['RUNNING', 'PENDING', 'CANCELLING'];
const SOON = 60_000;
const REMOVE = (name) => `docker exec ${process.env.PREFECT_WORKER || 'homebot-apps-worker'} prefect --no-prompt block delete secret/${name}`;

const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const readJson = (file) => { try { return JSON.parse(read(file)); } catch { return null; } };
const listed = (folder) => { try { return fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => !f.isDirectory()).map((f) => path.relative(folder, path.join(f.parentPath, f.name))).sort(); } catch { return []; } };
// the app chose its file names: nothing in one reaches the terminal as a control code
export const printable = (name) => name.replace(/[\x00-\x1f\x7f-\x9f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
const secretsIn = (code) => [...code.matchAll(/Secret\.a?load\(\s*(?:name\s*=\s*)?["']([a-z0-9-]+)["']/g)].map((m) => m[1]);

export async function moveApp(id, {
  check = false,
  apps = process.env.HOMEBOT_APPS || path.join(os.homedir(), '.config', 'homebot', 'apps'),
  webapps = process.env.HOMEBOT_WEBAPPS || path.join(os.homedir(), '.config', 'homebot', 'webapps'),
  api = process.env.PREFECT_API || 'http://127.0.0.1:4200/prefect/api',
  fetcher = globalThis.fetch, makeBox = () => createAppBox({ dir: webapps }),
  ask = askUrl(), askKey = process.env.ASK_KEY || '', now = Date.now, poll = 2000, patience = 30 * 60_000, say = console.log,
} = {}) {
  if (id === 'homebot-task') throw new Error('homebot-task is the Board’s own flow, not an app. It stays where it is.');
  if (!ID_RE.test(id || '')) throw new Error('Name the app to move, by its id (lowercase letters, digits and dashes).');
  const pf = prefectClient(api, fetcher);
  const folder = path.join(apps, id), moving = path.join(webapps, '.moving'), stateFile = path.join(moving, `${id}.json`), lock = path.join(moving, `${id}.lock`);
  const exists = () => !!readJson(path.join(webapps, id, 'app.json'));
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const deployment = async () => ((await pf('/deployments/filter', { deployments: { tags: { all_: ['homebot-app'] } }, limit: 200 })) || []).find((d) => d.name === id);
  const runsOf = async (d, types, sort = 'EXPECTED_START_TIME_ASC') => (await pf('/flow_runs/filter', { deployments: { id: { any_: [d.id] } }, flow_runs: { state: { type: { any_: types } } }, sort, limit: 100 })) || [];
  const at = (run) => Date.parse(run.expected_start_time) || 0;

  // the old app as it is now, and what would stop it from moving; changes nothing
  // the old app's container writes its folder: a link there would copy a file of this machine into the new app
  const own = (name) => {
    try { return readOwn(folder, path.join(folder, name)); }
    catch (e) {
      if (e.code === 'ENOENT') return '';
      throw new Error(`${id}’s ${name} is a link, or not a plain file, so the app is not moved. Replace it with a real file.`);
    }
  };
  async function look(d) {
    const code = own('main.py');
    let m = null; try { m = JSON.parse(own('app.json')); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
    if (!m || !code) throw new Error(`There is no old app called ${id} in ${apps}.`);
    if (!d) throw new Error(`Prefect has no deployment for ${id}, so its schedule and settings cannot be read.`);
    if ((d.schedules || []).length > 1) throw new Error(`${id} has more than one schedule; the new platform keeps one for each flow.`);
    const [schedule] = d.schedules || [];
    if (schedule && !schedule.schedule?.cron) throw new Error(`${id}’s schedule is not a cron schedule, which is all the new platform has.`);

    const files = { 'main.py': code };
    if (own('requirements.txt').trim()) files['requirements.txt'] = own('requirements.txt');
    for (const name of listed(path.join(folder, 'ui'))) files[`ui/${name}`] = own(`ui/${name}`);
    if (Object.entries(files).some(([name, text]) => name.startsWith('ui/') && /homebot\.(js|call)\b/.test(text))) {
      throw new Error(`${id}’s page uses homebot.call, which the new platform does not have, and Homebot no longer serves old apps’ pages. It stays an old app, without its page; have an agent make it again under a new name.`);
    }
    const left = listed(folder).filter((f) => !['app.json', 'main.py', 'requirements.txt', 'prefect.yaml', 'homebot.py'].includes(f) && !f.startsWith('ui/') && !f.includes('__pycache__'));

    const names = [...new Set([...(m.secrets || []), ...secretsIn(code)])].filter((n) => SECRET_RE.test(n));
    const boards = names.find(KEPT);
    if (boards) throw new Error(`${id} reads ${boards}, the Board’s own key, which no app is given.`);
    const values = {}, missing = [];
    for (const name of names.filter((n) => n !== ASK_SECRET)) {
      let value;
      try { value = (await pf(`/block_types/slug/secret/block_documents/name/${name}?include_secrets=true`)).data?.value; }
      catch (e) { if (e.status !== 404) throw e; missing.push(name); continue; }
      if (typeof value !== 'string' || value.length > 20_000) throw new Error(`The secret ${name} is not text of up to 20000 characters, so it cannot be moved.`);
      values[name] = value;
    }

    const asks = names.includes(ASK_SECRET), tells = /^\s*from\s+homebot\s+import\b.*\bnotify\b|\bhomebot\.notify\(/m.test(code);
    if ((asks || tells) && !(ask && askKey)) throw new Error(`${id} ${asks ? 'asks Claude' : 'sends notifications'}, which needs ASK_BIND and ASK_KEY. Run this with --env-file=$HOME/.config/homebot/agents.env.`);
    const settings = { ...(d.parameters || {}) };
    if (asks) {
      if (!/\bask_url\b/.test(code)) throw new Error(`${id} uses ${ASK_SECRET} but run() has no ask_url setting, so it cannot be pointed at its own address.`);
      settings.ask_url = `${ask}/ask/${id}`;
      values[ASK_SECRET] = notifyKey(askKey, id);
    }
    return { m, files, names, values, missing, left, asks, settings, schedule: schedule?.schedule };
  }

  if (!fs.existsSync(stateFile)) {
    if (exists()) {
      if (fs.existsSync(folder)) throw new Error(`There is already an app called ${id} on the new platform. Nothing was changed.`);
      return say(`${id} is already moved. Nothing to do.`);
    }
    if (check) {
      const d = await deployment(), p = await look(d);
      const active = !d.paused && d.schedules?.[0]?.active !== false;
      const going = (await runsOf(d, STARTED)).length;
      return say([`${id} can be moved. This would happen:`,
        `- The old app is paused${going ? ` once its ${going} running run has ended` : ''}, then built and tested in a container of its own, without running its flow.`,
        `- It starts ${active ? 'turned on, as it is now' : 'PAUSED, as it is now'}.`,
        p.schedule ? `- Schedule: ${p.schedule.cron} (${p.schedule.timezone || 'UTC'}). One that falls due during the move runs once.` : '- No schedule.',
        `- Its webhook ${p.m.hook ? 'keeps the same address' : 'is off'}; its notifications are ${p.m.muted ? 'muted' : 'on'}.`,
        `- Settings copied: ${Object.keys(p.settings).join(', ') || 'none'}.`,
        `- Secrets copied: ${p.names.filter((n) => n !== ASK_SECRET && !p.missing.includes(n)).join(', ') || 'none'}.${p.missing.length ? ` Not set, so not copied: ${p.missing.join(', ')}.` : ''}`,
        ...(p.asks ? [`- ${ASK_SECRET} is not copied: the app gets a key of its own under that name, ask_url becomes its own address, and Claude is switched on for it (20 questions a day unless you change it).`] : []),
        ...(p.left.length ? [`- Files NOT carried over: ${p.left.map(printable).join(', ')}.`] : []),
        '- It can no longer reach devices on your home network unless you allow them on its page, under Access.',
        'Nothing was changed.'].join('\n'));
    }
  } else if (check) return say(`A move of ${id} was interrupted. Run it again without --check to finish it.`);

  fs.mkdirSync(moving, { recursive: true, mode: 0o700 });
  const holder = Number(read(lock));
  if (holder && holder !== process.pid) {
    let alive = true;
    try { process.kill(holder, 0); } catch { alive = false; }
    if (alive) throw new Error(`Another move of ${id} is running (process ${holder}).`);
  }
  fs.writeFileSync(lock, String(process.pid));
  try {
    let state = readJson(stateFile);
    const save = (more) => { state = { ...state, ...more }; fs.writeFileSync(`${stateFile}.new`, JSON.stringify(state), { mode: 0o600 }); fs.renameSync(`${stateFile}.new`, stateFile); };
    if (!state) {
      const d = await deployment();
      await look(d); // refused now, before anything is touched
      const active = !d.paused && d.schedules?.[0]?.active !== false;
      // read before pausing: pausing drops the coming runs
      const next = active ? (await runsOf(d, ['SCHEDULED'])).find((r) => r.auto_scheduled) : null;
      save({ phase: 'paused', active, wasPaused: !!d.paused, due: next ? at(next) : 0 });
    }
    const box = makeBox();

    if (state.phase !== 'switched') {
      const d = await deployment();
      if (!d && state.phase !== 'created') throw new Error(`The old deployment of ${id} is gone before the new app was made. Put it back (see the guide), or remove ${stateFile} to start over.`);
      if (d) {
        try {
          if (!d.paused) await pf(`/deployments/${d.id}/pause_deployment`, {});
          for (const until = now() + patience; ;) {
            const left = (await runsOf(d, [...STARTED, 'SCHEDULED'])).filter((r) => r.state_type !== 'SCHEDULED' || (!r.auto_scheduled && at(r) <= now() + SOON));
            if (!left.length) break;
            if (now() >= until) throw new Error(`A run of ${id} has been going for too long.`);
            say(`Waiting for a run of ${id} to end…`);
            await sleep(poll);
          }
          // the old app may have taken the run that was due just before it was paused
          if (state.due && (await runsOf(d, [...STARTED, 'COMPLETED', 'FAILED', 'CRASHED'], 'EXPECTED_START_TIME_DESC')).some((r) => r.auto_scheduled && at(r) >= state.due)) save({ due: 0 });

          if (state.phase !== 'created' || !exists()) {
            await box.discard(id); // half made by an attempt that was interrupted
            const p = await look(d);
            const schedules = p.schedule ? { run: { cron: p.schedule.cron, timezone: p.schedule.timezone || 'UTC' } } : {};
            const args = { id, name: p.m.name, description: p.m.description, files: p.files, secrets: p.names, schedules, settings: { run: p.settings }, reason: 'Moved from the old Apps' };
            say(`Testing ${id} in a container of its own (its flow does not run)…`);
            const tested = await box.test(args);
            if (!tested.passed) throw new Error(`The app did not pass its test:\n${tested.output}`);
            // paused until the old one is gone, so the two never both run
            const made = await box.create(args, { values: p.values, fields: { paused: true, muted: p.m.muted === true, ...(p.m.hook ? { hook: p.m.hook } : {}), ...(p.asks ? { claude: true, askSecret: ASK_SECRET } : {}) } });
            const lost = Object.keys(p.settings).filter((n) => !(n in (made.settings?.run || {})));
            if (lost.length) throw new Error(`The new app would lose these saved settings, which run() does not take as they are: ${lost.join(', ')}.`);
            save({ phase: 'created' });
          }
          await pf(`/deployments/${d.id}`, undefined, 'DELETE');
        } catch (e) {
          try {
            const old = await deployment();
            if (!old) throw e;
            if (!state.wasPaused) await pf(`/deployments/${old.id}/resume_deployment`, {});
            if (state.active && state.due && state.due <= now()) await pf(`/deployments/${old.id}/create_flow_run`, { parameters: {}, state: { type: 'SCHEDULED', name: 'Scheduled', message: 'Due while it was being moved' } });
            await box.discard(id);
            fs.rmSync(stateFile);
          } catch { throw new Error(`${e.message}\nThe move stopped halfway. Run the command again.`); }
          throw new Error(`${e.message}\nThe old app was put back as it was.`);
        }
      }
      save({ phase: 'switched', at: now() }); // from here the new app is the app; a rerun only finishes
    }

    if (fs.existsSync(folder)) {
      fs.renameSync(folder, path.join(trashIn(apps), `${id}-${now()}`));
    }
    if (state.active && state.due > now() && state.due - now() <= SOON) await sleep(state.due - now()); // too close for the new scheduler
    if (state.active) await box.pause(id, false);
    if (state.active && state.due && state.due <= now() && !box.runs(id, { since: state.at }).length) {
      for (const until = now() + 180_000; ;) {
        try { await box.runFlow(id, 'run'); say(`Ran ${id} once, for the schedule that fell due during the move.`); break; }
        catch (e) {
          if (e.status !== 409 || now() >= until) throw new Error(`${id} is moved, but the run that fell due has not started: ${e.message} Run the command again.`);
          await sleep(poll);
        }
      }
    }
    fs.rmSync(stateFile);

    const names = Object.keys(readJson(secretsFileOf(webapps, id)) || {}).filter((n) => !KEPT(n));
    const shared = (name) => fs.readdirSync(apps).filter((other) => ID_RE.test(other) && (readJson(path.join(apps, other, 'app.json'))?.secrets || []).includes(name));
    say([`${id} is moved${state.active ? '' : ', and stays paused'}. Open it on the Apps screen.`,
      ...(names.length ? ['Its old secrets are still in the shared Prefect. Once you are sure you will not go back, remove them:',
        ...names.map((n) => (shared(n).length ? `  (keep ${n}: ${shared(n).join(', ')} still uses it)` : `  ${REMOVE(n)}`))] : [])].join('\n'));
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [id, ...rest] = process.argv.slice(2).filter((a) => a !== '--check');
  try {
    if (!id || rest.length) throw new Error('Usage: node --env-file="$HOME/.config/homebot/agents.env" agents/move-apps.js <app> [--check]');
    // without them the platform would take its defaults, and write every app's key file empty
    if (!process.env.AGENTS_KEY) throw new Error('The agent service’s settings are not loaded. Run it with --env-file="$HOME/.config/homebot/agents.env".');
    await moveApp(id, { check: process.argv.includes('--check') });
  } catch (e) { console.error(e.message); process.exit(1); }
}
