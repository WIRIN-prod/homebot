// Editing a pipeline's steps. They are kept as the service returns them: the checks first, then the deploy steps, each in order.
const sorted = (steps) => [...steps.filter((s) => s.group === 'check'), ...steps.filter((s) => s.group === 'deploy')];

export function addStep(steps, group, name = '', command = '') {
  let id = 'step', n = 2;
  while (steps.some((s) => s.id === id)) id = `step-${n++}`;
  return sorted([...steps, { id, name, command, group, restarts: false }]);
}

export const setStep = (steps, id, change) => steps.map((s) => (s.id === id ? { ...s, ...change } : s));

// one up (-1) or down (1) among the steps of its own group
export function moveStep(steps, id, by) {
  const step = steps.find((s) => s.id === id), mine = steps.filter((s) => s.group === step.group), other = mine[mine.indexOf(step) + by];
  return other ? steps.map((s) => (s === step ? other : s === other ? step : s)) : steps;
}

// to the end of the other group; only a deploy step can restart Homebot
export function switchGroup(steps, id) {
  const step = steps.find((s) => s.id === id), group = step.group === 'check' ? 'deploy' : 'check';
  return sorted([...steps.filter((s) => s !== step), { ...step, group, restarts: false }]);
}

// a run's state: the word shown for it, and its look (the live view's states)
export const RUN_STATES = {
  queued: ['Building', 'working'], preparing: ['Building', 'working'], checking: ['Building', 'working'], waiting: ['Waiting for your OK', 'needs'],
  quiet: ['Waiting for quiet', 'waiting'], deploying: ['Deploying', 'working'], deployed: ['Deployed', 'done'], built: ['Built', 'done'], failed: ['Failed', 'failed'],
  stopped: ['Stopped', 'failed'], replaced: ['Replaced by a newer run', 'waiting'],
};

const NODE = { waiting: 'waiting', running: 'working', done: 'done', failed: 'failed' };
export function took(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor(s / 60) % 60} min`;
}

// where a failed step's log first says what went wrong: 12 lines from just before it, `at` the line among them (-1: none
// looks like a failure, so these are the last ones), `cut`: the log has more. A test that passed may name an error, so those lines do not count.
const WRONG = /^\s*(not ok\b|[✖✗×❌]|FAIL\b|FAILED\b|ERROR\b|E {3})|\b(Traceback|fatal:|npm ERR!|npm error|panic:|command not found)|\b\w*(Error|Exception)\b:?|\berror(:|\[| TS\d)|\bfailed\b/i;
const FINE = /^\s*(ok\b|[✔✓]|PASS\b)|\b0 (failed|errors?|failures)\b|\b(failed|errors?|fail):? 0\b/i;
export function failureIn(log) {
  const all = log.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim().split('\n'), first = all.findIndex((l) => WRONG.test(l) && !FINE.test(l));
  const from = first < 0 ? Math.max(0, all.length - 12) : Math.max(0, first - 2), lines = all.slice(from, from + 12);
  return { lines, at: first < 0 ? -1 : first - from, cut: lines.length < all.length };
}

// a run as the live view draws it: Merged, each check, your OK, each deploy step. `step` is the run's step a node stands for.
export function runGraph(run, now) {
  const step = (s) => ({ id: `s:${s.id}`, step: s.id, title: s.name, state: NODE[s.state],
    detail: s.started ? took((s.ended || now) - s.started) : ['failed', 'stopped', 'replaced'].includes(run.state) ? 'Did not run' : 'Not started' });
  const checks = run.steps.filter((s) => s.group === 'check').map(step), deploys = run.steps.filter((s) => s.group === 'deploy').map(step);
  // a run that is over keeps `ok` if you gave it
  const ok = run.ok ? ['done', 'Given'] : run.state === 'waiting' ? ['needs', 'Waiting for you'] : ['waiting', 'Not given'];
  const nodes = [{ id: 'start', title: run.pr ? 'Merged' : 'Started by you', state: 'done', detail: run.sha ? run.sha.slice(0, 7) : 'Getting main' }, ...checks,
    ...(deploys.length ? [{ id: 'ok', title: 'Your OK', state: ok[0], detail: ok[1] }, ...deploys] : [])];
  return { nodes, links: nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id })) };
}

// why a command cannot work in a workspace, or ''. shortcut: told by the program's name, so a script that calls one is not seen
export const cannotRun = (command) => (/(^|[;&|({]\s*|\b(?:then|do|exec|env|time|nohup)\s+)(sudo\s+)?(docker|docker-compose|podman|systemctl|loginctl|journalctl|sudo)(?=\s|$)/m.test(command)
  ? 'It cannot work in a workspace, which has no Docker, systemd or sudo.' : '');
