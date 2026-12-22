// What an app's server.js imports: import { app, step, secret, dataDir, HttpError } from 'homebot'.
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
