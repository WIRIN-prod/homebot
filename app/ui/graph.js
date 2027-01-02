'use client';

// What the graphs share: the wheel and touch rules, the zoom buttons with Fit and Full view, the full view and the height handle.
// With the rules on a ReactFlow, the box around it needs `graphClass(pan)`.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ControlButton, Controls } from '@xyflow/react';
import { Expand, Maximize } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

function useMedia(query) {
  return useSyncExternalStore((changed) => { const m = matchMedia(query); m.addEventListener('change', changed); return () => m.removeEventListener('change', changed); },
    () => matchMedia(query).matches, () => false);
}
export const usePhone = () => useMedia('(max-width: 999px)'); // as the shell has it (./shell.js)

// a mouse always drags the graph; a finger scrolls the page until you zoom in, unless there is no page behind it (full view)
export const usePan = (zoomed, full = false) => useMedia('(pointer: fine)') || zoomed || full; // a boolean: React Flow takes undefined as yes
export const graphRules = (pan) => ({ zoomOnScroll: true, preventScrolling: true, zoomOnDoubleClick: false, panOnDrag: pan });
// .still: the finger is the page's (globals.css); .graph-pan: it is the graph's, so the phone's pager holds (./phone/pager.js)
export const graphClass = (pan) => (pan ? 'graph-pan' : 'still');

// For a graph React Flow places itself: `place` shows it the first way, and zoomed in is measured from there
export function useStartView(place) {
  const flow = useRef(null), from = useRef(Infinity);
  const [zoomed, setZoomed] = useState(false);
  const onInit = async (instance) => { flow.current = instance; from.current = Infinity; setZoomed(false); await place(instance); from.current = instance.getZoom(); };
  return { flow, zoomed, onInit, onMove: (event, view) => setZoomed(view.zoom > from.current * 1.01) };
}

export const BAR = 52; // the strip under every graph that holds its buttons (.react-flow in globals.css), so they never cover a node
export function GraphButtons({ onZoom, onFit, onFull }) {
  return <Controls showInteractive={false} showFitView={false} orientation="horizontal" onZoomIn={onZoom} onZoomOut={onZoom}>
    <ControlButton onClick={onFit} title="Fit" aria-label="Fit"><Maximize/></ControlButton>
    {onFull && <ControlButton onClick={onFull} title="Full view" aria-label="Full view"><Expand/></ControlButton>}
  </Controls>;
}

export function FullView({ open, onClose, label, children }) {
  return <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
    <DialogContent aria-describedby={undefined} className="top-0 left-0 flex h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-2 rounded-none p-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:max-w-none">
      <DialogTitle className="flex h-8 items-center pr-10 pl-1">{label}</DialogTitle>
      {children}
    </DialogContent>
  </Dialog>;
}

export const LEAST = 120, MOST = 900; // a graph of one row is about 130
const KEY = 'homebot-graph-height';
const within = (h) => Math.round(Math.min(MOST, Math.max(LEAST, h)));

// the height you gave the graphs on this device; 0 until you do
export function useGraphHeight() {
  const [height, setHeight] = useState(0);
  useEffect(() => { try { const h = Number(localStorage.getItem(KEY)); if (h) setHeight(within(h)); } catch {} }, []);
  return [height, (h) => { setHeight(within(h)); try { localStorage.setItem(KEY, within(h)); } catch {} }];
}

export function HeightHandle({ height, onChange }) {
  const drag = (e) => {
    const bar = e.currentTarget, from = e.clientY;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    bar.onpointermove = (m) => onChange(height + m.clientY - from);
    bar.onlostpointercapture = () => { bar.onpointermove = null; };
  };
  const key = (e) => {
    const to = { ArrowUp: height - 40, ArrowDown: height + 40, Home: LEAST, End: MOST }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    onChange(to);
  };
  return <div role="separator" tabIndex={0} aria-orientation="horizontal" aria-label="Graph height" aria-valuenow={Math.round(height)} aria-valuemin={LEAST} aria-valuemax={MOST} onPointerDown={drag} onKeyDown={key}
    className="group flex h-3 cursor-row-resize touch-none items-center justify-center rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring">
    <span className="h-1 w-10 rounded-full bg-border group-hover:bg-muted-foreground"/>
  </div>;
}
