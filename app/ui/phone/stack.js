'use client';

// The pushed screen over the tabs. A new screen slides in from the right; Back (`back`: the route came from a popstate) slides the old one out to the right.
// Layers are keyed by screen, so the screen that stays is never remounted, and the one leaving is kept while it slides.
import { useEffect, useRef, useState } from 'react';

const SLIDE = 150; // --motion-exit, how long .pop-out takes

export default function Stack({ screen, screenKey, back }) {
  const last = useRef(screen); // the node of the screen on show at the last commit
  const [shown, setShown] = useState({ key: screenKey, leaving: null, pop: false });
  // decided while rendering, so the screen that stays is not unmounted for a frame
  if (shown.key !== screenKey) {
    setShown({ key: screenKey, leaving: shown.key ? { key: shown.key, node: last.current } : null, pop: !!back, moved: true });
  }
  useEffect(() => { last.current = screen; });
  useEffect(() => {
    if (!shown.leaving) return;
    const timer = setTimeout(() => setShown((s) => ({ ...s, leaving: null })), matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : SLIDE);
    return () => clearTimeout(timer);
  }, [shown.leaving]);

  const layers = [];
  if (screenKey) layers.push({ key: screenKey, node: screen, cls: shown.moved && !shown.pop ? 'push-in' : '', top: !shown.pop });
  if (shown.leaving && shown.leaving.key !== screenKey) layers.push({ ...shown.leaving, cls: shown.pop ? 'pop-out' : '', top: shown.pop });
  if (!layers.length) return null;
  // a stable order: moving a layer in the DOM would reload what is inside it
  layers.sort((a, b) => (a.key < b.key ? -1 : 1));
  return <div role={screenKey ? 'main' : undefined} className="phone-stack pointer-events-none absolute inset-0 z-20 overflow-hidden">
    {layers.map((l) => <div key={l.key} className={`phone-screen absolute inset-0 flex flex-col bg-background pb-[env(safe-area-inset-bottom)] ${l.cls}`}
      style={{ zIndex: l.top ? 2 : 1, pointerEvents: l.key === screenKey ? "auto" : "none" }} inert={l.key !== screenKey || undefined}>{l.node}</div>)}
  </div>;
}
