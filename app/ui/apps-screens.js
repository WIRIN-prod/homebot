'use client';

// Apps: small programs the agents write. The list sits beside the chats; an app opens in the main pane.
import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ExternalLink, LayoutDashboard, Play, Plus, Trash2, Workflow } from 'lucide-react';
import { cn } from 'cn';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Textarea } from '@/components/ui/textarea';
import { Problem } from './forms';
import StatusDot from './status-dot';
import { agentApi, ago } from '../../lib/chat';
import { BAD, BAR, FAILED, OK, OVERVIEW, dot, sec, when } from './apps';

// each bar is one run, newest on the right; the dots on the left are runs still to come
export function RunBars({ runs, slots = 30, label }) {
  const shown = runs.slice(-slots);
  return <div role="img" aria-label={label} className="run-bars flex h-14 items-end gap-1">
    {Array.from({ length: slots - shown.length }, (_, i) => <span key={`d${i}`} className="size-1.5 shrink-0 rounded-full bg-muted"/>)}
    {shown.map((r) => <span key={r.id} title={`${r.app ? `${r.app}, ` : ''}${when(r.at)}: ${r.name}${r.seconds ? `, ${sec(r.seconds)}` : ''}`}
      className={cn('run-bar w-1.5 min-w-1 flex-1 rounded-full', BAR[r.state] || 'bg-muted-foreground/50')} style={{ height: `${Math.min(56, 14 + Math.sqrt(r.seconds || 0) * 6)}px`, maxWidth: '0.5rem' }}/>)}
  </div>;
}

const STATES = [['FAILED', 'Failed', (r) => FAILED.has(r.state), 'bg-destructive'], ['RUNNING', 'Running', (r) => r.state === 'RUNNING' || r.state === 'PENDING', 'bg-sidebar-primary'],
  ['COMPLETED', 'Completed', (r) => r.state === 'COMPLETED', 'bg-success'], ['SCHEDULED', 'Scheduled', (r) => r.state === 'SCHEDULED', 'bg-muted-foreground'], ['CANCELLED', 'Cancelled', (r) => r.state === 'CANCELLED' || r.state === 'CANCELLING', 'bg-warning']];
const WINDOWS = [['86400', 'Past day'], ['604800', '7 days'], ['2592000', '30 days']];

