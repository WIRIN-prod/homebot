'use client';

// Apps: small web apps the agents write. The list sits beside the chats; an app opens in the main pane.
import { useCallback, useEffect, useState } from 'react';
import { CalendarClock, History, LayoutDashboard, LayoutGrid } from 'lucide-react';
import { cn } from 'cn';
import { Badge } from '@/components/ui/badge';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { Problem } from './forms';
import StatusDot from './status-dot';
import { agentApi } from '../../lib/chat';

export const when = (t) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'never');
export const OK = new Set(['COMPLETED']);
export const BAD = new Set(['FAILED', 'CRASHED', 'CANCELLED']);
export const FAILED = new Set(['FAILED', 'CRASHED']);
export const APPS = '_apps'; // the cards
export const OVERVIEW = '_overview'; // not a valid app id, so it never clashes with one
export const RUNS = '_runs'; // Prefect-style views share the ?app= slot; app ids never start with "_"
export const FLOWS = '_flows';
export const TASKS = '_tasks';
export const runView = (id) => `_run.${id}`;
export const dot = (r) => (!r ? '' : r.state === 'RUNNING' || r.state === 'PENDING' ? 'running' : FAILED.has(r.state) ? 'failed' : r.state === 'SCHEDULED' ? 'scheduled' : r.state === 'COMPLETED' ? 'finished' : '');
export const BAR = { COMPLETED: 'bg-success', FAILED: 'bg-destructive', CRASHED: 'bg-destructive', RUNNING: 'bg-sidebar-primary', PENDING: 'bg-sidebar-primary' };
export const sec = (s) => (s < 90 ? `${s}s` : `${Math.round(s / 60)}m`);

// the list, kept fresh while the Apps tab is open
export function useApps(active) {
  const [data, setData] = useState({ apps: null });
  const [error, setError] = useState('');
  const load = useCallback(() => agentApi('apps').then((d) => { setData(d); setError(''); }, (e) => { setError(e.message); setData((x) => ({ ...x, apps: x.apps || [] })); }), []);
  useEffect(() => {
    if (!active) return;
    load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [active, load]);
  return { ...data, error, reload: load };
}

export function AppList({ apps, error, active, onOpen }) {
  if (!apps) return <div className="flex flex-col gap-2 p-3.5"><Skeleton className="h-10"/><Skeleton className="h-10"/></div>;
  return <>
    <SidebarMenu>{[[APPS, 'All apps', LayoutGrid, 'app-home-row'], [OVERVIEW, 'Dashboard', LayoutDashboard, 'app-overview-row'], [RUNS, 'Runs', History, 'app-runs-row'], [FLOWS, 'Schedule', CalendarClock, 'app-flows-row']].map(([id, label, Icon, cls]) =>
      <SidebarMenuItem key={id}><SidebarMenuButton className={cn(cls, 'h-9 rounded-none px-3.5')} isActive={active === id || (id === RUNS && active.startsWith('_run'))} onClick={() => onOpen(id)}><Icon/><span>{label}</span></SidebarMenuButton></SidebarMenuItem>)}</SidebarMenu>
    <SidebarGroupLabel className="mt-2 px-3.5 font-semibold">Your apps</SidebarGroupLabel>
    <Problem>{error}</Problem>
    {!apps.length && !error && <Empty className="apps-empty"><EmptyHeader><EmptyTitle>No apps yet</EmptyTitle>
      <EmptyDescription>Describe one under All apps, or ask Claude, Codex or OpenCode in a chat.</EmptyDescription></EmptyHeader></Empty>}
    <SidebarMenu>{apps.map((a) => <SidebarMenuItem key={a.id}>
      <SidebarMenuButton className="app-row h-auto min-h-12 flex-col items-start gap-0 rounded-none px-3.5 py-2" isActive={active === a.id} onClick={() => onOpen(a.id)}>
        <span className="flex w-full items-center gap-2"><StatusDot state={dot(a.last)} said/><span className="min-w-0 flex-1 truncate font-medium">{a.name}</span>{a.ui && <Badge variant="secondary" className="app-has-page" title="Has its own page">Page</Badge>}{a.notMoved ? <Badge variant="outline" className="app-old">Not moved yet</Badge> : a.asleep ? <Badge variant="outline">Asleep</Badge> : a.running === false && <Badge variant="outline">Not running</Badge>}{!a.active && <Badge variant="outline">Paused</Badge>}</span>
        <span className="w-full truncate pl-4 text-xs text-muted-foreground">{a.cron ? `${a.cron}${a.timezone ? ` ${a.timezone}` : ''}` : a.ui && !a.notMoved ? 'Opens from its page' : 'Manual'}{a.next ? `, next ${when(a.next)}` : ''}</span>
      </SidebarMenuButton></SidebarMenuItem>)}</SidebarMenu>
  </>;
}

