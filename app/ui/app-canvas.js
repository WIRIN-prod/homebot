'use client';

// An app's flow as n8n shows one: triggers and steps, left to right, with what one run did to each. A view of the code
// (lib/canvas.js places it): nothing is dragged, added or connected here.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Background, BackgroundVariant, BaseEdge, EdgeLabelRenderer, Handle, Position, ReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Bell, Braces, Check, Clock, Cog, Database, Globe, Loader, MousePointerClick, Play, Sparkles, Webhook, X } from 'lucide-react';
import { cn } from 'cn';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { Problem } from './forms';
import AppPanel from './app-panel';
import { Pick, useTheme } from './workflow-editor';
import { FullView, graphClass, graphRules, GraphButtons, usePan, useStartView } from './graph';
import { agentApi } from '../../lib/chat';
import { CARD, COL, layout, runState, took } from '../../lib/canvas';
import { when } from './apps';

const ICON = { web: Globe, data: Database, claude: Sparkles, notification: Bell, code: Braces, page: MousePointerClick, schedule: Clock, webhook: Webhook, job: Cog, hand: Play };
const KIND = { web: 'web request', data: 'saved data', claude: 'asks Claude', notification: 'notification', code: 'code' };
const WORD = { running: 'running', ok: 'done', failed: 'failed', skipped: 'skipped' };
const RUN_WORD = { running: 'running', ok: 'succeeded', failed: 'failed', cut: 'cut off' };
const BORDER = { running: 'border-sidebar-primary', ok: 'border-success', failed: 'border-destructive', skipped: 'border-dashed opacity-50' };
const MARK = { running: [Loader, 'bg-sidebar-primary animate-spin'], ok: [Check, 'bg-success'], failed: [X, 'bg-destructive'] };
const HANDLE = '!size-2.5 !border-2 !border-background !bg-muted-foreground';
const plain = (name) => name.replace(/_/g, ' ');

function Card({ data }) {
  const { trigger, kind, name, note, state, ms, count, error, picked } = data;
  const Icon = ICON[kind] || Braces, [Mark, tone] = MARK[state] || [];
  return <div className={cn('canvas-node relative flex size-24 cursor-pointer items-center justify-center', picked && 'canvas-picked', trigger ? 'canvas-trigger' : 'canvas-step')} data-state={state || 'idle'} title={error || undefined}>
    <div className={cn('flex size-full items-center justify-center border-2 bg-card text-card-foreground shadow-sm', trigger ? 'rounded-l-[3rem] rounded-r-xl' : 'rounded-xl', BORDER[state], picked && 'ring-3 ring-ring')}><Icon aria-hidden="true" className="size-8 text-muted-foreground"/></div>
    {Mark && <span className={cn('absolute -top-2 -right-2 flex size-5 items-center justify-center rounded-full text-background', tone)}><Mark aria-hidden="true" className="size-3"/></span>}
    {!trigger && <Handle type="target" position={Position.Left} className={HANDLE} isConnectable={false}/>}
    <Handle type="source" position={Position.Right} className={HANDLE} isConnectable={false}/>
    <div className="absolute top-full left-1/2 mt-1.5 flex w-40 -translate-x-1/2 flex-col items-center text-center leading-4">
      <span className={cn('canvas-name line-clamp-2 text-xs font-medium break-words', state === 'skipped' && 'text-muted-foreground')}>{name}</span>
      {(note || state) && <span className="canvas-note line-clamp-1 text-[11px] break-all text-muted-foreground">{[note, ms ? took(ms) : '', count > 1 ? `×${count}` : '', state === 'failed' || state === 'skipped' ? WORD[state] : ''].filter(Boolean).join(' · ')}</span>}
    </div>
  </div>;
}

// along the rows kept free for it, turning only in the gaps between columns, so it never runs behind a card
function path(sx, sy, tx, ty, rows) {
  const ys = [sy, ...rows.map((y) => y + CARD / 2), ty];
  let d = `M${sx},${sy}`;
  for (let i = 0; i <= rows.length; i++) {
    const x = sx + (COL - CARD) / 2 + i * COL, dy = ys[i + 1] - ys[i];
    if (!dy) continue;
    const r = Math.min(10, Math.abs(dy) / 2), s = Math.sign(dy);
    d += `H${x - r}Q${x},${ys[i]} ${x},${ys[i] + r * s}V${ys[i + 1] - r * s}Q${x},${ys[i + 1]} ${x + r},${ys[i + 1]}`;
  }
  return `${d}H${tx}`;
}

