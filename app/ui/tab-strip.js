'use client';

// The open tabs of one group, VS Code style. Closing a tab never ends what it shows.
import { X } from 'lucide-react';
import { cn } from 'cn';
import StatusDot from './status-dot';

const same = (a, b) => !!a && a.kind === b.kind && a.id === b.id;

// title, icon, attention: (tab) => what to show for it
export default function TabStrip({ label, tabs, active, title, icon, attention, onOpen, onClose }) {
  return <div role="tablist" aria-label={`${label} tabs`} className="tab-strip flex h-[35px] shrink-0 overflow-x-auto overflow-y-hidden border-b bg-muted/40 no-scrollbar"
    onWheel={(e) => { if (e.deltaY) e.currentTarget.scrollLeft += e.deltaY; }}>
    {tabs.map((tab) => {
      const on = same(active, tab), name = title(tab), Icon = icon(tab), asks = attention(tab);
      return <div key={`${tab.kind}:${tab.id}`} title={name} ref={on ? (el) => el?.scrollIntoView({ inline: 'nearest', block: 'nearest' }) : undefined}
        className={cn('group/tab flex max-w-56 shrink-0 items-center gap-1.5 border-r border-t-2 border-t-transparent pr-1 pl-3 text-muted-foreground', on && 'border-t-primary bg-background text-foreground')}
        onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(tab); } }} onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}>
        <button type="button" role="tab" aria-selected={on} className="flex h-full min-w-0 items-center gap-1.5 outline-none focus-visible:underline" onClick={() => onOpen(tab)}>
          <Icon className="size-4 shrink-0" aria-hidden="true"/><span className="truncate">{name}</span>
        </button>
        <span className="relative flex size-5 shrink-0 items-center justify-center">
          {asks && <StatusDot state="asking" className="group-hover/tab:hidden" aria-label="Needs you"/>}
          <button type="button" aria-label={`Close tab ${name}`} onClick={() => onClose(tab)}
            className={cn('flex size-5 items-center justify-center rounded-sm hover:bg-accent focus-visible:opacity-100', asks ? 'hidden group-hover/tab:flex' : on ? '' : 'opacity-0 group-hover/tab:opacity-100')}><X className="size-3.5"/></button>
        </span>
      </div>;
    })}
  </div>;
}
