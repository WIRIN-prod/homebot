// Background loop: reads every running pane, detects choice prompts, sends phone alerts,
// removes orphaned view sessions and fires scheduled runs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { tmux, listPanes, detectPrompt, paneStatus, VIEW_RE } from './tmux.js';
import { loadConf, AGENT_CLIS } from './util.js';
import { parseCron, cronMatches } from './cron.js';

export const prompts = new Map(); // pane_id -> prompt
export const status = new Map();  // pane_id -> { last, mode }
// agent panes only: pane_id -> { agent, state: working|blocked|done|idle, since }. "done" = it finished and nobody has looked yet
export const agentState = new Map();
export const unread = new Set(); // pane_id: finished work somebody has not looked at; set by "Mark unread", cleared when a view shows the window
export const lastRuns = {};       // schedule id -> ISO time
const state = new Map();          // pane_id -> { hash, changedAt, busy, quietSent, running, cmd }
let onRunSchedule = null;

export async function notify(title, message, { tags = 'computer', priority, actions } = {}) {
  const { ntfy } = loadConf('settings');
  if (!ntfy) return false;
  // ntfy reads these headers; titles must be latin1, so strip anything else
  const r = await fetch(ntfy, { method: 'POST', body: message,
    headers: { Title: title.replace(/[^\x20-\x7e]/g, ''), Tags: tags, ...(priority ? { Priority: String(priority) } : {}), ...(actions ? { Actions: actions } : {}) } });
  if (!r.ok) throw new Error(`ntfy answered ${r.status}`);
  return true;
}
// a few at once, then one every `every` ms: whatever a pane prints must not flood the phone
export function limiter(burst, every) {
  const m = new Map();
  return (key, now = Date.now()) => {
    const b = m.get(key) || { n: burst, at: now };
    b.n = Math.min(burst, b.n + (now - b.at) / every); b.at = now; m.set(key, b);
    if (b.n < 1) return false;
    b.n--; return true;
  };
}
const perPane = limiter(5, 60e3), overall = limiter(20, 30e3);
const send = (...a) => notify(...a).catch((e) => console.error('alert failed:', e.message));
const alert = (pane, ...a) => perPane(pane) && overall('') && send(...a);
// the phone alert carries one button: open tmuxlab at that session
const openAction = (base, where) => `view, Open, ${base.replace(/\/+$/, '')}/?go=${encodeURIComponent(where)}, clear=true`;

// tmux names the pane after argv[0], which hides agents run through node, python & co. (gemini, qwen, copilot…)
// or a shell-script wrapper ("bash"). So look at the terminal's foreground program: its name, then its script.
const RUNTIMES = new Set(['node', 'nodejs', 'bun', 'deno', 'python', 'python3', 'bash', 'sh', 'zsh', 'dash']);
function agentOf(r, agents) {
  if (agents.has(r.pane_current_command)) return r.pane_current_command;
  if (!RUNTIMES.has(r.pane_current_command) || r.pane_dead === '1') return '';
  try {
    const fg = fs.readFileSync(`/proc/${r.pane_pid}/stat`, 'utf8').split(') ')[1].split(' ')[5]; // tpgid: the terminal's foreground group
    if (fg === r.pane_pid) return ''; // the shell itself, at its prompt
    const comm = fs.readFileSync(`/proc/${fg}/comm`, 'utf8').trim();
    if (agents.has(comm)) return comm;
    const argv = fs.readFileSync(`/proc/${fg}/cmdline`, 'utf8').split('\0').slice(1, 4);
    for (const a of argv) { const b = a.split('/').pop().replace(/\.(m?js|py)$/, ''); if (agents.has(b)) return b; }
  } catch {}
  return '';
}

// what agents print while they work; when it's gone (and the screen is still) they're done
const WORKING = /esc to (interrupt|cancel)|ctrl\+c to (interrupt|cancel|stop)|press esc to stop/i;
const HINTED = new Set(['claude', 'codex', 'gemini', 'qwen']);
// questions without numbered options (a folder-trust check, a y/n confirm) still need you; checked before WORKING
const ASKING = /enter to (confirm|select)|\[y\/n\]|\(y\/n\)|press enter to continue/i;
// windows someone is looking at right now: "session:window"
const watched = (rows) => new Set(rows.filter((r) => VIEW_RE.test(r.session_name) && r.session_attached !== '0' && r.window_active === '1')
  .map((r) => `${r.session_name.match(VIEW_RE)[1]}:${r.window_index}`));

