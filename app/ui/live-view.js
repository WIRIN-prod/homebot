'use client';

// Work as connected nodes: left to right where there is room, top to bottom on a phone. It fits its space; the wheel and a finger
// keep scrolling the page. Zoomed in, dragging moves it. nodes: { id, title, detail, state, agent, onOpen }, links: { from, to }.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ControlButton, Controls, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Check, CircleAlert, Clock, LoaderCircle, Maximize, X } from 'lucide-react';
import { AGENT_ICON } from './projects';
import { useTheme } from './workflow-editor';
import { place } from '../../lib/live';
import { PROVIDERS } from '../../lib/chat';

const STATES = {
  waiting: ['Waiting', Clock, 'text-muted-foreground', ''],
  working: ['Working', LoaderCircle, 'text-primary', 'border-primary'],
  needs: ['Needs you', CircleAlert, 'text-warning', 'border-warning'],
  done: ['Done', Check, 'text-success', ''],
  failed: ['Failed', X, 'text-destructive', 'border-destructive'],
};
const TINT = { claude: 'text-claude', codex: 'text-codex', opencode: 'text-opencode' };
const PAD = 12, FOOT = 44; // room under the nodes for the zoom buttons

function LiveNode({ data: { node, wide, focus } }) {
  const [word, Icon, tone, border] = STATES[node.state];
  const Agent = AGENT_ICON[node.agent];
  return <button type="button" aria-disabled={!node.onOpen} aria-label={`${node.title}, ${word}, ${node.detail}.${node.agent ? ` ${PROVIDERS[node.agent]}` : ''}`} aria-pressed={node.selected} onClick={() => node.onOpen?.()} onFocus={focus} title={`${node.title}\n${node.detail}`}
    className={`live-node ${node.selected ? 'bg-accent! ring-2 ring-ring' : ''} flex size-full flex-col justify-center gap-0.5 rounded-lg border bg-card px-2 text-left text-card-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring ${border} ${node.onOpen ? 'cursor-pointer hover:bg-accent' : 'cursor-default'}`}>
    <Handle type="target" position={wide ? Position.Left : Position.Top} isConnectable={false} className="opacity-0"/>
    <span className="flex w-full items-center gap-1">
      {Agent && <Agent className={`size-3.5 shrink-0 ${TINT[node.agent]}`} aria-hidden="true"/>}
      <span className="truncate text-sm font-medium">{node.title}</span>
    </span>
    <span className={`flex items-center gap-1 text-xs ${tone}`}><Icon className={`size-3 ${node.state === 'working' ? 'animate-spin' : ''}`} aria-hidden="true"/>{word}</span>
    <span className="w-full truncate text-xs text-muted-foreground">{node.detail}</span>
    <Handle type="source" position={wide ? Position.Right : Position.Bottom} isConnectable={false} className="opacity-0"/>
  </button>;
}
const TYPES = { live: LiveNode };

function Flow({ nodes, links, width, label }) {
  const flow = useReactFlow();
  const theme = useTheme();
  const wide = width >= 700;
  const [w, h, gap, between] = wide ? [184, 72, 10, 40] : [Math.min(184, Math.floor((width - 2 * PAD - 10) / 2)), 72, 10, 28];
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
  // on a desktop it also stays short enough to share the first screen with what needs you
  const zoom = Math.min(1, (width - 2 * PAD) / cw, wide ? 300 / ch : 1);
  const x = (width - cw * zoom) / 2, height = Math.ceil(ch * zoom) + PAD + FOOT;

  const [zoomed, setZoomed] = useState(false);
  const moved = useRef(false);
  const fit = useCallback(() => { moved.current = false; setZoomed(false); flow.setViewport({ x, y: PAD, zoom }); }, [flow, x, zoom]);
  // a refresh leaves your view alone; new nodes or a new size fit again
  useEffect(() => { if (!moved.current) fit(); }, [fit, nodes.length]);
  const [fine, setFine] = useState(true);
  useEffect(() => { setFine(matchMedia('(pointer: fine)').matches); }, []);
  const pan = fine || zoomed; // a finger scrolls the page until you zoom in

  // reading order, so Tab goes from node to node the way the work flows
  const drawn = columns.flatMap((c) => c.ids).map((id) => {
    const node = nodes.find((n) => n.id === id), position = at.get(id);
    const focus = (e) => { if (moved.current && e.target.matches(':focus-visible')) flow.setCenter(position.x + w / 2, position.y + h / 2, { zoom: flow.getZoom() }); };
    return { id, type: 'live', position, width: w, height: h, style: { pointerEvents: 'all' }, data: { node, wide, focus } };
  });
  const state = new Map(nodes.map((n) => [n.id, n.state]));
  const edges = links.map((l) => ({ id: `${l.from}>${l.to}`, source: l.from, target: l.to, type: 'smoothstep', animated: state.get(l.to) === 'working' && state.get(l.from) === 'done', domAttributes: { 'aria-hidden': true } }));

  return <div className={`live-view overflow-hidden rounded-xl border ${pan ? '' : 'still'}`} style={{ height }} role="group" aria-label={label}>
    <ReactFlow key={wide ? 'wide' : 'tall'} nodes={drawn} edges={edges} nodeTypes={TYPES} colorMode={theme} defaultViewport={{ x, y: PAD, zoom }} minZoom={Math.min(0.3, zoom)} maxZoom={1.75}
      nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} edgesFocusable={false} elementsSelectable={false}
      preventScrolling={false} zoomOnScroll={false} zoomOnDoubleClick={false} panOnDrag={pan} proOptions={{ hideAttribution: true }}
      onMove={(event, view) => { setZoomed(view.zoom > zoom * 1.01); if (event) moved.current = true; }}>
      <Controls showInteractive={false} showFitView={false} orientation="horizontal" onZoomIn={() => { moved.current = true; }} onZoomOut={() => { moved.current = true; }}>
        <ControlButton onClick={fit} title="Fit" aria-label="Fit"><Maximize/></ControlButton>
      </Controls>
    </ReactFlow>
  </div>;
}

export default function LiveView(props) {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useEffect(() => { const o = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width))); o.observe(ref.current); return () => o.disconnect(); }, []);
  return <div ref={ref} className="min-w-0 shrink-0">{width > 0 && props.nodes.length > 0 && <ReactFlowProvider><Flow {...props} width={width}/></ReactFlowProvider>}</div>;
}