function Wire({ sourceX: sx, sourceY: sy, targetX: tx, targetY: ty, data }) {
  const { rows, label, on } = data;
  // on the row it passes by, where it has one (shared ones say it once); else beside the end that is on its own row
  const straight = !rows.length && Math.abs(ty - sy) < 1, down = ty >= sy;
  const x = rows.length ? tx - (COL - CARD / 2) : straight ? (sx + tx) / 2 : down ? tx - 42 : sx + 42;
  const y = rows.length ? rows.at(-1) + CARD / 2 : straight || down ? ty : sy;
  return <>
    <BaseEdge path={path(sx, sy, tx, ty, rows)} style={{ strokeWidth: 2, ...(on ? { stroke: 'var(--sidebar-primary)' } : {}) }}/>
    {label && <EdgeLabelRenderer><div className={cn('canvas-branch nodrag nopan pointer-events-auto absolute truncate rounded border bg-background px-1 text-[11px] text-muted-foreground', straight || rows.length ? 'max-w-36' : 'max-w-20')}
      title={label} style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}>{label}</div></EdgeLabelRenderer>}
  </>;
}
const NODES = { card: Card }, EDGES = { wire: Wire };

const THEME = {
  '--xy-background-color': 'var(--background)', '--xy-background-pattern-color': 'color-mix(in oklab, var(--muted-foreground) 45%, transparent)',
  '--xy-edge-stroke': 'var(--muted-foreground)', '--xy-controls-button-background-color': 'var(--card)', '--xy-controls-button-background-color-hover': 'var(--accent)',
  '--xy-controls-button-color': 'var(--foreground)', '--xy-controls-button-border-color': 'var(--border)',
};
const HINT = 'Tab goes from one trigger or step to the next. Enter opens it.';
const ARIA = { 'node.a11yDescription.default': HINT, 'node.a11yDescription.keyboardDisabled': HINT };
const FIT = { padding: 0.12, maxZoom: 1 };

// a picked trigger or step is kept by name, since the layout's ids move when the code changes
const picks = (graph, n) => ({ path: graph.paths[n.path].name, ...(n.trigger ? { trigger: n.trigger } : { node: n.id.slice(n.id.indexOf(':') + 1), step: n.step }) });
// the layout's id of what is picked, or null when the graph no longer has it
function pickedId(graph, sel) {
  const i = sel ? graph.paths.findIndex((p) => p.name === sel.path) : -1;
  if (i < 0) return null;
  const path = graph.paths[i];
  if (sel.trigger) return `${i}:t${path.triggers.findIndex((t) => t.type === sel.trigger)}`;
  const node = path.nodes.find((n) => n.id === sel.node && n.step === sel.step) || path.nodes.find((n) => n.step === sel.step);
  return node ? `${i}:${node.id}` : null;
}

function Flow({ graph, run, picked, onPick, full = false, onFull }) {
  const theme = useTheme();
  const box = useRef(null);
  const placed = useMemo(() => layout(graph), [graph]);
  const states = runState(graph, run);
  const nodes = placed.nodes.map((n) => {
    const step = n.step && graph.steps[n.step], s = states[n.id] || {};
    const data = { picked: n.id === picked, trigger: !!n.trigger, kind: n.trigger || step?.kind || 'code', name: n.step ? plain(n.step) : n.name, note: n.note || (n.repeats ? 'repeats' : ''), ...s };
    const then = placed.edges.filter((e) => e.source === n.id).map((e) => placed.nodes.find((x) => x.id === e.target)).map((x) => plain(x.step));
    const ariaLabel = [n.trigger ? `Trigger ${n.name}` : `Step ${data.name}`, n.trigger ? n.note : KIND[data.kind], step?.description,
      s.state && `${WORD[s.state]}${s.ms ? ` in ${took(s.ms)}` : ''}`, s.error, then.length && `Then ${then.join(', ')}`].filter(Boolean).join('. ');
    return { id: n.id, type: 'card', position: { x: n.x, y: n.y }, width: CARD, height: CARD, data, ariaLabel };
  });
  const edges = placed.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, type: 'wire', focusable: false, animated: states[e.target]?.state === 'running',
    data: { rows: e.rows, label: e.label, on: states[e.target]?.state === 'running' } }));
  // the whole flow when it stays readable, else its start at a readable size
  const { flow, zoomed, onInit, onMove } = useStartView((f) => {
    const { clientWidth: w, clientHeight: h } = box.current;
    if (Math.min(w / (placed.width + 140), h / (placed.height + 40)) >= 0.6) return f.fitView(FIT);
    return f.setViewport({ x: 48, y: 32, zoom: 0.7 });
  });
  const pan = usePan(zoomed, full);
  const open = (id) => { const n = placed.nodes.find((x) => x.id === id); if (n) onPick(picks(graph, n)); };
  return <div ref={box} className={`min-h-0 min-w-0 flex-1 ${graphClass(pan)}`} onKeyDown={(e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('react-flow__node')) { e.preventDefault(); open(e.target.dataset.id); }
  }}>
    <ReactFlow id={full ? 'canvas-full' : 'canvas'} nodes={nodes} edges={edges} nodeTypes={NODES} edgeTypes={EDGES} colorMode={theme} style={THEME} onInit={onInit} onMove={onMove} onNodeClick={(e, node) => open(node.id)} minZoom={0.15} maxZoom={1.5} proOptions={{ hideAttribution: true }}
      {...graphRules(pan)} nodesDraggable={false} nodesConnectable={false} edgesFocusable={false} deleteKeyCode={null} ariaLabelConfig={ARIA}>
      <Background variant={BackgroundVariant.Dots} gap={16} size={1.5}/><GraphButtons onFit={() => flow.current.fitView(FIT)} onFull={onFull}/>
    </ReactFlow>
  </div>;
}

