'use client';

// The one transition between pages: what changed gets `pane-in` (app/globals.css) once more. The class is restarted on
// the element rather than the element keyed again, so a chat or terminal that stays is not mounted again.
import { useLayoutEffect, useRef } from 'react';

// parts: [ref, key], outermost first. A key's first value never fades, nor does an undefined one or the one after it.
export default function useFade(parts) {
  const last = useRef([]);
  useLayoutEffect(() => {
    const faded = [];
    parts.forEach(([ref, key], i) => {
      const was = last.current[i], el = ref.current;
      last.current[i] = key;
      if (was === undefined || key === undefined || was === key || !el || faded.some((outer) => outer.contains(el))) return;
      el.classList.remove('pane-in');
      void el.offsetWidth; // or the browser never sees the class gone, and nothing restarts
      el.classList.add('pane-in');
      faded.push(el);
    });
  });
}

// for a parent that returns early: put it after what it fades, so their refs are set when it looks
export function Fade({ parts }) { useFade(parts); return null; }
