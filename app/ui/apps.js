'use client';

// Apps: small programs the agents write. The list sits beside the chats; an app opens in the main pane.
import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Play, Plus, Trash2, Workflow } from 'lucide-react';
import { cn } from 'cn';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { Problem } from './forms';
import StatusDot from './status-dot';
import { agentApi } from '../../lib/chat';

const when = (t) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'never');
const OK = new Set(['COMPLETED']);
const BAD = new Set(['FAILED', 'CRASHED', 'CANCELLED']);
const dot = (last) => (!last ? '' : last.state === 'RUNNING' ? 'running' : BAD.has(last.state) ? 'asking' : 'finished');

// the list, kept fresh while the Apps tab is open
export function useApps(active) {
  const [data, setData] = useState({ apps: null, secrets: [] });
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
    <Problem>{error}</Problem>
    {!apps.length && !error && <Empty className="apps-empty"><EmptyHeader><EmptyTitle>No apps yet</EmptyTitle>
      <EmptyDescription>Ask Claude or Codex in a chat to build one, for example “every morning, fetch the weather and message me”. It tests it first, then it shows up here.</EmptyDescription></EmptyHeader></Empty>}
    <SidebarMenu>{apps.map((a) => <SidebarMenuItem key={a.id}>
      <SidebarMenuButton className="app-row h-auto min-h-12 flex-col items-start gap-0 rounded-none px-3.5 py-2" isActive={active === a.id} onClick={() => onOpen(a.id)}>
        <span className="flex w-full items-center gap-2"><StatusDot state={dot(a.last)}/><span className="min-w-0 flex-1 truncate font-medium">{a.name}</span>{!a.active && <Badge variant="outline">Paused</Badge>}</span>
        <span className="w-full truncate pl-4 text-xs text-muted-foreground">{a.cron ? `${a.cron}${a.timezone ? ` ${a.timezone}` : ''}` : 'Manual'}{a.next ? `, next ${when(a.next)}` : ''}</span>
      </SidebarMenuButton></SidebarMenuItem>)}</SidebarMenu>
  </>;
}

function Run({ id, run }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState(null);
  useEffect(() => { if (open) agentApi(`apps/runs/${run.id}`).then(setDetail, () => setDetail({ steps: [], logs: [] })); }, [open, run.id]);
  return <li className="app-run border-b py-2">
    <button type="button" className="flex w-full items-center gap-2 text-left text-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
      <StatusDot state={dot(run)}/><span className="flex-1">{when(run.at)}</span><span className="text-muted-foreground">{run.name}{run.seconds ? `, ${run.seconds}s` : ''}</span>
    </button>
    {open && (detail ? <div className="flex flex-col gap-2 pt-2 pl-4">
      {detail.steps.length > 0 && <ol className="app-steps flex flex-wrap items-center gap-1 text-xs">{detail.steps.map((s, i) => <li key={i} className="flex items-center gap-1">
        {i > 0 && <span aria-hidden="true" className="text-muted-foreground">to</span>}<Badge variant={OK.has(s.state) ? 'secondary' : BAD.has(s.state) ? 'destructive' : 'outline'}>{s.name}{s.runs > 1 ? ` x${s.runs}` : ''}</Badge></li>)}</ol>}
      <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">{detail.logs.map((l) => l.message).join('\n') || 'No log.'}</pre>
    </div> : <Skeleton className="mt-2 h-12"/>)}
  </li>;
}

