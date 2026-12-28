// The live view of a ticket's run: what its nodes and links are, and where they go. Pure, so both have a plain test.

// a node's column is after those of everything it waits for; more than `per` of one rank wrap into further columns
export function place(ids, links, per = Infinity) {
  const before = new Map(ids.map((id) => [id, []]));
  for (const l of links) if (before.has(l.from)) before.get(l.to)?.push(l.from);
  const ranks = new Map();
  const rank = (id) => {
    if (!ranks.has(id)) { ranks.set(id, 0); ranks.set(id, Math.max(0, ...before.get(id).map((b) => rank(b) + 1))); } // set first: a loop ends
    return ranks.get(id);
  };
  const byRank = [];
  for (const id of ids) (byRank[rank(id)] ||= []).push(id);
  const columns = [];
  byRank.filter(Boolean).forEach((list, r) => { for (let i = 0; i < list.length; i += per) columns.push({ rank: r, ids: list.slice(i, i + per) }); });
  return columns;
}

export const READABLE = 0.85; // smaller than this, the 14px titles cannot be read

// Where a graph of cw×ch starts in a box `width` wide. `height` is the box's when something else decides it, else 0: what the
// nodes need, up to `limit`. Too big to read, it starts on `focus` ({ x, y, w, h }), not past its edges; `fit` shows all of it.
export function startView({ width, height = 0, limit, cw, ch, pad, foot, focus = [] }) {
  const across = (width - 2 * pad) / cw, room = (height || limit) - pad - foot;
  const zoom = Math.max(READABLE, Math.min(1, across, room / ch));
  const high = height || Math.min(limit, Math.ceil(ch * zoom) + pad + foot);
  const down = high - pad - foot;
  const middle = (from, size) => (focus.length ? (Math.min(...focus.map((f) => f[from])) + Math.max(...focus.map((f) => f[from] + f[size]))) / 2 : 0);
  const along = (length, space, centre, start) => (length <= space + 1 ? start : Math.min(pad, Math.max(space + pad - length, pad + space / 2 - centre * zoom)));
  const all = Math.min(1, across, down / ch);
  const centred = (z) => (height ? pad + Math.max(0, down - ch * z) / 2 : pad); // in a box taller than the graph
  return {
    zoom, height: high,
    x: along(cw * zoom, width - 2 * pad, middle('x', 'w'), (width - cw * zoom) / 2),
    y: along(ch * zoom, down, middle('y', 'h'), centred(zoom)),
    fit: { zoom: all, x: (width - cw * all) / 2, y: centred(all) },
  };
}

export const MAX_ROUNDS = 3; // of fixes, before a step that sends work back gives up and the ticket needs you
export const roundsNow = (s) => (s.rounds?.length || 0) - (s.since || 0); // since your last Continue

const needs = (r) => r?.state === 'asking' || r?.state === 'gated' || r?.live?.state === 'needs';

