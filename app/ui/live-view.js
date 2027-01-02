'use client';

// Work as connected nodes: left to right where there is room, top to bottom on a phone. It fits its space while the text stays
// readable; too big for that, it starts at the nodes at work. Wheel, touch, full view and height: ./graph.js.
// nodes: { id, title, detail, state, agent, onOpen }, links: { from, to }.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Check, CircleAlert, Clock, LoaderCircle, X } from 'lucide-react';
import { AGENT_ICON } from './projects';
import { useTheme } from './workflow-editor';
import { BAR, FullView, graphClass, graphRules, GraphButtons, HeightHandle, useGraphHeight, usePan, usePhone } from './graph';
import { place, startView } from '../../lib/live';
import { PROVIDERS } from '../../lib/chat';

const STATES = {
  waiting: ['Waiting', Clock, 'text-muted-foreground', ''],
  working: ['Working', LoaderCircle, 'text-primary', 'border-primary'],
  needs: ['Needs you', CircleAlert, 'text-warning', 'border-warning'],
  done: ['Done', Check, 'text-success', ''],
  failed: ['Failed', X, 'text-destructive', 'border-destructive'],
};
const TINT = { claude: 'text-claude', codex: 'text-codex', opencode: 'text-opencode' };
const PAD = 12, FOOT = BAR + PAD; // under the nodes: their margin and the strip of zoom buttons
const AUTO = 276; // the most the nodes take on a desktop before you give it a height

function LiveNode({ data: { node, wide, focus } }) {
  const [word, Icon, tone, border] = STATES[node.state];
  const Agent = AGENT_ICON[node.agent];
  return <button type="button" aria-disabled={!node.onOpen} aria-label={`${node.title}, ${word}, ${node.detail}.${node.agent ? ` ${PROVIDERS[node.agent]}` : ''}`} aria-pressed={node.selected} onClick={() => node.onOpen?.()} onFocus={focus} title={`${node.title}\n${node.detail}`}
    className={`live-node ${node.selected ? 'bg-accent! ring-2 ring-ring' : ''} flex size-full flex-col justify-center gap-0.5 rounded-lg border bg-card px-2 text-left text-card-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring ${border} ${node.onOpen ? 'cursor-pointer hover:bg-accent' : 'cursor-default'}`}>
    <Handle type="target" position={wide ? Position.Left : Position.Top} isConnectable={false} className="opacity-0"/>
    <span className="flex w-full items-start gap-1">
      {Agent && <Agent className={`mt-0.5 size-3.5 shrink-0 ${TINT[node.agent]}`} aria-hidden="true"/>}
      <span className="line-clamp-2 text-sm leading-tight font-medium wrap-anywhere">{node.title}</span>
    </span>
    <span className={`flex items-center gap-1 text-xs ${tone}`}><Icon className={`size-3 ${node.state === 'working' ? 'animate-spin' : ''}`} aria-hidden="true"/>{word}</span>
    <span className="w-full truncate text-xs text-muted-foreground">{node.detail}</span>
    <Handle type="source" position={wide ? Position.Right : Position.Bottom} isConnectable={false} className="opacity-0"/>
  </button>;
}
const TYPES = { live: LiveNode };

