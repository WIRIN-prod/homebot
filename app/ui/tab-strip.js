'use client';

// The open tabs of one group, VS Code style. Closing a tab never ends what it shows.
import { useId } from 'react';
import { X } from 'lucide-react';
import { cn } from 'cn';
import StatusDot from './status-dot';

const same = (a, b) => !!a && a.kind === b.kind && a.id === b.id;

// title, icon, attention: (tab) => what to show for it
export default function TabStrip({ label, tabs, active, title, icon, attention, onOpen, onClose }) {
  const ids = useId();
  // the close buttons are beside the tabs, not in the tab list, which may hold only tabs: so it owns them by name
  return <div data-tabs={label} className="tab-strip flex h-(--tabs) shrink-0 items-end gap-0.5 px-1 pt-1 overflow-x-auto overflow-y-hidden border-b bg-muted/40 no-scrollbar"
    onKeyDown={(event) => {
      if (event.target.getAttribute('role') !== 'tab' || event.altKey || event.ctrlKey || event.metaKey) return;
      const items = Array.from(event.currentTarget.querySelectorAll('[role="tab"]'));
      const index = items.indexOf(event.target);
      const next = { ArrowLeft: (index + items.length - 1) % items.length, ArrowRight: (index + 1) % items.length, Home: 0, End: items.length - 1 }[event.key];
      if (event.key === "Delete") {
        event.preventDefault();
        (items[index + 1] || items[index - 1])?.focus();
        onClose(tabs[index]);
        return;
      }
      if (typeof next === "number") { event.preventDefault(); items[next]?.focus(); }
    }}
    onWheel={(e) => { if (e.deltaY) e.currentTarget.scrollLeft += e.deltaY; }}>
    <div role="tablist" aria-label={`${label} tabs`} aria-owns={tabs.map((_, i) => `${ids}-${i}`).join(' ')}/>
    {tabs.map((tab, i) => {
      const on = same(active, tab), name = title(tab), Icon = icon(tab), asks = attention(tab);
      return <div key={`${tab.kind}:${tab.id}`} title={name} ref={on ? (el) => el?.scrollIntoView({ inline: 'nearest', block: 'nearest' }) : undefined}
        className={cn('group/tab relative flex h-full max-w-56 shrink-0 items-center gap-1.5 rounded-t-lg pr-1 pl-3 text-muted-foreground transition-colors before:absolute before:inset-x-2 before:top-0 before:h-0.5 before:rounded-full before:bg-[image:var(--accent-gradient)] before:opacity-0 hover:bg-accent/60 hover:text-foreground', on && 'bg-background text-foreground shadow-xs before:opacity-100 hover:bg-background')}
        onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(tab); } }} onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}>
        <button type="button" role="tab" id={`${ids}-${i}`} tabIndex={on || (tab === tabs[0] && !tabs.some(t => same(active, t))) ? 0 : -1} aria-selected={on} className="flex h-full min-w-0 items-center gap-1.5 outline-none focus-visible:underline" onClick={() => onOpen(tab)}>
          <Icon className="size-4 shrink-0" aria-hidden="true"/><span className="truncate">{name}</span>
        </button>
        <span className="relative flex size-6 shrink-0 items-center justify-center">
          {asks && <StatusDot state="asking" className="group-hover/tab:hidden group-focus-within/tab:hidden" aria-label="Needs you"/>}
          <button type="button" aria-label={`Close tab ${name}`} onClick={() => onClose(tab)}
            className={cn('flex size-6 items-center justify-center rounded-sm hover:bg-accent focus-visible:opacity-100', asks ? 'hidden group-hover/tab:flex group-focus-within/tab:flex' : on ? '' : 'opacity-0 group-hover/tab:opacity-100')}><X className="size-3.5"/></button>
        </span>
      </div>;
    })}
  </div>;
}
