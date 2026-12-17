// A one-question endpoint for apps: text in, Claude's answer out. No tools, no files, no sessions.
// With `tasks`, also the three calls the task flow makes to walk a task's steps. With `apps`, also the notifications the apps send.
// It listens on the Docker network's gateway only, so the apps' worker can reach it and nothing else can.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';

const MODELS = new Set(['haiku', 'sonnet', 'opus']);
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
// what an app sends with its notifications: made from ASK_KEY, but it opens only /notify/<that app>
export const notifyKey = (key, app) => crypto.createHmac('sha256', key).update(`notify:${app}`).digest('hex');
// where the programs in the Docker network reach this endpoint; empty when it is not set up
export const askUrl = () => (process.env.ASK_BIND && process.env.ASK_KEY ? `http://${process.env.ASK_BIND}:${Number(process.env.ASK_PORT) || 7692}` : '');
const ask = (prompt, model, system) => new Promise((resolve, reject) => execFile(process.env.CLAUDE_BIN || 'claude',
  ['-p', prompt, '--model', model, '--tools', '', '--no-session-persistence', ...(system ? ['--system-prompt', system] : [])],
  { timeout: 240_000, maxBuffer: 4_000_000, env: { ...process.env, CLAUDECODE: '' } }, (e, out) => (e ? reject(e) : resolve(out.trim()))));

export function createAskServer({ key, run = ask, tasks = null, apps = null }) {
  if (!key || key.length < 16) throw new Error('ASK_KEY must be at least 16 characters.');
  const reply = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  return http.createServer((req, res) => {
    const task = tasks && ['/task/order', '/task/start', '/task/status'].includes(req.url) ? req.url.slice(6) : '';
    const app = apps && req.url.startsWith('/notify/') ? req.url.slice(8) : '';
    if (req.method !== 'POST' || (req.url !== '/ask' && !task && !app)) return reply(res, 404, { error: 'Not found.' });
    if (!same(String(req.headers.authorization || ''), `Bearer ${app ? notifyKey(key, app) : key}`)) return reply(res, 401, { error: 'Wrong key.' });
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 400_000) req.destroy(); });
    req.on('end', async () => {
      let b; try { b = JSON.parse(raw); } catch { return reply(res, 400, { error: 'Send JSON.' }); }
      if (app) {
        try { return reply(res, 200, apps.notify(app, b || {})); }
        catch (e) { return reply(res, e.status || 500, { error: e.message }); }
      }
      if (task) { // the task flow walking a task's steps
        try { return reply(res, 200, await (task === 'order' ? tasks.order(String(b.task)) : tasks[task](String(b.task), String(b.step)))); }
        catch (e) { return reply(res, e.status || 500, { error: e.message }); }
      }
      const model = b.model || 'sonnet';
      if (typeof b.prompt !== 'string' || !b.prompt.trim() || b.prompt.length > 300_000 || !MODELS.has(model) || (b.system && (typeof b.system !== 'string' || b.system.length > 20_000))) return reply(res, 400, { error: 'Send prompt (text), and optionally system and model (haiku, sonnet or opus).' });
      try { reply(res, 200, { text: await run(b.prompt, model, b.system) }); }
      catch (e) { reply(res, 502, { error: `Claude did not answer: ${String(e.message).slice(0, 200)}` }); }
    });
  });
}

// listens when ASK_BIND (the gateway address) and ASK_KEY are set; keeps trying while that address does not exist yet
export function listenAsk({ bind = process.env.ASK_BIND, key = process.env.ASK_KEY, port = Number(process.env.ASK_PORT) || 7692, log = console.log, tasks = null, apps = null } = {}) {
  if (!bind || !key) return () => {};
  let stopped = false, server, timer;
  const start = () => {
    server = createAskServer({ key, tasks, apps });
    server.once('error', (e) => { log(`ask endpoint on ${bind}:${port}: ${e.code || e.message}; trying again in 30 s`); if (!stopped) timer = setTimeout(start, 30_000); });
    server.listen(port, bind, () => log(`ask endpoint on ${bind}:${port}`));
  };
  start();
  return () => { stopped = true; clearTimeout(timer); server?.close(); };
}
