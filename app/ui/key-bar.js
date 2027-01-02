'use client';

import { useEffect, useRef, useState } from 'react';
import { Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { KEYS } from '../../lib/terminal/keys';

// Keys act on click, so swiping the bar sideways presses nothing. Held arrows repeat.
export default function KeyBar({ engine, mods, onCommands }) {
  const timer = useRef(null);
  const repeated = useRef(false);
  const stop = () => { clearTimeout(timer.current); clearInterval(timer.current); };
  useEffect(() => stop, []);
  // fades at the edge while there are more keys that way
  const bar = useRef(null);
  const [more, setMore] = useState(false);
  const look = () => { const el = bar.current; if (el) setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 8); };
  useEffect(() => { const o = new ResizeObserver(look); o.observe(bar.current); return () => o.disconnect(); }, []);

  const act = (what) => {
    navigator.vibrate?.(6);
    if (what === 'ctrl' || what === 'alt') engine.current?.toggleMod(what);
    else if (what === 'paste') engine.current?.pasteClipboard();
    else engine.current?.key(what);
  };
  const down = (e, what, repeats) => {
    e.preventDefault(); // keep the phone keyboard and terminal focus
    stop(); repeated.current = false;
    if (repeats) timer.current = setTimeout(() => { repeated.current = true; act(what); timer.current = setInterval(() => engine.current?.key(what), 60); }, 380);
  };

  return <div className="shrink-0 bg-background"><div ref={bar} onScroll={look} className={`term-keys flex gap-2 overflow-x-auto border-t px-2 py-2 no-scrollbar select-none ${more ? 'mask-r-from-[calc(100%-3rem)]' : ''}`} role="toolbar" aria-label="Terminal keys" onContextMenu={(e) => e.preventDefault()}>
    <Button type="button" variant="outline" className="h-11 min-w-11 touch-pan-x rounded-full" aria-label="Quick commands" onPointerDown={(e) => e.preventDefault()} onClick={onCommands}><Zap/></Button>
    {KEYS.map((key, i) => {
      if (!key) return <Separator key={i} orientation="vertical" className="mx-0.5 my-2"/>;
      const [label, what, name, repeats] = key;
      const sticky = what === 'ctrl' || what === 'alt';
      return <Button key={label} type="button" variant={sticky && mods[what] ? 'default' : 'outline'} className="h-11 min-w-11 touch-pan-x rounded-full font-mono" aria-label={name} aria-pressed={sticky ? mods[what] : undefined}
        onPointerDown={(e) => down(e, what, repeats)} onPointerUp={stop} onPointerCancel={stop} onPointerLeave={stop}
        onClick={() => { if (repeated.current) repeated.current = false; else act(what); }}>{label}</Button>;
    })}
  </div></div>;
}
