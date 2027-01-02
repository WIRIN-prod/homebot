'use client';

// The five tab screens side by side, one screen wide each, in a native scroll-snap row: a swipe moves between them.
// Things that scroll sideways themselves, code and tables keep the swipe (guarded below, and the .phone-pager rules in globals.css).
import { useEffect, useLayoutEffect, useRef } from 'react';

const GUARD = 'pre, code, table, .xterm, .term-keys, .graph-pan';
// true when the touch starts in a guarded element, or in one that scrolls sideways itself, inside the pager
export function guarded(el, box) {
  if (el?.closest?.(GUARD)) return true;
  // only sideways scrollers: a vertical scroller reports overflow-x auto too (CSS), and a 1px-wide row would hold the whole tab
  for (; el && el !== box; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth) continue;
    const { overflowX, overflowY } = getComputedStyle(el);
    if (/auto|scroll/.test(overflowX) && !/auto|scroll/.test(overflowY)) return true;
  }
  return false;
}

// pages: [{ id, label, node }]
export default function Pager({ pages, active, onSettle, locked }) {
  const el = useRef(null);
  const first = useRef(true);
  const index = Math.max(0, pages.findIndex((p) => p.id === active));
  // follow the tab from a tap, Back or a reload; instantly the first time, before paint, so the first page does not flash
  useLayoutEffect(() => {
    const box = el.current;
    const left = index * box.clientWidth;
    // no behavior on later moves: the CSS scroll-behavior, smooth unless reduced motion
    if (Math.abs(box.scrollLeft - left) > 1) box.scrollTo(first.current ? { left, behavior: 'instant' } : { left });
    first.current = false;
  }, [index]);
  // where a swipe comes to rest is the tab; scrollend is missing on older WebViews, so a quiet moment counts instead
  const latest = useRef();
  latest.current = { pages, onSettle, locked };
  useEffect(() => {
    const box = el.current;
    let timer;
    const settle = () => { clearTimeout(timer); timer = setTimeout(() => { const { pages: list, onSettle: done } = latest.current; if (!latest.current.locked && box.clientWidth) done(list[Math.round(box.scrollLeft / box.clientWidth)]?.id); }, 120); };
    // a touch that starts in a code block, table, key bar or anything that scrolls sideways keeps its sideways drag:
    // the pager stops scrolling until a touch starts elsewhere (overscroll-behavior alone lets a non-scrolling pre through).
    // Not freed on touchend: the drag's fling comes after it and would still turn the page.
    const hold = (e) => { box.style.overflowX = guarded(e.target, box) ? 'hidden' : ''; };
    box.addEventListener('scroll', settle, { passive: true });
    box.addEventListener('touchstart', hold, { passive: true, capture: true });
    return () => { clearTimeout(timer); box.removeEventListener('scroll', settle); box.removeEventListener('touchstart', hold, { capture: true }); };
  }, []);
  return <div ref={el} className={`phone-pager flex min-h-0 flex-1 snap-x snap-mandatory overflow-y-hidden no-scrollbar ${locked ? 'overflow-x-hidden' : 'overflow-x-auto'}`} inert={locked || undefined}>
    {pages.map((p) => <section key={p.id} inert={p.id !== active || undefined} aria-label={p.label} className="flex w-full shrink-0 snap-start snap-always flex-col overflow-x-hidden overflow-y-auto">{p.node}</section>)}
  </div>;
}
