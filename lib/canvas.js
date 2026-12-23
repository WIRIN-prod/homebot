// The canvas's arithmetic: where each trigger and step of an app's graph (apps-runtime/python/graph.py) sits, and what one
// recorded run did to each of them. The screen is app/ui/app-canvas.js.

export const CARD = 96, COL = 260, ROW = 170; // a card with its name under it takes one COL by ROW cell

export const took = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

// "0 10,15 * * *" as words; anything it cannot read stays as the cron
export function sayCron(cron) {
  if (!cron) return 'Manual only';
  const [min, hour, dom, mon, dow] = cron.trim().split(/\s+/);
  const every = /^\*\/(\d+)$/.exec(min);
  if (every && hour === '*' && dom === '*' && mon === '*' && dow === '*') return `Every ${every[1]} minutes`;
  if (/^\d+$/.test(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*') return min === '0' ? 'Every hour' : `Every hour at :${min.padStart(2, '0')}`;
  if (/^\d+$/.test(min) && /^\d+(,\d+)*$/.test(hour || '') && dom === '*' && mon === '*' && ['*', '1-5'].includes(dow)) {
    const times = hour.split(',').map((h) => `${h.padStart(2, '0')}:${min.padStart(2, '0')}`);
    return `${dow === '*' ? 'Every day' : 'Weekdays'} at ${times.length > 1 ? `${times.slice(0, -1).join(', ')} and ${times.at(-1)}` : times[0]}`;
  }
  return cron;
}

const described = (path, t) => ({
  page: () => ({ name: path.name, note: 'Page click' }),
  schedule: () => ({ name: 'Schedule', note: sayCron(t.cron) }),
  webhook: () => ({ name: 'Webhook', note: t.on ? path.name : 'Off' }),
  job: () => ({ name: 'Background job', note: `Started by ${t.from.join(', ')}` }),
  hand: () => ({ name: 'By hand', note: path.name }),
}[t.type]());

// Left to right, one lane per path. A step's column is its longest way from the trigger; a connection that passes a
// column takes a row there, so it never runs behind a card, and those going to the same step under the same label share
// it (every step that may fail into one handler, say). `rows` are the heights it takes in the columns it passes.
export function layout(graph) {
  const nodes = [], edges = [];
  let top = 0, width = 0;
  graph.paths.forEach((path, i) => {
    const triggers = path.triggers.map((t, k) => ({ id: `${i}:t${k}`, path: i, trigger: t.type, ...described(path, t), x: 0, y: top + k * ROW }));
    const depth = { start: 0 }, y = {};
    for (const n of path.nodes) depth[n.id] = 1 + Math.max(0, ...path.edges.filter((e) => e.to === n.id).map((e) => depth[e.from] ?? 0));
    const links = path.edges.flatMap((e) => (e.from === 'start' ? triggers.map((t) => ({ ...e, source: t.id, at: t.y })) : [{ ...e, source: `${i}:${e.from}` }])
      .map((l) => ({ ...l, rows: [] })));
    const last = Math.max(0, ...path.nodes.map((n) => depth[n.id]));
    let bottom = top + (triggers.length - 1) * ROW;
    const height = (l) => l.rows.at(-1) ?? (l.from === 'start' ? l.at : y[l.from]);
    for (let col = 1; col <= last; col++) {
      // a step goes level with the highest thing leading to it; what only passes by goes under the steps wanting that row
      const passing = new Map();
      for (const l of links) {
        if (depth[l.from] >= col || depth[l.to] <= col) continue;
        const key = `${l.to} ${l.label || ''}`;
        passing.set(key, [...passing.get(key) || [], l]);
      }
      const cells = [
        ...path.nodes.filter((n) => depth[n.id] === col).map((n) => ({ n, want: Math.min(...links.filter((l) => l.to === n.id).map(height)), passing: 0 })),
        ...[...passing.values()].map((shared) => ({ shared, want: Math.min(...shared.map(height)), passing: 1 })),
      ].sort((a, b) => a.want - b.want || a.passing - b.passing);
      let free = top;
      for (const cell of cells) {
        const at = Math.max(cell.want, free);
        free = at + ROW;
        bottom = Math.max(bottom, at);
        if (cell.n) y[cell.n.id] = at; else for (const l of cell.shared) l.rows.push(at);
      }
    }
    nodes.push(...triggers, ...path.nodes.map((n) => ({ id: `${i}:${n.id}`, path: i, step: n.step, repeats: !!n.repeats, x: depth[n.id] * COL, y: y[n.id] })));
    edges.push(...links.map((l) => ({ id: `${l.source}>${i}:${l.to}:${l.label || ''}`, source: l.source, target: `${i}:${l.to}`, label: l.label || '', rows: l.rows })));
    width = Math.max(width, last * COL + CARD);
    top = bottom + ROW + 30;
  });
  return { nodes, edges, width, height: nodes.length ? top - 30 : 0 };
}

const stateWord = (status) => (status === 'cut' ? 'failed' : status);

// What a run did, by the layout's node ids: { state: running|ok|failed|skipped, ms, count, error, at: which of the run's steps }. A node that is not
// in the answer has not run (yet). The record names steps, not nodes, so a step drawn twice is placed by what ran before.
export function runState(graph, run) {
  const i = run ? graph.paths.findIndex((p) => p.name === run.name) : -1;
  if (i < 0) return {};
  const path = graph.paths[i], out = {};
  const reaches = (from, to) => {
    const seen = new Set(), look = [from];
    while (look.length) {
      const at = look.pop();
      for (const e of path.edges) if (e.from === at && !seen.has(e.to)) { seen.add(e.to); look.push(e.to); }
    }
    return seen.has(to);
  };
  let before = { id: 'start' };
  for (const [index, step] of run.steps.entries()) {
    const all = path.nodes.filter((n) => n.step === step.name);
    if (!all.length) continue; // the graph says itself that it may be incomplete
    const fresh = all.filter((n) => !out[`${i}:${n.id}`]);
    const follows = (n) => n.loose || before.loose || n.groups?.some((g) => before.groups?.includes(g)) || reaches(before.id, n.id);
    const node = (before.repeats && before.step === step.name ? before : null) || fresh.find(follows) || all.find(follows) || fresh[0] || all[0];
    const was = out[`${i}:${node.id}`] || { state: 'ok', ms: 0, count: 0, error: '', at: [] };
    const now = stateWord(step.status);
    out[`${i}:${node.id}`] = { state: [was.state, now].includes('failed') ? 'failed' : [was.state, now].includes('running') ? 'running' : 'ok',
      ms: was.ms + (step.ms || 0), count: was.count + 1, error: was.error || step.error || '', at: [...was.at, index] };
    before = node;
  }
  if (run.status !== 'running' && !run.dropped) for (const n of path.nodes) out[`${i}:${n.id}`] ||= { state: 'skipped', ms: 0, count: 0, error: '' };
  // the trigger that started it; a job has no kind of its own in the record, so the first stands for it
  const k = Math.max(0, path.triggers.findIndex((t) => t.type === run.trigger));
  return { [`${i}:t${k}`]: { state: stateWord(run.status), ms: run.ended ? run.ended - run.started : 0, count: 1, error: run.error || '' }, ...out };
}