export function AppPane({ id, secrets, onReload, onClose, nav }) {
  const [app, setApp] = useState(null);
  const [error, setError] = useState('');
  const [params, setParams] = useState('');
  const [cron, setCron] = useState('');
  const [busy, setBusy] = useState('');
  const [sec, setSec] = useState({ name: '', value: '' });
  const load = useCallback(() => agentApi(`apps/${id}`).then((a) => { setApp(a); setCron((c) => c || a.cron || ''); setParams((p) => p || JSON.stringify(a.parameters || {}, null, 1)); setError(''); }, (e) => setError(e.message)), [id]);
  useEffect(() => { setApp(null); setCron(''); setParams(''); load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, [load]);
  const act = async (name, fn) => { setBusy(name); setError(''); try { await fn(); await load(); onReload(); } catch (e) { setError(e.message); } finally { setBusy(''); } };
  if (!app) return <div className="flex flex-col gap-3 p-4">{nav}<Problem>{error}</Problem>{!error && <Skeleton className="h-24"/>}</div>;
  const need = (app.secrets || []).filter((s) => !secrets.includes(s));
  return <section className="app-pane flex h-full min-h-0 flex-col" aria-label={app.name}>
    <header className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2">
      {nav}<Workflow className="size-4 text-muted-foreground"/><h2 className="min-w-0 flex-1 truncate font-semibold">{app.name}</h2>
      <label className="flex items-center gap-1.5 text-sm">Enabled<Switch checked={!app.paused} disabled={busy === 'pause'} onCheckedChange={(on) => act('pause', () => agentApi(`apps/${id}/pause`, { paused: !on }))} aria-label="Enabled"/></label>
      <Button size="sm" disabled={busy === 'run'} onClick={() => act('run', async () => { let p = {}; try { p = JSON.parse(params || '{}'); } catch { throw new Error('Settings must be valid JSON.'); } await agentApi(`apps/${id}/run`, { parameters: p }); })}><Play data-icon="inline-start"/>Run now</Button>
      <Button size="icon-sm" variant="ghost" aria-label="Open in Prefect" title="Open in Prefect" render={<a href={`/prefect/v2/deployments/deployment/${app.deployment}`} target="_blank" rel="noreferrer"/>}><ExternalLink/></Button>
    </header>
    <div className="min-h-0 flex-1 overflow-auto p-3.5">
      <Problem>{error}</Problem>
      {app.description && <p className="mb-2 text-sm text-muted-foreground">{app.description}</p>}
      {need.length > 0 && <p className="app-need mb-2 text-sm text-warning">Needs {need.length > 1 ? 'secrets' : 'a secret'}: {need.join(', ')}. Add {need.length > 1 ? 'them' : 'it'} under Settings.</p>}
      <Tabs defaultValue="runs">
        <TabsList><TabsTrigger value="runs">Runs</TabsTrigger><TabsTrigger value="code">Code</TabsTrigger><TabsTrigger value="settings">Settings</TabsTrigger></TabsList>
        <TabsContent value="runs"><ul>{app.runs.map((r) => <Run key={r.id} id={id} run={r}/>)}</ul>{!app.runs.length && <p className="pt-2 text-sm text-muted-foreground">It has not run yet.</p>}</TabsContent>
        <TabsContent value="code"><pre className="app-code overflow-auto rounded-md bg-muted p-3 text-xs">{app.code}</pre>{app.requirements && <pre className="mt-2 rounded-md bg-muted p-3 text-xs">{app.requirements}</pre>}
          <p className="pt-2 text-xs text-muted-foreground">To change the program, ask the agent in a chat. It tests the change before it is applied.</p></TabsContent>
        <TabsContent value="settings" className="flex flex-col gap-4 pt-2">
          <div className="flex flex-col gap-1.5"><label className="text-sm font-medium" htmlFor="app-cron">Schedule (cron, empty for manual only)</label>
            <div className="flex gap-2"><Input id="app-cron" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 9 * * *"/>
              <Button variant="outline" disabled={busy === 'sched'} onClick={() => act('sched', () => agentApi(`apps/${id}/schedule`, { cron, timezone: app.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone }))}>Save</Button></div></div>
          <div className="flex flex-col gap-1.5"><label className="text-sm font-medium" htmlFor="app-params">Settings for “Run now” (JSON)</label><Textarea id="app-params" className="font-mono text-xs" rows={4} value={params} onChange={(e) => setParams(e.target.value)}/></div>
          <div className="flex flex-col gap-1.5"><h3 className="text-sm font-medium">Secrets</h3>
            <p className="text-xs text-muted-foreground">Keys and passwords the apps use. Their values are stored in Prefect and never shown to the agents.</p>
            <ul>{secrets.map((s) => <li key={s} className="flex items-center gap-2 py-1 text-sm"><span className="flex-1">{s}{(app.secrets || []).includes(s) && <Badge variant="secondary" className="ml-2">used here</Badge>}</span>
              <Button variant="ghost" size="icon-sm" aria-label={`Remove ${s}`} onClick={() => act('sec', () => agentApi('apps/secrets', { remove: true, name: s }))}><Trash2/></Button></li>)}</ul>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); act('sec', async () => { await agentApi('apps/secrets', sec); setSec({ name: '', value: '' }); }); }}>
              <Input aria-label="Secret name" placeholder="name" value={sec.name} onChange={(e) => setSec({ ...sec, name: e.target.value })}/>
              <Input aria-label="Secret value" type="password" autoComplete="off" placeholder="value" value={sec.value} onChange={(e) => setSec({ ...sec, value: e.target.value })}/>
              <Button type="submit" variant="outline" disabled={!sec.name || !sec.value}><Plus data-icon="inline-start"/>Add</Button></form></div>
          <Button variant="destructive" className="w-fit" onClick={() => { if (confirm(`Delete ${app.name}? Its code is moved aside, not erased.`)) act('del', async () => { await agentApi(`apps/${id}/delete`, {}); onClose(); }); }}><Trash2 data-icon="inline-start"/>Delete app</Button>
        </TabsContent>
      </Tabs>
    </div>
  </section>;
}
