// A one-question endpoint for apps: text in, a model's answer out. No tools, no files, no sessions.
// With `tasks`, also the three calls the task flow makes to walk a task's steps (or, with `pipelines`, a pipeline run's). With `apps`, also the notifications the apps send,
// with `apps.useClaude`, an app's own questions, and with `apps.record`, the reports of its runs, each with that app's key.
// It listens on the Docker network's gateway only, so the apps' worker can reach it and nothing else can.
import { newTrace, parse, span, within } from '../lib/trace.js';
import crypto from 'node:crypto';
import http from 'node:http';

const MODELS = new Set(['haiku', 'sonnet', 'opus']);
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
// an app's own key: made from ASK_KEY, but it opens only /notify/, /ask/ and /record/<that app>.
// `id` is the app's random value (app-box.js), replaced to end the key; an app made before has none.
export const notifyKey = (key, app, id = '') => crypto.createHmac('sha256', key).update(`notify:${app}${id ? `:${id}` : ''}`).digest('hex');
// the task flow's key: it opens only /task/*
export const taskKey = (key) => crypto.createHmac('sha256', key).update('task-flow').digest('hex');
// one run's key: it opens /task/* for that ticket or pipeline run, until it is started again
export const runKey = (key, task, run) => crypto.createHmac('sha256', key).update(`run:${task}:${run}`).digest('hex');
// where the programs in the Docker network reach this endpoint; empty when it is not set up
export const askUrl = () => (process.env.ASK_BIND && process.env.ASK_KEY ? `http://${process.env.ASK_BIND}:${Number(process.env.ASK_PORT) || 7692}` : '');
// run(prompt, model, system, app): the answer (helpers.js), with the account of whoever `app` is (none for the shared key)
// `legacy`: whether an app from before apps had keys of their own is still there to use the shared one
export function createAskServer({ key, run, tasks = null, pipelines = null, apps = null, legacy = () => true }) {
  if (!key || key.length < 16) throw new Error('ASK_KEY must be at least 16 characters.');
  const reply = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  return http.createServer((req, res) => {
    const task = tasks && ['/task/order', '/task/start', '/task/status'].includes(req.url) ? req.url.slice(6) : '';
    const app = apps && req.url.startsWith('/notify/') ? req.url.slice(8) : '';
    const asking = apps?.useClaude && req.url.startsWith('/ask/') ? req.url.slice(5) : '';
    const report = apps?.record && req.url.startsWith('/record/') ? req.url.slice(8) : '';
    const own = app || asking || report;
    if (req.method !== 'POST' || (req.url !== '/ask' && !task && !own)) return reply(res, 404, { error: 'Not found.' });
    const given = String(req.headers.authorization || ''), opens = (k) => same(given, `Bearer ${k}`);
    // a task call says in its body which run it is for, so its key is checked once that is read
    if (!task && !(own ? opens(notifyKey(key, own, apps.keyId?.(own))) : legacy() && opens(key))) return reply(res, 401, { error: 'Wrong key.' });
    let raw = '';
    req.setEncoding('utf8'); // a character can arrive in two pieces
    req.on('data', (c) => { raw += c; if (raw.length > 400_000) req.destroy(); });
    req.on('end', () => answer().catch(() => { if (!res.headersSent) reply(res, 500, { error: 'That could not be done.' }); }));
    async function answer() {
      let b; try { b = JSON.parse(raw); } catch {}
      if (!b || typeof b !== 'object' || Array.isArray(b)) return reply(res, 400, { error: 'Send a JSON object.' });
      // text only: anything else is not turned into text to see what it says
      const id = typeof b.task === 'string' ? b.task : '';
      const walked = task && (pipelines && id.startsWith('p_') ? pipelines : tasks);
      if (task) {
        let run;
        try { run = walked.runId?.(id); } catch {} // no such run: the same answer as a wrong key
        // ASK_KEY and the flow's old shared key open only a run that started before runs had keys of their own
        if (!(run ? opens(runKey(key, id, run)) : opens(key) || opens(taskKey(key)))) return reply(res, 401, { error: 'Wrong key.' });
        if (!id || (task !== 'order' && typeof b.step !== 'string')) return reply(res, 400, { error: 'Send task and step as text.' });
      }
      if (report) { // what ran in an app (app-runs.js)
        try { apps.record(report, b); return reply(res, 200, { ok: true }); }
        catch (e) { return reply(res, e.status || 500, { error: e.message }); }
      }
      if (app) {
        try { return reply(res, 200, apps.notify(app, b)); }
        catch (e) { return reply(res, e.status || 500, { error: e.message }); }
      }
      if (task) { // the task flow walking a task's steps, or a pipeline run's (its ids start with p_)
        // past the run's own key, so the id it was started with is ours again
        const from = parse(req.headers.traceparent) || newTrace();
        try { return reply(res, 200, await within(from, () => span(`task.${task}`, { 'homebot.run_id': String(b.task), 'homebot.step_id': task === 'order' ? '' : String(b.step) },
          async () => (task === 'order' ? walked.order(String(b.task)) : walked[task](String(b.task), String(b.step))), { kind: 'server' }))); }
        catch (e) { return reply(res, e.status || 500, { error: e.message }); }
      }
      const model = b.model || 'sonnet';
      if (typeof b.prompt !== 'string' || !b.prompt.trim() || b.prompt.length > 300_000 || !MODELS.has(model) || (b.system && (typeof b.system !== 'string' || b.system.length > 20_000))) return reply(res, 400, { error: 'Send prompt (text), and optionally system and model (haiku, sonnet or opus).' });
      if (asking) { // the app's switch and daily limit, counted before Claude is asked
        try { apps.useClaude(asking); }
        catch (e) { return reply(res, e.status || 500, { error: e.message }); }
      }
      try { reply(res, 200, { text: await run(b.prompt, model, b.system, asking || undefined) }); }
      catch (e) { reply(res, e.setup ? 409 : 502, { error: e.setup ? e.message : `No answer from the model: ${String(e.message).slice(0, 200)}` }); }
    }
  });
}

// listens when ASK_BIND (the gateway address) and ASK_KEY are set; keeps trying while that address does not exist yet
export function listenAsk({ bind = process.env.ASK_BIND, key = process.env.ASK_KEY, port = Number(process.env.ASK_PORT) || 7692, log = console.log, run, tasks = null, pipelines = null, apps = null, legacy } = {}) {
  if (!bind || !key) return () => {};
  let stopped = false, server, timer;
  const start = () => {
    server = createAskServer({ key, run, tasks, pipelines, apps, legacy });
    server.once('error', (e) => { log(`ask endpoint on ${bind}:${port}: ${e.code || e.message}; trying again in 30 s`); if (!stopped) timer = setTimeout(start, 30_000); });
    server.listen(port, bind, () => log(`ask endpoint on ${bind}:${port}`));
  };
  start();
  return () => { stopped = true; clearTimeout(timer); server?.close(); };
}
