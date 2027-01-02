'use client';

// A chat or terminal session in the list: open it, or rename and close it from the menu.
import { useEffect, useState } from 'react';
import { ChevronRight, MoreHorizontal, Pencil, Pin, X } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import StatusDot from './status-dot';

function Actions({ name, className, onRename, onClose, extra }) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" className={cn('pointer-fine:opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 max-md:bottom-2.5 max-md:after:absolute max-md:after:-inset-[11px]', className)}/>} aria-label={`Actions for ${name}`}><MoreHorizontal/></DropdownMenuTrigger>
    <DropdownMenuContent className="w-36">
      <DropdownMenuGroup>
        {extra}
        <DropdownMenuItem onClick={onRename}><Pencil/>Rename</DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onClick={onClose}><X/>Close</DropdownMenuItem>
      </DropdownMenuGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

// says: the state in words, for those who cannot see which group or dot it is
// long: the name takes as many lines as it needs (five at most), where another starts the same way; warn: it ended, but not all of it went well
// bold: true while unread, false once opened; rows that have no such thing leave it out
export default function SessionRow({ name, title, active, state, says, icon: Icon, tone, time, className, bold, pinned, extra, long, warn, onOpen, onRename, onClose, children }) {
  return <SidebarMenuItem className={cn('session-row group/row relative', active && 'session-current', className)}>
    <SidebarMenuButton className="session-open h-auto items-start gap-3 py-2 pr-3 pl-3.5" isActive={active} title={title} onClick={onOpen}>
      <Icon className={cn('mt-0.5 shrink-0', tone)} aria-hidden="true"/>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2"><span className={cn('min-w-0 flex-1', long ? 'line-clamp-5 whitespace-normal wrap-anywhere' : 'truncate', bold === undefined ? 'font-semibold' : bold ? 'unread font-bold' : 'font-normal')}>{name}{bold && <span className="sr-only">, unread</span>}</span>{pinned && <Pin className="pinned-mark size-3 shrink-0 text-muted-foreground" aria-label="Pinned"/>}<span className="shrink-0 text-xs font-normal text-muted-foreground">{time}</span></span>
        <span className="flex items-center gap-1.5 pr-6 text-xs text-muted-foreground">
          {state && <StatusDot state={state} className={warn && 'bg-warning'} said/>}
          {says && <span className="sr-only">{says}</span>}
          <span className="truncate">{children}</span>
        </span>
      </span>
    </SidebarMenuButton>
    {onRename && <Actions name={name} className="absolute right-2 bottom-1.5" extra={extra} onRename={onRename} onClose={onClose}/>}
  </SidebarMenuItem>;
}

// Whether all of `text` shows in the box given ref={ref}. The answer belongs to the text it was measured for, so
// a new one counts as hidden until it has been measured too: the third answer is whether it has.
export function useShowsAll(text) {
  const [box, ref] = useState(null);
  const [measured, setMeasured] = useState(null);
  useEffect(() => {
    if (!box) return;
    const see = () => setMeasured({ text, whole: box.scrollHeight <= box.clientHeight + 1 });
    const watch = new ResizeObserver(see); // the side bar is dragged, the phone turned
    watch.observe(box);
    see();
    return () => watch.disconnect();
  }, [box, text]);
  const known = measured?.text === text;
  return [ref, known && measured.whole, known];
}

// a session that is waiting for you: its name, then what it asks with the answers that can be given from the list
// allow: offered only while the whole request shows, and never for a risky one: those are read in the chat; children (the refusal) always
// place: the project it would happen in
export function WaitingRow({ name, title, icon: Icon, tone, says, place, command, review, className, onOpen, onRename, onClose, allow, children }) {
  const [box, whole, measured] = useShowsAll(command);
  return <SidebarMenuItem className={cn('session-row waiting-card group/row flex flex-col py-0.5 pr-2 pl-3.5 hover:bg-sidebar-accent', className)}>
    <div className="flex h-(--row) items-center gap-1.5">
      <Icon className={cn('size-4 shrink-0', tone)} aria-hidden="true"/>
      <SidebarMenuButton className="session-open h-(--row) w-auto min-w-0 flex-1 gap-0 p-0 hover:bg-transparent" title={title ? `${name}\n${title}` : name} onClick={onOpen}><span className="truncate">{name}</span></SidebarMenuButton>
      {onRename && <Actions name={name} className="max-md:relative max-md:bottom-0" onRename={onRename} onClose={onClose}/>}
    </div>
    <div className="flex min-h-6 flex-wrap items-start justify-end gap-1 pl-5.5 max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-11">
      <div className={cn('min-w-0 flex-1 basis-40', (allow || children) && 'max-md:basis-full')}>
        <em className="blocked line-clamp-2 text-xs wrap-anywhere text-muted-foreground not-italic">{says}</em>
        {place && <p className="ask-place truncate text-xs font-medium">In {place}</p>}
        {/* a request too tall for this box is allowed only from its chat */}
        <code ref={box} tabIndex={whole ? undefined : 0} className="ask-detail block max-h-24 overflow-auto py-1 font-mono text-xs leading-4 whitespace-pre-wrap wrap-anywhere text-muted-foreground">{command}</code>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {allow && (whole && !review ? allow : <Button variant="outline" size="xs" className={cn(!measured && 'invisible')} onClick={onOpen} title="Read the whole request in its chat">{review ? 'Review' : 'Review to allow'}</Button>)}
        {children}
        <Button variant="ghost" size="icon-xs" onClick={onOpen} aria-label={`Open ${name}`} title="Open"><ChevronRight/></Button>
      </div>
    </div>
  </SidebarMenuItem>;
}
