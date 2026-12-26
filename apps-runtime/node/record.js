// The record of what ran in this app, as python/record.py keeps it: each run is reported whole, again after every change,
// and waits in data/.homebot/outbox/ until Homebot has it. Also sends what the flows (Python) leave there.
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'node:util';

export const dataDir = process.env.HOMEBOT_DATA || '/data';
const config = process.env.HOMEBOT_CONFIG || '/homebot'; // app.json and secrets.json, written by Homebot
const outbox = join(dataDir, '.homebot', 'outbox');
const STEPS = 50, TEXT = 2000, LOG = 4000, VALUE = 4000, ITEMS = 50, WAITING = 200;
const BEAT = 20_000; // a run that is going reports again this often; Homebot closes one that has gone silent

// read on every use, so a changed setting or secret needs no restart
export function read(name) {
  try {
    return JSON.parse(readFileSync(join(config, name), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
}

// reads the secrets once, for however many strings are then hidden
function hiding() {
  const values = Object.values(read('secrets.json')).filter((v) => typeof v === 'string' && v.length >= 4);
  // also as they look inside JSON and in an address
  const forms = [...new Set(values.flatMap((v) => [v, JSON.stringify(v).slice(1, -1), encodeURIComponent(v.toWellFormed())]))];
  forms.sort((a, b) => b.length - a.length);
  return (text) => forms.reduce((t, form) => t.replaceAll(form, '•••'), text);
}
export const hide = (text) => hiding()(text);
// for what is cut as it is kept: hidden first, so no half of a secret is left at the cut
const safe = (text) => { try { return hide(text); } catch { return ''; } };

const cut = (s, n = TEXT) => (s.length > n ? `${s.slice(0, n - 7)}… (cut)` : s);
const NODES = 2000; // values looked at in one input or output: more than the record can hold

// secrets first, then the cut, so no half of one is left
function plain(value, hidden, left, depth = 0) {
  if (--left.n < 0) return '…';
  if (typeof value === 'string') return cut(hidden(value));
  if (typeof value === 'bigint') return String(value);
  if (value === null || typeof value !== 'object') return typeof value === 'function' ? '(a function)' : value;
  if (ArrayBuffer.isView(value)) return `(${value.byteLength} bytes)`;
  if (depth > 6) return '…';
  const inner = (x) => plain(x, hidden, left, depth + 1);
  if (typeof value.toJSON === 'function') return inner(value.toJSON());
  if (Array.isArray(value) || value instanceof Set) return [...value].slice(0, ITEMS).map(inner);
  const entries = value instanceof Map ? [...value] : Object.entries(value);
  return Object.fromEntries(entries.slice(0, ITEMS).map(([k, x]) => [cut(hidden(String(k)), 200), inner(x)]));
}

// a value as the record keeps it: JSON, cut, without secrets
function shown(value) {
  try {
    const p = plain(value, hiding(), { n: NODES }), s = JSON.stringify(p);
    return s?.length > VALUE ? cut(s, VALUE) : p;
  } catch {
    return '(cannot be shown)';
  }
}

export const context = new AsyncLocalStorage(); // { run, step }
const open = new Set();
let beating;

const finished = (part, hidden) => ({
  ...part,
  ...(part.log === undefined ? {} : { log: cut(hidden(part.log), LOG) }),
  ...(part.error === undefined ? {} : { error: cut(hidden(part.error)) }),
});
const waiting = () => readdirSync(outbox).filter((f) => f.endsWith('.json')).sort((a, b) => a.split('.')[1] - b.split('.')[1]);

// One run. Nothing is kept until it has a step or an error.
export class Run {
  seq = 0;

  constructor(trigger, name) {
    Object.assign(this, { trigger, name });
  }

  open() {
    if (this.record) return true;
    // no way to Homebot (a test, say): no record; a half-written ask.json costs this run's, never the click
    try {
      if (!read('ask.json').url) return false;
    } catch {
      return false;
    }
    this.record = { run: crypto.randomUUID(), trigger: this.trigger, name: this.name, version: Number(process.env.HOMEBOT_VERSION) || 0, status: 'running', started: Date.now(), steps: [] };
    // a step that starts after its request has ended: nothing will end this run again, so it is kept closed
    if (this.done) Object.assign(this.record, { status: 'ok', ended: Date.now() });
    else open.add(this);
    beating ??= setInterval(() => open.forEach((run) => run.save()), BEAT).unref();
    return true;
  }

  addStep(name, input) {
    if (!this.open()) return null;
    if (this.record.steps.length >= STEPS) {
      this.record.dropped = (this.record.dropped || 0) + 1;
      return null;
    }
    const step = { name, status: 'running', started: Date.now(), input: shown(input) };
    this.record.steps.push(step);
    this.save();
    return step;
  }

  fail(error) {
    try {
      if (this.open()) Object.assign(this.record, { status: 'failed', error: safe(error).slice(0, 10 * TEXT) });
    } catch {} // the app's own failure is the one to report
  }

  end() {
    this.done = true;
    if (!this.record) return;
    if (this.record.status === 'running') this.record.status = 'ok';
    this.record.ended = Date.now();
    open.delete(this);
    this.save();
  }

  // never breaks the app: a full disk or an odd value only costs the record
  save() {
    try {
      this.seq = Math.max(this.seq + 1, Date.now() * 1000);
      const hidden = hiding();
      const record = { ...finished(this.record, hidden), seq: this.seq, steps: this.record.steps.map((s) => finished(s, hidden)) };
      let body = JSON.stringify(record);
      if (body.length > 300_000) body = JSON.stringify({ ...record, steps: record.steps.map(({ input, output, log, ...s }) => s) }); // more than Homebot takes
      mkdirSync(outbox, { recursive: true });
      // Homebot has been away a long time: the oldest go
      if (!this.file) for (const old of waiting().slice(0, -WAITING)) rmSync(join(outbox, old), { force: true });
      const part = join(outbox, `.${record.run}.tmp`), before = this.file;
      writeFileSync(part, body);
      this.file = join(outbox, `${record.run}.${this.seq}.json`);
      renameSync(part, this.file);
      if (before) rmSync(before, { force: true });
      setImmediate(send);
    } catch (e) {
      console.error(`record: this run could not be kept: ${e.name}`);
    }
  }
}

// Around one step; a failure or a promise passes through as it is.
export function stepping(name, input, call) {
  const at = context.getStore();
  if (!at) return call();
  const step = at.run.addStep(name, input);
  const done = (status, more) => {
    if (!step) return;
    Object.assign(step, { status, ended: Date.now(), ...more });
    at.run.save();
  };
  const failed = (e) => {
    done('failed', { error: safe(`${e?.name ?? 'Error'}: ${e?.message ?? e}`).slice(0, 10 * TEXT) });
    throw e;
  };
  const ok = (output) => {
    done('ok', { output: shown(output) });
    return output;
  };
  let out;
  try {
    out = context.run({ run: at.run, step }, call);
  } catch (e) {
    failed(e);
  }
  return typeof out?.then === 'function' ? out.then(ok, failed) : ok(out);
}

// printed lines belong to the step that prints them
for (const name of ['log', 'info', 'warn', 'error', 'debug']) {
  const print = console[name].bind(console);
  console[name] = (...args) => {
    const step = context.getStore()?.step;
    // some room, so hiding comes before the cut
    if (step && (step.log?.length ?? 0) < 2 * LOG) step.log = safe(`${step.log ?? ''}${format(...args)}\n`).slice(0, 2 * LOG);
    print(...args);
  };
}

let sending = false, again = 0, started = false;

// everything that waits, the newest report of each run
async function send() {
  if (!started || sending || Date.now() < again) return;
  sending = true;
  try {
    const at = read('ask.json');
    if (!at.url) return;
    const runs = new Map();
    for (const file of waiting()) runs.set(file.split('.')[0], [...(runs.get(file.split('.')[0]) || []), file]);
    for (const files of runs.values()) {
      let body;
      try { body = readFileSync(join(outbox, files.at(-1))); } catch { continue; } // a newer one has taken its place
      const r = await fetch(`${at.url}/record/${at.app}`, { method: 'POST', body, signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json', authorization: `Bearer ${at.key}` } });
      await r.arrayBuffer();
      if (![200, 400, 413].includes(r.status)) throw new Error('not taken'); // 400 and 413 would never be
      for (const file of files) rmSync(join(outbox, file), { force: true });
    }
  } catch (e) {
    if (e.code !== 'ENOENT') again = Date.now() + 5000; // no outbox yet is not a failure
  } finally {
    sending = false;
  }
}

export function startSending() {
  started = true;
  setInterval(send, 1000).unref(); // a flow run leaves its reports without waking this
}
