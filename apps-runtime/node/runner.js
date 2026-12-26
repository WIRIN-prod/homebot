// Serves one app: its server.js's routes and its ui/ folder, on one port. Answers as runner.py does.
import { createReadStream, lstatSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { extname, join, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { HttpError, hideSecrets, routes } from './homebot.js';
import { context, Run, startSending } from './record.js';

const folder = process.env.HOMEBOT_APP || '/app';
const ui = join(folder, 'ui');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json', '.pdf': 'application/pdf', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4',
};

function send(res, status, value) {
  const body = JSON.stringify(value) ?? 'null';
  res.writeHead(status, { 'content-type': 'application/json' }).end(body);
}

// The file for a path, only if it really is inside ui/; a folder means its index.html.
// shortcut: whole files only (no caching or byte ranges); add them when an app serves big audio or video.
function uiFile(req, res, path) {
  try {
    if (lstatSync(ui).isSymbolicLink()) return false;
    const root = realpathSync(ui);
    let file = realpathSync(join(root, path));
    if (file !== root && !file.startsWith(root + sep)) return false;
    let info = statSync(file);
    if (info.isDirectory()) {
      if (!path.endsWith('/')) {
        const [raw, query] = req.url.split(/\?(.*)/s);
        res.writeHead(307, { location: `${raw.replace(/^\/+/, '/')}/${query === undefined ? '' : `?${query}`}` }).end();
        return true;
      }
      file = realpathSync(join(file, 'index.html'));
      if (!file.startsWith(root + sep)) return false;
      info = statSync(file);
    }
    if (!info.isFile()) return false;
    res.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': info.size });
    if (req.method === 'HEAD') res.end();
    else pipeline(createReadStream(file), res, () => {});
    return true;
  } catch {
    return false; // not there, or not a path at all
  }
}

const BODY = 10_000_000; // the most a request may carry, as at Caddy
const BODIES = 64_000_000; // and all the requests being answered together, well under the container's memory
let held = 0;

async function body(req) {
  const parts = [];
  let size = 0;
  const tooLarge = () => new HttpError(413, 'The request is larger than 10 MB.');
  if (Number(req.headers['content-length']) > BODY) throw tooLarge();
  for await (const part of req) {
    if ((size += part.length) > BODY) throw tooLarge();
    req.held = size;
    held += part.length;
    if (held > BODIES) throw new HttpError(503, 'The app is receiving too much at once. Try again in a moment.');
    parts.push(part);
  }
  const raw = Buffer.concat(parts);
  if (!raw.length) return undefined;
  const type = req.headers['content-type'];
  if (type && !/[/+]json\b/i.test(type)) return raw;
  try {
    return JSON.parse(raw.toString());
  } catch (e) {
    throw new HttpError(422, `body: ${e.message}`);
  }
}

async function answer(req, res) {
  const [raw, search] = req.url.split(/\?(.*)/s);
  let path;
  try {
    path = decodeURIComponent(raw);
  } catch {
    throw new HttpError(404, 'Not Found');
  }
  if (req.method === 'GET' && path === '/_homebot/health') return send(res, 200, { ok: true });

  const matching = routes.filter((r) => r.pattern.test(path));
  const found = matching.find((r) => r.method === req.method);
  if (found) {
    const given = {
      params: { ...found.pattern.exec(path).groups },
      query: Object.fromEntries(new URLSearchParams(search)),
      headers: req.headers,
      body: await body(req),
    };
    // a run by a page click, kept if it runs a step or fails
    const run = new Run('page', `${req.method} ${found.path}`);
    let value;
    try {
      value = await context.run({ run }, () => found.handler(given));
    } catch (e) {
      if (!(e instanceof HttpError && e.status < 500)) run.fail(`${e?.name ?? 'Error'}: ${e?.message ?? e}`);
      throw e;
    } finally {
      run.end();
    }
    return send(res, 200, value);
  }

  let hasUi = false;
  try {
    hasUi = !lstatSync(ui).isSymbolicLink() && statSync(ui).isDirectory();
  } catch {}
  const reading = req.method === 'GET' || req.method === 'HEAD';
  if (hasUi && reading && uiFile(req, res, path)) return;
  if (hasUi ? !reading : matching.length) throw new HttpError(405, 'Method Not Allowed');
  throw new HttpError(404, 'Not Found');
}

// The app's "homebot" is always this one, whatever its own packages hold.
const homebot = new URL('./homebot.js', import.meta.url).href;
registerHooks({
  resolve: (specifier, context, next) => (specifier === 'homebot' ? { url: homebot, shortCircuit: true } : next(specifier, context)),
});
await import(pathToFileURL(join(folder, 'server.js')).href);

// after the import, so an app that cannot load still fails; a later stray error must not stop it
process.on('uncaughtException', (e) => console.error(e));

startSending(); // what ran, here and in the flows, told to Homebot

createServer((req, res) => {
  answer(req, res).catch((e) => {
    const status = e instanceof HttpError ? e.status : 500;
    // the id of Homebot's trace, when it sent one: in the answer and the log, so the two can be matched
    const trace = /^00-([0-9a-f]{32})-/.exec(req.headers.traceparent || '')?.[1].replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
    if (trace) console.error(JSON.stringify({ level: status >= 500 ? 'error' : 'warn', request: trace, status }));
    if (status === 500) console.error(e);
    const message = hideSecrets(status === 500 ? `${e?.name ?? 'Error'}: ${e?.message ?? e}` : String(e.message));
    if (res.headersSent) res.destroy();
    else send(res, status, { error: message.slice(0, 2000), request: trace });
  }).finally(() => { held -= req.held || 0; });
}).listen(Number(process.env.HOMEBOT_PORT || 8000), '0.0.0.0');
