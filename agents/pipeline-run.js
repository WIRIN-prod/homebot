// One pipeline command, on its own. Run as a script it does `bash -lc <command>`, keeping a log and a result in files; the agent
// service only starts it, reads those files and stops it, so a restart of the service neither kills the command nor loses it.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OWN_ENV, isEnv } from './branch-check.js';
import { environ } from './check.js';
import { hidePatterns } from './hide.js';

const SELF = fileURLToPath(import.meta.url);
const RUN_MS = 30 * 60_000;
const HALF = 1000 * 1024; // of the log: its start and its end are kept, 2 MB in all at most
const LINE_MAX = 100_000;
const KEY_LINES = 500; // longer than any private key, so a stray "BEGIN" line does not swallow the whole log
const START_MS = 15_000; // for the script to say it is there
const HIDDEN = '[hidden]';
const NAME = /^[A-Za-z0-9][\w.-]*$/;

const filesOf = (dir, name) => {
  if (!NAME.test(name)) throw new Error('Not a step name.');
  const base = path.resolve(dir, name);
  return { spec: `${base}.json`, log: `${base}.log`, pid: `${base}.pid`, stop: `${base}.stop`, result: `${base}.result.json` };
};
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const json = (file) => { try { return JSON.parse(read(file)); } catch { return null; } };
const write = (file, text) => { fs.writeFileSync(`${file}.tmp`, text, { mode: 0o600 }); fs.renameSync(`${file}.tmp`, file); };

export function runDir(run, under = path.join(path.dirname(process.env.AGENTS_STATE || path.join(os.homedir(), '.config/homebot/workspace.json')), 'pipelines')) {
  if (!NAME.test(run)) throw new Error('Not a run.');
  return path.join(under, run);
}

export const tail = (dir, name, size) => read(filesOf(dir, name).log).slice(-size);

const runnerOf = (files) => { // the script's process id, while it is still that script
  const pid = Number(read(files.pid));
  return pid && read(`/proc/${pid}/cmdline`).split('\0').includes(files.spec) ? pid : 0;
};
// everything a command started carries its name in the environment, also what left its process group
function sweep(spec) {
  const mark = `HOMEBOT_JOB=${spec}`;
  for (const pid of fs.readdirSync('/proc')) {
    if (/^\d+$/.test(pid) && read(`/proc/${pid}/environ`).split('\0').includes(mark)) try { process.kill(Number(pid), 'SIGKILL'); } catch {}
  }
}

// envDirs: where the project's .env files are (a clean copy has none, so give the project's folder too).
// systemd: a unit of its own, as restarting the agent service kills everything in the service's group, detached or not.
// env: stored secrets the command is given (a workspace's runs only, always detached), hidden from its log like .env values
export function start(dir, name, { command, cwd, ms = RUN_MS, envDirs = [cwd], env = {}, hide = [], detached = !!process.env.AGENTS_FAKE }) {
  const files = filesOf(dir, name);
  if (status(dir, name)?.running) throw new Error('That step is already running.');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const file of Object.values(files)) fs.rmSync(file, { force: true });
  write(files.spec, JSON.stringify({ command, cwd, ms, envDirs, hide, startedAt: Date.now() }));
  if (!detached && asUnit(files)) return;
  const child = spawn(process.execPath, [SELF, files.spec], { detached: true, stdio: 'ignore', env: { ...environ(), ...env } });
  child.on('error', () => {}); // status() finds no process and calls it failed
  child.unref();
}

function asUnit(files) {
  // the unit does not get this service's keys, which it must know to hide them: handed over in memory (tmpfs), read once
  const hand = process.env.XDG_RUNTIME_DIR && path.join(process.env.XDG_RUNTIME_DIR, `homebot-run-${randomUUID()}`);
  if (!hand) return false;
  fs.writeFileSync(hand, JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => OWN_ENV.test(k)))), { mode: 0o600 });
  const made = spawnSync('systemd-run', ['--user', '--collect', '--quiet', `--unit=${path.basename(hand)}`, `--setenv=PATH=${process.env.PATH}`, '--setenv=CI=1', '--', process.execPath, SELF, files.spec, hand], { stdio: 'ignore', timeout: 10_000 });
  if (made.status !== 0) fs.rmSync(hand, { force: true });
  return made.status === 0;
}

// null: never started. Otherwise running, or how it ended.
export function status(dir, name) {
  const files = filesOf(dir, name);
  const spec = json(files.spec);
  if (!spec) return null;
  let result = json(files.result);
  if (!result) {
    const running = runnerOf(files) || (!read(files.pid) && Date.now() - spec.startedAt < START_MS);
    result = json(files.result); // it may have ended while we looked
    if (running && !result) return { running: true, startedAt: spec.startedAt };
    if (!result) {
      sweep(files.spec);
      result = { passed: false, code: null, timedOut: false, stopped: fs.existsSync(files.stop), lost: true, startedAt: spec.startedAt, endedAt: Date.now() };
      write(files.result, JSON.stringify(result));
    }
  }
  return { running: false, ...result };
}

export async function stop(dir, name) {
  const files = filesOf(dir, name);
  if (!status(dir, name)?.running) return;
  write(files.stop, '');
  let told = false;
  for (const end = Date.now() + 8000; Date.now() < end && status(dir, name).running; await new Promise((r) => setTimeout(r, 50))) {
    const pid = runnerOf(files);
    if (pid && !told) try { process.kill(pid, 'SIGTERM'); told = true; } catch {}
  }
  const pid = runnerOf(files);
  if (pid) try { process.kill(pid, 'SIGKILL'); } catch {}
  sweep(files.spec);
}

// ---- the script ----

