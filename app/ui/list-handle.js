'use client';

// Drag bars that set a size in pixels, by pointer or arrow keys.
import { useEffect, useState } from 'react';

// the props of such a bar; across: it sets a width
export function dragging({ size, least, most, across, onChange }) {
  const set = (to) => onChange(Math.round(Math.min(most, Math.max(least, to))));
  const at = (e) => (across ? e.clientX : e.clientY);
  return {
    role: 'separator', tabIndex: 0, 'aria-orientation': across ? 'vertical' : 'horizontal', 'aria-valuenow': Math.round(size), 'aria-valuemin': least, 'aria-valuemax': most,
    onPointerDown: (e) => {
      const bar = e.currentTarget, from = at(e);
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      bar.onpointermove = (m) => set(size + at(m) - from);
      bar.onlostpointercapture = () => { bar.onpointermove = null; };
    },
    onKeyDown: (e) => {
      const to = { [across ? 'ArrowLeft' : 'ArrowUp']: size - 40, [across ? 'ArrowRight' : 'ArrowDown']: size + 40, Home: least, End: most }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      set(to);
    },
  };
}

// the right edge of the list beside the rail; width: 0 while it is the stylesheet's own
export default function ListHandle({ width, onChange }) {
  const [own, setOwn] = useState(244);
  useEffect(() => { const list = document.querySelector('.context-list'); if (!width && list?.offsetWidth) setOwn(list.offsetWidth); }, [width]);
  return <div {...dragging({ size: width || own, least: 180, most: 520, across: true, onChange })} aria-label="Width of the list" title="Drag to resize"
    className="list-handle absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize touch-none outline-none hover:bg-ring/40 focus-visible:bg-ring"/>;
}