// how the apps are doing, laid out like Prefect's own dashboard
export function AppsDashboard({ apps, onOpen, nav }) {
  const [seconds, setSeconds] = useState('86400');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('');
  const [open, setOpen] = useState('');
  const load = useCallback(() => agentApi(`apps/overview?seconds=${seconds}`).then((d) => { setData(d); setError(''); }, (e) => setError(e.message)), [seconds]);
  useEffect(() => { setData(null); load(); const t = setInterval(load, 15_000); return () => clearInterval(t); }, [load]);
  const now = Date.now();
  const runs = data?.runs || [];
  const all = [...runs, ...(data?.upcoming || [])];
  const counts = Object.fromEntries(STATES.map(([key, , test]) => [key, all.filter(test).length]));
  const current = tab || (counts.FAILED ? 'FAILED' : 'COMPLETED');
  const test = STATES.find(([key]) => key === current)[2];
  const groups = [...new Map(all.filter(test).map((r) => [r.app, null])).keys()].map((name) => ({ name, runs: all.filter((r) => r.app === name && test(r)).sort((a, b) => b.at - a.at) }));
  const steps = data?.steps || { total: 0, failed: 0 };
  return <section className="apps-dashboard flex h-full min-h-0 flex-col" aria-label="Apps overview">
    <header className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2">
      {nav}<LayoutDashboard className="size-4 text-muted-foreground"/><h2 className="min-w-0 flex-1 font-semibold">Overview</h2>
      <ToggleGroup variant="outline" size="sm" className="max-sm:order-last max-sm:w-full" value={[seconds]} onValueChange={([v]) => v && setSeconds(v)} aria-label="Period">{WINDOWS.map(([v, l]) => <ToggleGroupItem key={v} value={v}>{l}</ToggleGroupItem>)}</ToggleGroup>
      <Button size="icon-sm" variant="ghost" aria-label="Open Prefect" title="Open Prefect" render={<a href="/prefect/v2/dashboard" target="_blank" rel="noreferrer"/>}><ExternalLink/></Button>
    </header>
    <div className="min-h-0 flex-1 overflow-auto p-3.5">
      <Problem>{error}</Problem>
      {!data && !error && <div className="grid gap-3 md:grid-cols-2"><Skeleton className="h-56"/><Skeleton className="h-56"/></div>}
      {data && <div className="grid items-start gap-3 @container lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card className="flow-runs-card">
          <CardHeader><CardTitle className="flex items-baseline justify-between"><span>Runs</span><span className="text-sm font-normal text-muted-foreground">{runs.length} total</span></CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-3">
            <RunBars runs={runs} label={`${runs.length} runs, ${counts.FAILED} failed`}/>
            <ToggleGroup variant="outline" className="w-full" value={[current]} onValueChange={([v]) => v && setTab(v)} aria-label="Run state">
              {STATES.map(([key, name, , tone]) => <ToggleGroupItem key={key} value={key} className="state-tab h-auto flex-1 flex-col gap-0.5 py-1.5" aria-label={`${name}: ${counts[key]}`}>
                <span className={cn('h-0.5 w-5 rounded-full', tone)}/><span className="text-base font-semibold tabular-nums">{counts[key]}</span><span className="text-xs text-muted-foreground @max-lg:hidden">{name}</span></ToggleGroupItem>)}
            </ToggleGroup>
            {!groups.length && <p className="py-2 text-sm text-muted-foreground">{apps?.length ? `Nothing ${STATES.find(([k]) => k === current)[1].toLowerCase()} in this period.` : 'No apps yet. Ask Claude or Codex in a chat to build one.'}</p>}
            <ul className="flex flex-col">
              {groups.map((g) => <li key={g.name} className="app-group border-t py-2 first:border-t-0">
                <button type="button" className="flex w-full items-center gap-2 text-left" aria-expanded={open === g.name} onClick={() => setOpen(open === g.name ? '' : g.name)}>
                  <Workflow className="size-4 text-muted-foreground"/><span className="min-w-0 flex-1"><span className="block truncate font-medium">{apps?.find((a) => a.id === g.name)?.name || g.name}</span>
                    <span className="block text-xs text-muted-foreground">{g.runs[0].state === 'SCHEDULED' ? `due ${when(g.runs[0].at)}` : ago(g.runs[0].at, now) === 'now' ? 'just now' : `${ago(g.runs[0].at, now)} ago`}</span></span>
                  <span className="tabular-nums text-muted-foreground">{g.runs.length}</span><ChevronDown className={cn('size-4 text-muted-foreground transition-transform', open === g.name && 'rotate-180')}/></button>
                {open === g.name && <ul className="pt-1 pl-6">{g.runs.map((r) => r.state === 'SCHEDULED'
                  ? <li key={r.id} className="flex items-center gap-2 border-b py-2 text-sm"><StatusDot state="scheduled"/><span className="flex-1">{when(r.at)}</span><span className="text-muted-foreground">Scheduled</span></li>
                  : <Run key={r.id} run={r}/>)}
                  <li className="pt-2"><Button variant="link" size="sm" className="h-auto p-0" onClick={() => onOpen(g.name)}>Open app</Button></li></ul>}
              </li>)}
            </ul>
          </CardContent>
        </Card>
        <div className="flex flex-col gap-3">
          <Card className="steps-card">
            <CardHeader><CardTitle>Steps</CardTitle></CardHeader>
            <CardContent className="flex flex-col gap-1">
              <p className="text-3xl font-semibold tabular-nums">{steps.total}</p>
              <p className="text-sm"><span className="font-semibold tabular-nums">{steps.total - steps.failed}</span> completed</p>
              <p className="text-sm"><span className="font-semibold tabular-nums">{steps.failed}</span> failed{steps.total ? <span className="text-muted-foreground"> {Math.round((100 * steps.failed) / steps.total)}%</span> : null}</p>
            </CardContent>
          </Card>
          <Card className="schedule-card">
            <CardHeader><CardTitle>Next up</CardTitle></CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="worker-row flex items-center gap-2 text-sm"><StatusDot state={data.worker.online ? 'finished' : 'failed'}/>
                <span className="flex-1">{data.worker.online ? 'Worker running' : 'Worker is not running'}</span>
                <span className="text-muted-foreground">{data.worker.polled ? `polled ${ago(data.worker.polled, now) === 'now' ? 'just now' : `${ago(data.worker.polled, now)} ago`}` : ''}</span></div>
              {!data.upcoming.length && <p className="text-sm text-muted-foreground">Nothing is scheduled.</p>}
              <ul>{data.upcoming.slice(0, 6).map((r) => <li key={r.id} className="flex items-center gap-2 border-t py-2 text-sm first:border-t-0">
                <StatusDot state="scheduled"/><span className="min-w-0 flex-1 truncate">{apps?.find((a) => a.id === r.app)?.name || r.app}</span><span className="text-muted-foreground">{when(r.at)}</span></li>)}</ul>
            </CardContent>
          </Card>
        </div>
      </div>}
    </div>
  </section>;
}

function Run({ run }) {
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
  const upcoming = app.runs.filter((r) => r.state === 'SCHEDULED').sort((a, b) => a.at - b.at);
  const past = app.runs.filter((r) => r.state !== 'SCHEDULED');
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
        <TabsContent value="runs" className="flex flex-col gap-3 pt-2">
          {past.length > 0 && <RunBars runs={[...past].reverse()} label={`${past.length} recent runs, ${past.filter((r) => FAILED.has(r.state)).length} failed`}/>}
          {upcoming.length > 0 && <div><h3 className="pb-1 text-sm font-medium text-muted-foreground">Upcoming</h3><ul>{upcoming.map((r) => <li key={r.id} className="flex items-center gap-2 border-b py-2 text-sm"><StatusDot state="scheduled"/><span className="flex-1">{when(r.at)}</span><span className="text-muted-foreground">Scheduled</span></li>)}</ul></div>}
          <div><h3 className="pb-1 text-sm font-medium text-muted-foreground">History</h3><ul>{past.map((r) => <Run key={r.id} run={r}/>)}</ul>{!past.length && <p className="text-sm text-muted-foreground">It has not run yet.</p>}</div>
        </TabsContent>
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
