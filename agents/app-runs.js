// What ran in an app: one small file per run in <app>/runs/, which the app cannot write. An app's runner reports each
// run as a whole, again after every change (apps-runtime/python/record.py, node/record.js). All of it is untrusted.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fail } from './check.js';

export const KEPT = 50, KEPT_ALL = 300; // per trigger (kind and name), and per app
export const SILENT = 90_000; // a run that is going reports every 20 s; silent this long, it was cut off
const STEPS = 50, TEXT = 2000, LOG = 4000, VALUE = 4000, ITEMS = 50, RECORD = 200_000;
const RUN = /^[A-Za-z0-9-]{1,64}$/, TRIGGERS = ['page', 'schedule', 'webhook', 'hand'], STATES = ['running', 'ok', 'failed'];

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 7)}… (cut)` : s);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// secrets first, then the cut, so no half of one is left; also as they look inside JSON and in an address
export function hider(secrets) {
  const forms = [...new Set(secrets.filter((v) => typeof v === 'string' && v.length >= 4)
    .flatMap((v) => [v, JSON.stringify(v).slice(1, -1), encodeURIComponent(v.toWellFormed())]))].sort((a, b) => b.length - a.length);
  return (s) => forms.reduce((t, v) => t.replaceAll(v, '•••'), s);
}

function clean(report, secrets, now) {
  const hide = hider(secrets);
  const text = (v, n = TEXT) => cut(hide(typeof v === 'string' ? v : ''), n);
  const plain = (v, depth = 0) => {
    if (typeof v === 'string') return text(v);
    if (v === null || typeof v !== 'object') return typeof v === 'number' || typeof v === 'boolean' ? v : null;
    if (depth > 6) return '…';
    if (Array.isArray(v)) return v.slice(0, ITEMS).map((x) => plain(x, depth + 1));
    return Object.fromEntries(Object.entries(v).slice(0, ITEMS).map(([k, x]) => [text(k, 200), plain(x, depth + 1)]));
  };
  const value = (v) => { const p = plain(v), s = JSON.stringify(p); return s.length > VALUE ? cut(s, VALUE) : p; };
  const time = (v) => (Number.isFinite(v) && v > 0 ? Math.min(v, now + SILENT) : undefined);
  const common = (from, name) => ({
    name: text(name, 200), status: STATES.includes(from.status) ? from.status : 'failed', started: time(from.started) ?? now,
    ...(time(from.ended) === undefined ? {} : { ended: time(from.ended) }),
    ...(from.error ? { error: text(from.error) } : {}), ...(from.log ? { log: text(from.log, LOG) } : {}),
  });

  if (!isObject(report) || typeof report.run !== 'string' || !RUN.test(report.run) || !TRIGGERS.includes(report.trigger)
    || !Number.isSafeInteger(report.seq) || report.seq <= 0 || !STATES.includes(report.status)) throw fail(400, 'That is not a run’s report.');
  const steps = (Array.isArray(report.steps) ? report.steps : []).slice(0, STEPS).filter(isObject).map((s) => ({
    ...common(s, s.name), ...('input' in s ? { input: value(s.input) } : {}), ...('output' in s ? { output: value(s.output) } : {}),
  }));
  const record = {
    run: report.run, seq: report.seq, trigger: report.trigger, version: Number.isSafeInteger(report.version) ? report.version : 0,
    ...common(report, report.name), steps, heard: Math.min(Math.floor(report.seq / 1000), now),
  };
  if (Number.isSafeInteger(report.dropped) && report.dropped > 0) record.dropped = report.dropped;
  if (JSON.stringify(record).length > RECORD) for (const s of record.steps) { delete s.input; delete s.output; delete s.log; }
  return record;
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
// a file is <trigger>~<name's hash>~<started>~<run>.json, so finding and pruning need no reading
const filesIn = (dir) => { try { return fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return []; } };
const startedOf = (file) => file.split('~')[2];
const runOf = (file) => file.split('~')[3];

function prune(dir) {
  const newest = filesIn(dir).sort((a, b) => startedOf(b).localeCompare(startedOf(a)));
  const counts = new Map();
  let all = 0;
  for (const file of newest) {
    const trigger = file.slice(0, file.indexOf('~', file.indexOf('~') + 1));
    counts.set(trigger, (counts.get(trigger) || 0) + 1);
    if (counts.get(trigger) > KEPT || ++all > KEPT_ALL) fs.rmSync(path.join(dir, file), { force: true });
  }
}

// Why a run does not fit the graph of its code (apps-runtime/python/graph.py), or ''. Steps are in the order they
// started: each must be one the trigger can reach after the one before, unless the two repeat or run side by side.
export function unfit(graph, run) {
  if (!run.steps.length) return '';
  const path = graph.paths.find((p) => p.name === run.name);
  if (!path) return `${run.name} ran steps, but the canvas has no such trigger.`;
  const reaches = (from, to) => {
    const seen = new Set(), look = [from];
    while (look.length) {
      const at = look.pop();
      for (const e of path.edges) if (e.from === at && !seen.has(e.to)) { seen.add(e.to); look.push(e.to); }
    }
    return seen.has(to);
  };
  const follows = (a, b) => a.loose || b.loose || a.groups?.some((g) => b.groups?.includes(g)) || reaches(a.id, b.id);
  let before = null;
  for (const { name } of run.steps) {
    const nodes = path.nodes.filter((n) => n.step === name);
    if (!nodes.length) return `${run.name} ran the step ${name}, which the canvas does not show there.`;
    if (before && !before.nodes.some((a) => nodes.some((b) => follows(a, b)))) return `${run.name} ran ${name} after ${before.name}, an order the canvas does not show.`;
    before = { name, nodes };
  }
  return '';
}

export function createRuns({ now = Date.now } = {}) {
  // closed when read, so nothing stays "running" for ever and a late report still counts
  const closed = (r) => {
    if (r.status !== 'running' || now() - r.heard <= SILENT) return r;
    return { ...r, status: 'cut', steps: r.steps.map((s) => (s.status === 'running' ? { ...s, status: 'cut' } : s)) };
  };
  return {
    // the same report twice, or an older one, changes nothing
    save(dir, report, secrets = []) {
      const record = clean(report, secrets, now());
      const old = filesIn(dir).find((f) => runOf(f) === `${record.run}.json`);
      if (old && readJson(path.join(dir, old))?.seq >= record.seq) return;
      const hash = crypto.createHash('sha256').update(record.name).digest('hex').slice(0, 8);
      const file = old || `${record.trigger}~${hash}~${String(Math.floor(record.started)).padStart(15, '0')}~${record.run}.json`;
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(dir, `${file}.new`), JSON.stringify(record), { mode: 0o600 });
      fs.renameSync(path.join(dir, `${file}.new`), path.join(dir, file));
      if (!old) prune(dir);
      return record;
    },
    // newest first, the steps only counted; `since` and `limit` are read off the file names, so older runs cost nothing
    list: (dir, { since = 0, limit = KEPT_ALL } = {}) => filesIn(dir).filter((f) => Number(startedOf(f)) >= since).sort((a, b) => startedOf(b).localeCompare(startedOf(a))).slice(0, limit)
      .map((f) => readJson(path.join(dir, f))).filter(Boolean).map(closed)
      .map(({ run, trigger, name, version, status, started, ended, error, steps }) => ({ run, trigger, name, version, status, started, ...(ended ? { ended } : {}), ...(error ? { error } : {}),
        steps: steps.length, failedSteps: steps.filter((s) => s.status === 'failed' || s.status === 'cut').length })),
    get(dir, run) {
      const file = RUN.test(run || '') && filesIn(dir).find((f) => runOf(f) === `${run}.json`);
      const record = file && readJson(path.join(dir, file));
      return record ? closed(record) : null;
    },
  };
}
