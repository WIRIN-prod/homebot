'use client';

// The four tab screens side by side, one screen wide each, in a native scroll-snap row: a swipe moves between them.
// Things that scroll sideways themselves keep the swipe (globals.css: the .phone-pager guards).
import { useEffect, useRef } from 'react';

// pages: [{ id, label, node }]
export default function Pager({ pages, active, onSettle, locked }) {
  const el = useRef(null);
  const first = useRef(true);
  const index = Math.max(0, pages.findIndex((p) => p.id === active));
  // follow the tab from a tap, Back or a reload; instantly the first time
  useEffect(() => {
    const box = el.current;
    const left = index * box.clientWidth;
    // no behavior on later moves: the CSS scroll-behavior, smooth unless reduced motion
    if (Math.abs(box.scrollLeft - left) > 1) box.scrollTo(first.current ? { left, behavior: 'instant' } : { left });
    first.current = false;
  }, [index]);
  // where a swipe comes to rest is the tab; scrollend is missing on older WebViews, so a quiet moment counts instead
  const latest = useRef();
  latest.current = { pages, onSettle };
  useEffect(() => {
    const box = el.current;
    let timer;
    const settle = () => { clearTimeout(timer); timer = setTimeout(() => { const { pages: list, onSettle: done } = latest.current; if (box.clientWidth) done(list[Math.round(box.scrollLeft / box.clientWidth)]?.id); }, 120); };
    box.addEventListener('scroll', settle, { passive: true });
    return () => { clearTimeout(timer); box.removeEventListener('scroll', settle); };
  }, []);
  return <div ref={el} className={`phone-pager flex min-h-0 flex-1 snap-x snap-mandatory overflow-y-hidden no-scrollbar ${locked ? 'overflow-x-hidden' : 'overflow-x-auto'}`} inert={locked || undefined}>
    {pages.map((p) => <section key={p.id} aria-label={p.label} className="flex w-full shrink-0 snap-start snap-always flex-col overflow-y-auto">{p.node}</section>)}
  </div>;
}