// height: the box's own, when something else decides it (a height you gave, the full view); 0 takes what the nodes need, up to `limit`
function Flow({ nodes, links, width, height: given, limit, full, label, onFull }) {
  const flow = useReactFlow();
  const theme = useTheme();
  const wide = width >= 700;
  const [w, h, gap, between] = wide ? [184, 88, 10, 40] : [Math.min(184, Math.floor((width - 2 * PAD - 10) / 2)), 88, 10, 28];
  // where each goes: `along` the way the work flows, `across` it
  const columns = place(nodes.map((n) => n.id), links, wide ? 5 : 2);
  const at = new Map();
  const most = Math.max(...columns.map((c) => c.ids.length));
  const size = wide ? h : w, step = wide ? w : h;
  let along = 0;
  columns.forEach((c, i) => {
    if (i) along += step + (c.rank === columns[i - 1].rank ? gap : between);
    c.ids.forEach((id, j) => { const across = (j + (most - c.ids.length) / 2) * (size + gap); at.set(id, wide ? { x: along, y: across } : { x: across, y: along }); });
  });
  const total = along + step, breadth = most * (size + gap) - gap;
  const [cw, ch] = wide ? [total, breadth] : [breadth, total];
  const boxes = (state) => nodes.filter((n) => state.includes(n.state)).map((n) => ({ ...at.get(n.id), w, h }));
  const busy = boxes(['working', 'needs']);
  const { x, y, zoom, height, fit: whole } = startView({ width, height: given, limit, cw, ch, pad: PAD, foot: FOOT, focus: busy.length ? busy : boxes(['waiting']) });

  const [zoomed, setZoomed] = useState(false);
  const mode = useRef('start'); // 'fit' once you press Fit, 'moved' once the view is yours
  const show = useCallback((view) => { setZoomed(false); flow.setViewport(view); }, [flow]);
  const fit = () => { mode.current = 'fit'; show(whole); };
  const mine = () => { mode.current = 'moved'; };
  // a refresh leaves your view alone; new nodes or a new size place it again
  useEffect(() => { if (mode.current !== 'moved') show(mode.current === 'fit' ? whole : { x, y, zoom }); }, [show, x, y, zoom, whole.x, whole.y, whole.zoom, nodes.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const pan = usePan(zoomed, full);

  // reading order, so Tab goes from node to node the way the work flows
  const drawn = columns.flatMap((c) => c.ids).map((id) => {
    const node = nodes.find((n) => n.id === id), position = at.get(id);
    const focus = (e) => {
      if (!e.target.matches(':focus-visible')) return;
      const v = flow.getViewport(), left = position.x * v.zoom + v.x, top = position.y * v.zoom + v.y;
      if (left < 0 || top < 0 || left + w * v.zoom > width || top + h * v.zoom > height - BAR) { mine(); flow.setCenter(position.x + w / 2, position.y + h / 2, { zoom: v.zoom }); }
    };
    return { id, type: 'live', position, width: w, height: h, style: { pointerEvents: 'all' }, data: { node, wide, focus } };
  });
  const state = new Map(nodes.map((n) => [n.id, n.state]));
  const edges = links.map((l) => ({ id: `${l.from}>${l.to}`, source: l.from, target: l.to, type: 'smoothstep', animated: state.get(l.to) === 'working' && state.get(l.from) === 'done', domAttributes: { 'aria-hidden': true } }));

  return <div className={`live-view overflow-hidden rounded-xl border ${graphClass(pan)}`} style={{ height }} role="group" aria-label={label}>
    <ReactFlow key={wide ? 'wide' : 'tall'} nodes={drawn} edges={edges} nodeTypes={TYPES} colorMode={theme} defaultViewport={{ x, y, zoom }} minZoom={Math.min(0.3, whole.zoom)} maxZoom={1.75}
      nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} edgesFocusable={false} elementsSelectable={false}
      {...graphRules(pan)} proOptions={{ hideAttribution: true }}
      onMove={(event, view) => { setZoomed(view.zoom > zoom * 1.01); if (event) mine(); }}>
      <GraphButtons onZoom={mine} onFit={fit} onFull={onFull}/>
    </ReactFlow>
  </div>;
}

function useSize() {
  const [el, ref] = useState(null); // a callback ref: the full view's box arrives after this renders
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!el) return undefined;
    const o = new ResizeObserver(([e]) => setSize({ width: Math.floor(e.contentRect.width), height: Math.floor(e.contentRect.height) }));
    o.observe(el);
    return () => o.disconnect();
  }, [el]);
  return [ref, el ? size : { width: 0, height: 0 }];
}

export default function LiveView(props) {
  const [ref, { width }] = useSize();
  const [fullRef, box] = useSize();
  const [full, setFull] = useState(false);
  const phone = usePhone();
  const [own, setOwn] = useGraphHeight();
  const set = phone ? 0 : own;
  const some = props.nodes.length > 0;
  // opening a node from the full view leaves it first
  const nodes = full ? props.nodes.map((n) => (n.onOpen ? { ...n, onOpen: () => { setFull(false); n.onOpen(); } } : n)) : props.nodes;
  const limit = phone && typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.6) : AUTO + PAD + FOOT;
  const [inner, drawn] = useSize();
  return <div ref={ref} className="min-w-0 shrink-0">{width > 0 && some && <>
    <div ref={inner}><ReactFlowProvider><Flow {...props} width={width} height={set} limit={limit} onFull={() => setFull(true)}/></ReactFlowProvider></div>
    {!phone && <HeightHandle height={set || drawn.height} onChange={setOwn}/>}
    <FullView open={full} onClose={() => setFull(false)} label={props.label}>
      <div ref={fullRef} className="min-h-0 flex-1">{box.width > 0 && <ReactFlowProvider><Flow {...props} nodes={nodes} width={box.width} height={box.height} full/></ReactFlowProvider>}</div>
    </FullView>
  </>}</div>;
}