// the values that must not reach the log: the project's .env files and Homebot's own keys, 8 characters or longer
function valuesToHide(envDirs, own, given = []) {
  const found = new Set();
  const add = (value) => { for (const part of value.split(/\r?\n|\\n/)) if (part.trim().length >= 8) found.add(part.trim()); };
  for (const [key, value] of Object.entries(own)) if (OWN_ENV.test(key) && !fs.existsSync(value)) add(value); // a path is no secret
  for (const key of given) add(own[key] || '');
  const walk = (dir, deep) => {
    let entries = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch {}
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (deep < 3 && !/^(node_modules|\.git)$/.test(entry.name)) walk(full, deep + 1); continue; }
      if (!isEnv(full)) continue;
      for (const [, raw] of read(full).matchAll(/^[ \t]*(?:export[ \t]+)?[A-Za-z_][\w.-]*[ \t]*=[ \t]*("(?:\\[\s\S]|[^"\\])*"|'[^']*'|[^\n]*)/gm)) {
        const quoted = /^(["'])[\s\S]*\1$/.test(raw);
        add(quoted ? raw.slice(1, -1) : raw);
        if (!quoted) add(raw.replace(/\s+#.*$/, ''));
      }
    }
  };
  for (const dir of envDirs) walk(dir, 0);
  return [...found].sort((a, b) => b.length - a.length); // the longest first, so none is left half shown
}

function logFile(file) {
  const head = [], tail = [];
  let headBytes = 0, tailBytes = 0, left = 0, dirty = true;
  const flush = () => {
    if (!dirty) return;
    dirty = false;
    write(file, [...head, left ? `[… ${left} bytes left out …]\n` : '', ...tail].join(''));
  };
  flush();
  return {
    flush,
    add(line) {
      const text = `${line}\n`, bytes = Buffer.byteLength(text);
      dirty = true;
      if (!tail.length && headBytes + bytes <= HALF) { head.push(text); headBytes += bytes; return; }
      tail.push(text); tailBytes += bytes;
      while (tailBytes > HALF) { const gone = Buffer.byteLength(tail.shift()); tailBytes -= gone; left += gone; }
    },
  };
}

// one of the command's two outputs, cleaned line by line: nothing is written before its line is whole
function cleaner(values, add) {
  let pending = '', skipping = false, inKey = 0;
  const outsideKeys = (line) => { // a private key is hidden whole; null: nothing of this line is left
    if (inKey) {
      const end = /-----END (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/.exec(line);
      if (end) { inKey = 0; return outsideKeys(line.slice(end.index + end[0].length)) || null; }
      if (++inKey <= KEY_LINES) return null;
      inKey = 0;
    }
    const begin = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?(?:-----)?/.exec(line);
    if (!begin) return line;
    inKey = 1;
    return line.slice(0, begin.index) + HIDDEN + (outsideKeys(line.slice(begin.index + begin[0].length)) ?? '');
  };
  const clean = (line) => {
    if (line.length > LINE_MAX) { outsideKeys(line); return add('[a line too long to check, left out]'); }
    let text = outsideKeys(line);
    if (text === null) return;
    for (const value of values) text = text.replaceAll(value, HIDDEN);
    add(hidePatterns(text, HIDDEN));
  };
  return {
    data(chunk) {
      const lines = (pending + chunk).split(/\r?\n|\r(?!$)/);
      pending = lines.pop();
      for (const line of lines) { if (skipping) { outsideKeys(line); skipping = false; } else clean(line); }
      if (pending.length > LINE_MAX) { if (!skipping) clean(pending); else outsideKeys(pending); skipping = true; pending = ''; }
    },
    end() { if (pending && !skipping) clean(pending.replace(/\r$/, '')); pending = ''; },
  };
}

function main(specFile, hand) {
  const spec = json(specFile);
  const files = filesOf(path.dirname(specFile), path.basename(specFile, '.json'));
  const own = { ...process.env, ...(hand && json(hand)) };
  if (hand) fs.rmSync(hand, { force: true });
  let child, stopped = false, timedOut = false, ended = false;
  const kill = () => { if (!child?.pid) return; try { process.kill(-child.pid, 'SIGKILL'); } catch {} sweep(files.spec); };
  process.on('SIGTERM', () => { stopped = fs.existsSync(files.stop); kill(); if (!child) process.exit(); });
  write(files.pid, String(process.pid));
  const log = logFile(files.log);
  const end = (code) => {
    if (ended) return;
    ended = true;
    for (const output of outputs) output.end();
    log.flush();
    write(files.result, JSON.stringify({ passed: code === 0 && !stopped && !timedOut, code, timedOut, stopped, lost: false, startedAt: spec.startedAt, endedAt: Date.now() }));
    process.exit();
  };
  const values = valuesToHide(spec.envDirs, own, spec.hide);
  const outputs = [cleaner(values, log.add), cleaner(values, log.add)];
  if (fs.existsSync(files.stop)) { stopped = true; return end(null); }
  const failed = (e) => { log.add(e.message); end(null); };
  try {
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !OWN_ENV.test(k) || spec.hide?.includes(k))), CI: '1', HOMEBOT_JOB: files.spec };
    child = spawn('bash', ['-lc', spec.command], { cwd: spec.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  } catch (e) { return failed(e); }
  [child.stdout, child.stderr].forEach((stream, i) => stream.setEncoding('utf8').on('data', outputs[i].data));
  child.on('error', failed);
  let code = null;
  child.on('exit', (c) => { code = c; kill(); setTimeout(() => end(code), 2000); }); // the second wait is for a pipe something still holds
  child.on('close', () => end(code));
  setInterval(log.flush, 500);
  setTimeout(() => { timedOut = true; kill(); }, spec.ms);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === SELF) main(path.resolve(process.argv[2]), process.argv[3]);