// t: a ticket's detail; done: the id of the board's Done column. A node has either `session` (its chat) or `ticket` (to open instead), or neither.
export function ticketGraph(t, done) {
  const wf = t.workflow, step = (id) => wf.nodes.find((n) => n.id === id), of = (id) => t.steps[id] || { state: 'waiting' };
  const by = new Map(t.inside.map((k) => [k.id, k]));
  // the tickets this run builds: the smallest ones inside; one with a run of its own counts as one
  const chain = (k) => (k && k.id !== t.id ? [k, ...chain(by.get(k.parent))] : []);
  const subs = t.inside.filter((k) => !chain(by.get(k.parent)).some((up) => up.steps) && (k.steps || !t.inside.some((x) => x.parent === k.id)));
  const under = (id) => subs.filter((k) => chain(k).some((x) => x.id === id));
  const isDone = (k) => k.column === done;

  // the step whose findings are being fixed by the step it goes back to; the run keeps that on the checking step's record
  const fixFor = (id) => wf.nodes.find((n) => n.back === id && of(n.id).fix && ['waiting', 'running', 'asking'].includes(of(n.id).state));

  const build = wf.nodes.find((n) => n.each);
  const building = build && of(build.id);
  // not opened out while it waits for your OK, or when it failed for a reason no ticket inside shows
  const open = subs.length > 0 && !!build && !fixFor(build.id) && building.state !== 'gated' && !(building.state === 'failed' && !subs.some((k) => ['failed', 'stopped'].includes(k.work?.state)));
  const ids = (stepId) => (open && stepId === build.id ? subs.map((k) => `t:${k.id}`) : [stepId]);

  // one node even for the building step: a fix is one chat for the whole branch
  const fixNode = (n, s) => {
    const at = `round ${roundsNow(s)} of ${MAX_ROUNDS}`, node = { id: n.id, title: n.name, agent: n.provider };
    if (s.state === 'waiting') return { ...node, state: 'waiting', detail: `Waits for its turn to fix, ${at}`, session: '' }; // the step's chat is still the checker's
    const asking = s.state === 'asking';
    return { ...node, state: asking || needs(s) ? 'needs' : 'working', detail: `Fixing, ${at} · ${asking ? 'Waiting for your answers' : s.live?.line || 'At work'}`, session: s.session || '' };
  };

  const stepNode = (n) => {
    const fixed = fixFor(n.id);
    if (fixed) return fixNode(n, of(fixed.id));
    const s = of(n.id), round = roundsNow(s);
    if (n.back && fixFor(n.back) === n) return { id: n.id, title: n.name, detail: `Waits for the fixes, round ${round}`, state: 'waiting', agent: n.provider, session: '' };
    const records = s.open || [s];
    let state = { done: 'done', failed: 'failed', stopped: 'failed', gated: 'needs', asking: 'needs', running: 'working' }[s.state] || 'waiting';
    if (state === 'working' && records.some(needs)) state = 'needs';
    const waits = wf.edges.filter((e) => e.to === n.id && of(e.from).state !== 'done').map((e) => step(e.from).name);
    const detail = s.state === 'gated' ? 'Waiting for your OK to start'
        : s.state === 'asking' ? 'Waiting for your answers'
          : state === 'failed' ? s.line || 'Failed'
            : round > 0 && s.state === 'running' ? `Checking the fixes, round ${round}`
              : state === 'waiting' ? (waits.length ? `Waits for ${waits.join(', ')}` : s.line || 'Waits for its turn')
                : `${s.live?.line || s.line || (state === 'done' ? 'Finished' : 'At work')}${round > 0 ? ` · sent back ${round}×` : ''}`;
    return { id: n.id, title: n.name, detail, state, agent: n.provider, session: s.session || '' };
  };

  const subNode = (k) => {
    const own = k.steps && Object.values(k.steps);
    const r = building.open?.find((x) => x.sub === k.id) || (building.sub === k.id ? building : null);
    // while it is being built its chat is on the step, not yet on the ticket
    const session = r?.session || k.work?.session || own?.findLast((s) => s.session)?.session || '';
    const on = [...new Set(chain(k).flatMap((x) => x.after || []))].flatMap((id) => under(id).length ? under(id) : [by.get(id)].filter(Boolean)).filter((x) => x !== k);
    const blockers = on.filter((x) => !isDone(x)).map((x) => `#${x.n}`);
    let state = 'waiting', detail = '';
    if (isDone(k)) [state, detail] = ['done', 'Built'];
    else if (own) [state, detail] = [k.needs ? 'needs' : { running: 'working', failed: 'failed', stopped: 'failed' }[k.state] || 'waiting', k.line || 'Has its own run'];
    else if (['failed', 'stopped'].includes(k.work?.state)) [state, detail] = ['failed', k.work.state === 'stopped' ? 'Stopped' : 'Could not be built'];
    else if (k.work?.state === 'running') [state, detail] = [needs(r) ? 'needs' : 'working', r?.state === 'joining' ? 'Joining its work' : r?.live?.line || build.name];
    else {
      const first = wf.edges.filter((e) => e.to === build.id && of(e.from).state !== 'done').map((e) => step(e.from).name);
      detail = blockers.length || first.length ? `Waits for ${[...first, ...blockers].join(', ')}` : 'Waits for its turn';
    }
    return { id: `t:${k.id}`, title: `#${k.n} ${k.title}`, detail, state, agent: build.provider, session, ticket: k.id, on };
  };

  const nodes = wf.nodes.flatMap((n) => (open && n === build ? subs.map(subNode) : [stepNode(n)]));
  const links = [];
  const inner = new Set(); // sub-tickets something else inside waits for
  if (open) {
    for (const node of nodes) for (const x of node.on || []) if (subs.includes(x)) { links.push({ from: `t:${x.id}`, to: node.id }); inner.add(`t:${x.id}`); }
  }
  const waiting = new Set(links.map((l) => l.to));
  for (const e of wf.edges) {
    // into the tickets inside: those that wait for none of the others; out of them: those none of the others wait for
    for (const from of ids(e.from)) for (const to of ids(e.to)) if (!inner.has(from) && !waiting.has(to)) links.push({ from, to });
  }
  return { nodes: nodes.map(({ on, ...n }) => n), links };
}