// chosen: a run picked from the history, or '' to follow the newest; nudge: changes when something was just started;
// onNews: a run started or ended, or the app got a new version, so the rest of the app's screen is out of date
export default function AppCanvas({ app, chosen, onChoose, nudge, onNews, onSaved, onAsk }) {
  const id = app.id;
  const [sel, setSel] = useState(null); // the trigger or step whose panel is open
  const [full, setFull] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const newest = useRef(null);
  useEffect(() => {
    let stale = false, timer;
    const look = async () => {
      let next = 2000;
      try {
        const got = await agentApi(`apps/${id}/canvas${chosen ? `?run=${chosen}` : ''}`);
        if (stale) return;
        setText(JSON.stringify(got)); setError(''); // as text, so an unchanged answer redraws nothing
        const news = `${got.version} ${got.runs[0]?.id} ${got.runs[0]?.state}`;
        if (newest.current !== null && newest.current !== news) onNews();
        newest.current = news;
        if (got.run?.status === 'running') next = 700;
      } catch (e) {
        if (stale) return;
        if (chosen && e.status === 404) return onChoose(''); // pruned from the record
        setError(e.message);
      }
      timer = setTimeout(look, document.hidden ? 5000 : next);
    };
    look();
    return () => { stale = true; clearTimeout(timer); };
  }, [id, chosen, nudge]); // eslint-disable-line react-hooks/exhaustive-deps
  const data = useMemo(() => (text ? JSON.parse(text) : null), [text]);
  if (!data) return <div className="p-3.5"><Problem>{error}</Problem>{!error && <Skeleton className="h-64"/>}</div>;
  const { graph, run, runs, version } = data;
  const runsOf = [['latest', 'Latest run'], ...runs.map((r) => [r.id, `${r.name} · ${when(r.at)} · ${RUN_WORD[r.state === 'COMPLETED' ? 'ok' : r.state === 'RUNNING' ? 'running' : 'failed']}`])];
  if (chosen && run && !runs.some((r) => r.id === chosen)) runsOf.push([chosen, `${run.name} · ${when(run.started)}`]);
  const picked = graph ? pickedId(graph, sel) : null;
  const path = picked && graph.paths.find((p) => p.name === sel.path);
  const at = (picked && runState(graph, run)[picked]?.at) || [];
  const shape = graph && JSON.stringify([graph.version, graph.paths.map((p) => [p.name, p.triggers.length, p.nodes.length])]); // a new one is placed afresh
  return <div className="app-canvas flex min-h-0 flex-1 flex-col">
    <div className="flex flex-wrap items-center gap-2 border-b px-3.5 py-1.5">
      <div className="w-full max-w-72"><Pick id="canvas-run" label="Run shown on the canvas" value={chosen || 'latest'} items={runsOf} onChange={(v) => onChoose(v === 'latest' || v === '-' ? '' : v)}/></div>
      <p className="canvas-run min-w-0 flex-1 text-xs text-muted-foreground" role="status">
        {run ? `${run.name}: ${RUN_WORD[run.status]}${run.ended ? ` in ${took(run.ended - run.started)}` : ''}${run.version && run.version !== version ? `. Version ${run.version}, as it was then` : ''}` : 'No run shown yet.'}
      </p>
    </div>
    <Problem>{error}</Problem>
    {graph?.incomplete && <p className="canvas-incomplete border-b px-3.5 py-1 text-xs text-warning">The canvas may be incomplete: {graph.incomplete}</p>}
    {run?.error && <p className="canvas-error line-clamp-2 border-b px-3.5 py-1 text-xs break-words text-destructive">{run.error}</p>}
    {!graph ? <Empty className="canvas-empty"><EmptyHeader><EmptyTitle>No canvas for this version</EmptyTitle><EmptyDescription>It was made before the canvas, or is no longer kept.</EmptyDescription></EmptyHeader></Empty>
      : !graph.paths.length ? <Empty className="canvas-empty"><EmptyHeader><EmptyTitle>No steps to show</EmptyTitle><EmptyDescription>This app is only a page: it has no backend routes and no flows.</EmptyDescription></EmptyHeader></Empty>
      : <div className="flex min-h-0 flex-1">
        <Flow key={shape} graph={graph} run={run} picked={picked} onPick={setSel} onFull={() => setFull(true)}/>
        <FullView open={full} onClose={() => setFull(false)} label={`Canvas of ${app.name}`}>
          <div className="flex min-h-0 flex-1 rounded-xl border"><Flow key={shape} graph={graph} run={run} picked={picked} onPick={(s) => { setFull(false); setSel(s); }} full/></div>
        </FullView>
        {picked && <AppPanel key={`${picked} ${graph.version}`} app={app} graph={graph} run={run} sel={sel} path={path} at={at} onClose={() => setSel(null)} onSaved={onSaved} onAsk={onAsk}/>}
      </div>}
  </div>;
}