async function tick() {
  const rows = await listPanes();
  const settings = loadConf('settings');
  const agents = new Set([...AGENT_CLIS, ...(settings.agents || [])]);
  const now = Date.now();
  const looking = watched(rows);
  const seen = new Set();
  for (const r of rows) {
    if (VIEW_RE.test(r.session_name)) continue;
    const id = r.pane_id;
    if (seen.has(id)) continue; seen.add(id);
    const agent = agentOf(r, agents);
    const running = !!agent || !['bash', 'zsh', 'sh', 'fish', 'dash', 'ksh', 'tcsh', 'login', 'tmux'].includes(r.pane_current_command) && r.pane_dead !== '1';
    const where = `${r.session_name}:${r.window_index}`;
    const st = state.get(id) || { hash: '', changedAt: now, busy: false, quietSent: true, running, cmd: r.pane_current_command };
    if (st.running && !running && (r['@tl_cmd'] || agents.has(st.cmd)) && settings.alerts.finished) {
      alert(id, `${where} finished`, `${st.cmd} exited`, { tags: 'white_check_mark' });
    }
    if (running) {
      // visible screen only: after a clear, tmux keeps the old menu in history
      const text = await tmux('capture-pane', '-p', '-J', '-t', id).catch(() => '');
      const hash = crypto.createHash('sha1').update(text).digest('hex');
      if (hash !== st.hash) {
        if (st.hash) { st.busy = true; st.quietSent = false; }
        st.hash = hash; st.changedAt = now;
      }
      const p = detectPrompt(text);
      const before = prompts.get(id);
      if (p) {
        prompts.set(id, p);
        if (settings.alerts.prompts && before?.question !== p.question) {
          alert(id, `${where} needs you`, `${r.pane_current_command}: ${p.question}`,
            { tags: 'warning', priority: 4, actions: settings.base ? openAction(settings.base, where) : undefined });
        }
      } else prompts.delete(id);
      status.set(id, paneStatus(text));
      if (agent) {
        const prev = agentState.get(id);
        const bottom = text.trimEnd().split('\n');
        // agents that show a "working" hint are judged by it alone: a resize or your typing also changes the screen
        const busy = WORKING.test(bottom.slice(-12).join('\n')) || !HINTED.has(agent) && now - st.changedAt < 3000 && st.busy;
        let s = p || ASKING.test(bottom.slice(-4).join('\n')) ? 'blocked' : busy ? 'working' : (prev?.state === 'working' || prev?.state === 'done') ? 'done' : 'idle';
        if (s === 'idle' && unread.has(id)) s = 'done';
        if (looking.has(where)) { unread.delete(id); if (s === 'done') s = 'idle'; }
        agentState.set(id, { agent, state: s, since: prev?.state === s ? prev.since : now });
        // what the agent is doing changed: tell the phone. A numbered question already alerted above.
        if (prev && prev.state !== s) {
          if (s === 'blocked' && !p && settings.alerts.prompts) alert(id, `${where} needs you`, `${agent}: ${bottom.slice(-4).join(' ').replace(/\s+/g, ' ').trim().slice(0, 140)}`, { tags: 'warning', priority: 4, actions: settings.base ? openAction(settings.base, where) : undefined });
          else if (prev.state === 'working' && (s === 'done' || s === 'idle') && settings.alerts.finished) { alert(id, `${where} finished`, `${agent} is done working`, { tags: 'white_check_mark' }); st.quietSent = true; }
        }
      } else agentState.delete(id);
      const quietFor = (now - st.changedAt) / 1000;
      if (!p && agents.has(r.pane_current_command) && st.busy && !st.quietSent && quietFor >= settings.alerts.quietSeconds) {
        st.quietSent = true; st.busy = false;
        if (settings.alerts.quiet) alert(id, `${where} is waiting`, `${r.pane_current_command} stopped producing output ${Math.round(quietFor)}s ago`, { tags: 'hourglass' });
      }
    } else { prompts.delete(id); status.delete(id); agentState.delete(id); st.hash = ''; st.busy = false; }
    st.running = running; st.cmd = r.pane_current_command;
    state.set(id, st);
  }
  for (const id of state.keys()) if (!seen.has(id)) { state.delete(id); prompts.delete(id); status.delete(id); agentState.delete(id); unread.delete(id); }
  // views whose terminal went away (e.g. the server restarted mid-connection)
  const views = new Map();
  for (const r of rows) if (VIEW_RE.test(r.session_name)) views.set(r.session_name, r);
  for (const [name, r] of views) {
    if (r.session_attached === '0' && now / 1000 - +r.session_created > 20) await tmux('kill-session', '-t', `=${name}:`).catch(() => {});
  }
}

// the machine itself: disk or memory nearly full, CPU busy for 5 minutes. One alert per episode.
const low = new Set();
export function machineLevels() {
  const disk = (dir) => { try { const s = fs.statfsSync(dir); return 100 * (1 - s.bavail / s.blocks); } catch { return 0; } };
  let mem = 0;
  try { const m = fs.readFileSync('/proc/meminfo', 'utf8'), get = (k) => +(m.match(new RegExp(`${k}:\\s+(\\d+)`))?.[1] || 0); mem = 100 * (1 - get('MemAvailable') / get('MemTotal')); } catch {}
  return { disk: Math.max(disk('/'), disk(os.homedir())), mem, cpu: 100 * os.loadavg()[1] / os.cpus().length };
}
export function machineAlerts(lv, send) {
  const host = os.hostname();
  for (const [k, limit, title, msg] of [
    ['disk', 90, 'disk almost full', `${lv.disk.toFixed(0)}% used`],
    ['mem', 90, 'memory almost full', `${lv.mem.toFixed(0)}% used`],
    ['cpu', 90, 'CPU busy', `${lv.cpu.toFixed(0)}% for 5 minutes`]]) {
    if (lv[k] >= limit && !low.has(k)) { low.add(k); send(`${host}: ${title}`, msg); }
    else if (lv[k] < limit - 5) low.delete(k); // re-arm once it has clearly recovered
  }
}

let lastMinute = -1;
async function scheduleTick() {
  const d = new Date();
  const m = Math.floor(d.getTime() / 60000);
  if (m === lastMinute) return;
  lastMinute = m;
  if (loadConf('settings').alerts.machine) machineAlerts(machineLevels(), (t, msg) => send(t, msg, { tags: 'rotating_light', priority: 4 }));
  for (const s of loadConf('schedules')) {
    if (!s.enabled) continue;
    let c; try { c = parseCron(s.cron); } catch { continue; }
    if (cronMatches(c, d)) onRunSchedule(s).catch((e) => console.error(`schedule ${s.id} failed:`, e.message));
  }
}

export function startWatcher(runSchedule) {
  onRunSchedule = runSchedule;
  let busy = false;
  setInterval(async () => {
    if (busy) return; busy = true;
    try { await tick(); await scheduleTick(); } catch (e) { console.error('watch:', e.message); } finally { busy = false; }
  }, 2000).unref();
}

