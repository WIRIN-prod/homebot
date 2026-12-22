// What an app's server.js imports: import { app, step, secret, dataDir, HttpError, notify, ask, start, runState } from 'homebot'.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const dataDir = process.env.HOMEBOT_DATA || '/data'; // the only folder that is kept
const config = process.env.HOMEBOT_CONFIG || '/homebot'; // app.json and secrets.json, written by Homebot

// read on every use, so a changed setting or secret needs no restart
function read(name) {
  try {
    return JSON.parse(readFileSync(join(config, name), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
}

export function secret(name) {
  const value = read('secrets.json')[name];
  if (!value) throw new Error(`Secret "${name}" is not set. Add it on the app's page in Homebot.`);
  return value;
}

async function send(url, { body, key, timeout = 30_000 } = {}) {
  const r = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
  });
  const answer = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${key ? 'Homebot refused: ' : ''}${answer.error || r.status}`);
  return answer;
}

// a call to Homebot's ask endpoint, with the key that is this app's own
function homebot(what, body, timeout) {
  const at = read('ask.json');
  if (!at.url) throw new Error('This app cannot reach Homebot: its ask endpoint is not set up (see the guide).');
  return send(`${at.url}/${what}/${at.app}`, { body, key: at.key, timeout });
}

// Send the user a notification. link: the Homebot page a tap opens, such as "/?app=my-app".
export async function notify(title, text = '', link = '') {
  if (process.env.HOMEBOT_TEST) return console.log(`Notification (a test, not sent): ${title} | ${text} | ${link || 'the app page'}`);
  const answer = await homebot('notify', { title, text, link });
  console.log(answer.sent ? `Notification sent: ${title}` : `Notification not sent, ${answer.why}: ${title}`);
}

// One question to Claude: text in, text out. Works when the app's Claude switch is on, up to its daily limit.
export async function ask(prompt, { system, model = 'sonnet' } = {}) {
  if (process.env.HOMEBOT_TEST) return '(a test: Claude was not asked)';
  return (await homebot('ask', { prompt, system, model }, 250_000)).text;
}

// the app's own flows (flows.py), served beside the page
const flows = (path, body) => send(`http://127.0.0.1:${process.env.HOMEBOT_CONTROL_PORT || 8001}${path}`, { body });
export const start = async (flow, params = {}) => (await flows(`/run/${flow}`, params)).run;
export const runState = (run) => flows(`/runs/${run}`);

// A step shown on the canvas: fn(input, settings). `settings` in the options are their defaults.
export function step(name, fn, { settings = {} } = {}) {
  return (input, overrides) => {
    const saved = read('app.json').settings?.[name] ?? {};
    const own = Object.fromEntries(Object.keys(settings).filter((k) => Object.hasOwn(saved, k)).map((k) => [k, saved[k]]));
    return fn(input, { ...settings, ...own, ...overrides });
  };
}

// Throw this to answer with a status of your own.
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const routes = [];
const route = (method) => (path, handler) => {
  // "/api/items/{id}", as in Python
  const parts = path.split(/\{(\w+)\}/).map((p, i) => (i % 2 ? `(?<${p}>[^/]+)` : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  routes.push({ method, pattern: new RegExp(`^${parts.join('')}$`), handler });
};
export const app = { get: route('GET'), post: route('POST'), put: route('PUT'), patch: route('PATCH'), delete: route('DELETE') };

export function hideSecrets(text) {
  try {
    for (const value of Object.values(read('secrets.json'))) {
      if (typeof value === 'string' && value.length >= 4) text = text.replaceAll(value, '•••');
    }
  } catch {
    return 'The app failed, and its secrets file cannot be read.';
  }
  return text;
}
