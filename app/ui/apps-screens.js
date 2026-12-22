'use client';

// Apps: small web apps the agents write. The list sits beside the chats; an app opens in the main pane.
import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ExternalLink, LayoutDashboard, MessageCircle, MoreHorizontal, Play, Plus, Trash2, Workflow } from 'lucide-react';
import { cn } from 'cn';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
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
import AppCanvas from './app-canvas';
import { agentApi, ago } from '../../lib/chat';
import { sayCron } from '../../lib/canvas';
import { BAD, BAR, FAILED, OK, OVERVIEW, dot, runView, sec, when } from './apps';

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
            {!groups.length && <p className="py-2 text-sm text-muted-foreground">{apps?.length ? `Nothing ${STATES.find(([k]) => k === current)[1].toLowerCase()} in this period.` : 'No apps yet. Ask Claude, Codex or OpenCode in a chat to build one.'}</p>}
            <ul className="flex flex-col">
              {groups.map((g) => <li key={g.name} className="app-group border-t py-2 first:border-t-0">
                <button type="button" className="flex w-full items-center gap-2 text-left" aria-expanded={open === g.name} onClick={() => setOpen(open === g.name ? '' : g.name)}>
                  <Workflow className="size-4 text-muted-foreground"/><span className="min-w-0 flex-1"><span className="block truncate font-medium">{apps?.find((a) => a.id === g.name)?.name || g.name}</span>
                    <span className="block text-xs text-muted-foreground">{g.runs[0].state === 'SCHEDULED' ? `due ${when(g.runs[0].at)}` : ago(g.runs[0].at, now) === 'now' ? 'just now' : `${ago(g.runs[0].at, now)} ago`}</span></span>
                  <span className="tabular-nums text-muted-foreground">{g.runs.length}</span><ChevronDown className={cn('size-4 text-muted-foreground transition-transform', open === g.name && 'rotate-180')}/></button>
                {open === g.name && <ul className="pt-1 pl-6">{g.runs.map((r) => r.state === 'SCHEDULED'
                  ? <li key={r.id} className="flex items-center gap-2 border-b py-2 text-sm"><StatusDot state="scheduled"/><span className="flex-1">{when(r.at)}</span><span className="text-muted-foreground">Scheduled</span></li>
                  : <Run key={r.id} run={r} url={runUrl(apps?.find((a) => a.id === g.name), g.name, r.id)}/>)}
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
              <div className="running-row flex items-center gap-2 text-sm"><StatusDot state={data.apps.running < data.apps.total ? 'failed' : 'finished'}/>
                <span className="flex-1">{data.apps.running} of {data.apps.total} apps running</span></div>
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


// what the app printed: its own lines, without Prefect's bookkeeping
const NOISE = /^(Beginning flow run|Finished in state|View at)/;
const outputOf = (detail) => (detail?.logs || []).filter((l) => l.logger === 'prefect.flow_runs' && !NOISE.test(l.message)).map((l) => l.message).join('\n');

// where one run's steps and output are: an app not moved yet has them in Prefect
const runUrl = (app, id, run) => (app?.notMoved ? `apps/runs/${run}` : `apps/${id}/runs/${run}`);
// the app's own addresses, on the host name Homebot is open at: a port of its own, and <app>.<name> where there is a name
function addresses(app) {
  const { hostname, host } = window.location;
  return { port: `https://${hostname}:${app.port}/`, name: /^[\d.]+$|^\[/.test(hostname) ? '' : `https://${app.id}.${host}/` };
}

const PRESETS = [['', 'Manual only'], ['0 * * * *', 'Every hour'], ['*/15 * * * *', 'Every 15 minutes'], ['0 9 * * *', 'Daily at 09:00'], ['0 9 * * 1-5', 'Weekdays at 09:00']];

function Log({ detail }) {
  const [all, setAll] = useState(false);
  const text = all ? (detail.logs || []).map((l) => l.message).join('\n') : outputOf(detail);
  return <div className="flex flex-col gap-1.5">
    <pre className="app-output max-h-72 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">{text || 'It printed nothing.'}</pre>
    <Button variant="link" size="sm" className="h-auto w-fit p-0 text-xs" onClick={() => setAll(!all)}>{all ? 'Show only its own lines' : 'Show the full log'}</Button>
  </div>;
}

function Steps({ steps }) {
  return steps?.length ? <ol className="app-steps flex flex-wrap items-center gap-1 text-xs">{steps.map((s, i) => <li key={i} className="flex items-center gap-1">
    {i > 0 && <span aria-hidden="true" className="text-muted-foreground">then</span>}<Badge variant={OK.has(s.state) ? 'secondary' : BAD.has(s.state) ? 'destructive' : 'outline'}>{s.name}{s.runs > 1 ? ` x${s.runs}` : ''}</Badge></li>)}</ol> : null;
}

function Run({ run, url, onOpen, onShow }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState(null);
  useEffect(() => { if (open) agentApi(url).then(setDetail, () => setDetail({ steps: [], logs: [] })); }, [open, url]);
  return <li className="app-run border-b py-2">
    <button type="button" className="flex w-full items-center gap-2 text-left text-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
      <StatusDot state={dot(run)}/><span className="flex-1">{when(run.at)}</span><span className="text-muted-foreground">{run.name}{run.seconds ? `, ${sec(run.seconds)}` : ''}</span>
    </button>
    {open && (detail ? <div className="flex flex-col gap-2 pt-2 pl-4"><Steps steps={detail.steps}/><Log detail={detail}/>
      {onOpen && <Button variant="link" size="sm" className="h-auto w-fit p-0 text-xs" onClick={() => onOpen(runView(run.id))}>Open run</Button>}
      {onShow && <Button variant="link" size="sm" className="h-auto w-fit p-0 text-xs" onClick={() => onShow(run.id)}>Show on canvas</Button>}</div> : <Skeleton className="mt-2 h-12"/>)}
  </li>;
}

// one field of the app's settings, by the type it declares
function Field({ id: key, name, spec, value, onChange }) {
  const label = spec.title || name.replace(/_/g, ' ');
  const id = `app-setting-${key}`;
  if (spec.type === 'boolean') return <div className="flex items-center justify-between gap-3"><label htmlFor={id} className="text-sm">{label}</label><Switch id={id} checked={!!value} onCheckedChange={onChange}/></div>;
  const numeric = spec.type === 'integer' || spec.type === 'number';
  const structured = !numeric && spec.type !== 'string';
  return <div className="flex flex-col gap-1.5"><label htmlFor={id} className="text-sm">{label}</label>
    {structured ? <Textarea id={id} className="font-mono text-xs" rows={3} value={typeof value === 'string' ? value : JSON.stringify(value ?? null)} onChange={(e) => onChange(e.target.value)}/>
      : <Input id={id} type={numeric ? 'number' : 'text'} value={value ?? ''} onChange={(e) => onChange(e.target.value)}/>}</div>;
}
const coerce = (spec, v) => (spec.type === 'integer' ? Math.trunc(Number(v)) : spec.type === 'number' ? Number(v) : spec.type === 'boolean' || spec.type === 'string' ? v : (() => { try { return JSON.parse(v); } catch { return v; } })());
const specOf = (v) => ({ type: typeof v === 'object' ? 'object' : typeof v });

// this app's own secrets; act(name, fn) runs a change, then reloads
function Secrets({ app, act }) {
  const [sec_, setSec] = useState({});
  const send = (body) => agentApi(`apps/${app.id}/secrets`, body);
  return <section className="app-secrets flex flex-col gap-2" aria-label="Secrets"><h3 className="text-sm font-medium">Secrets</h3>
    <p className="text-xs text-muted-foreground">Keys and passwords of this app alone. Values are never shown again, and the agents never see them.</p>
    <ul>{app.secretsSet.map((s) => <li key={s} className="flex items-center gap-2 py-1 text-sm"><span className="flex-1">{s}</span>
      <Button variant="ghost" size="icon-sm" aria-label={`Remove ${s}`} onClick={() => act('sec', () => send({ remove: true, name: s }))}><Trash2/></Button></li>)}</ul>
    {!app.secretsSet.length && <p className="text-sm text-muted-foreground">None stored yet.</p>}
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); act('sec', async () => { await send({ name: sec_.name, value: sec_.value }); setSec({}); }); }}>
      <Input aria-label="Secret name" placeholder="name" value={sec_.name || ''} onChange={(e) => setSec({ ...sec_, name: e.target.value })}/>
      <Input aria-label="Secret value" type="password" autoComplete="off" placeholder="value" value={sec_.value || ''} onChange={(e) => setSec({ ...sec_, value: e.target.value })}/>
      <Button type="submit" variant="outline" disabled={!sec_.name || !sec_.value}><Plus data-icon="inline-start"/>Add</Button></form></section>;
}

// one flow's schedule
function Schedule({ app, flow, title, busy, act }) {
  const saved = app.schedules?.[flow];
  const [cron, setCron] = useState(saved?.cron || '');
  const zone = saved?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  return <section className="app-schedule flex flex-col gap-2" aria-label={title}><h3 className="text-sm font-medium">{title}</h3>
    <p className="text-sm text-muted-foreground">{sayCron(cron)}{cron ? `, ${zone}` : ''}</p>
    <ToggleGroup variant="outline" size="sm" className="flex-wrap" value={[cron]} onValueChange={([v]) => v !== undefined && setCron(v)} aria-label="Schedule presets">{PRESETS.map(([c, l]) => <ToggleGroupItem key={l} value={c}>{l}</ToggleGroupItem>)}</ToggleGroup>
    <div className="flex gap-2"><Input aria-label="Cron" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 9 * * *  (empty for manual only)"/>
      <Button variant="outline" disabled={busy === 'sched' || cron === (saved?.cron || '')} onClick={() => act('sched', () => agentApi(`apps/${app.id}/schedule`, { flow, cron, timezone: zone }))}>Save schedule</Button></div></section>;
}

export function AppPane({ id, onReload, onClose, onAsk, onOpen, nav }) {
  const [app, setApp] = useState(null);
  const [last, setLast] = useState(null); // the newest finished run, in full
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [values, setValues] = useState(null);
  const [sec_, setSec] = useState({});
  const [tab, setTab] = useState('canvas');
  const [chosen, setChosen] = useState(''); // the run on the canvas; '' is the newest
  const [nudge, setNudge] = useState(0);
  const [copied, setCopied] = useState(false);
  const load = useCallback(async () => {
    try {
      const a = await agentApi(`apps/${id}`);
      const newest = a.runs.find((r) => r.state !== 'SCHEDULED');
      const detail = newest ? await agentApi(runUrl(a, id, newest.id)).catch(() => null) : null;
      setApp(a); setLast(newest ? { run: newest, detail } : null); setError(''); // together, so the status never shows before the last run is known
      setValues((v) => v ?? structuredClone(a.settings || {}));
    } catch (e) { setError(e.message); }
  }, [id]);
  useEffect(() => { setApp(null); setLast(null); setValues(null); setTab('canvas'); setChosen(''); load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, [load]);
  const act = async (name, fn) => { setBusy(name); setError(''); try { await fn(); await load(); onReload(); } catch (e) { setError(e.message); } finally { setBusy(''); } };
  if (!app) return <div className="flex flex-col gap-3 p-4">{nav}<Problem>{error}</Problem>{!error && <Skeleton className="h-24"/>}</div>;

  const old = !!app.notMoved; // still on the old platform: it runs as before, and can't be changed until moved
  const upcoming = (old ? app.runs.filter((r) => r.state === 'SCHEDULED') : app.upcoming).slice().sort((a, b) => a.at - b.at);
  const past = app.runs.filter((r) => r.state !== 'SCHEDULED');
  const missing = old ? [] : (app.secrets || []).filter((s) => !app.secretsSet.includes(s));
  const failed = last && FAILED.has(last.run.state);
  const running = last && (last.run.state === 'RUNNING' || last.run.state === 'PENDING');
  const runnable = old || app.flows;
  const flows = old || !app.flows ? [] : [...new Set([app.flowNames?.includes('run') ? 'run' : app.flowNames?.[0] || 'run', ...Object.keys(app.schedules || {})])];
  const [mainCron, zone] = old ? [app.cron, app.timezone] : [app.schedules?.[flows[0]]?.cron, app.schedules?.[flows[0]]?.timezone];
  const settings = old ? [] : Object.entries(app.settings || {}).flatMap(([group, args]) => Object.entries(args).map(([name, v]) => [group, name, specOf(v)]));
  const groups = Object.keys(app.settings || {}).length;
  const at = !old && app.ui ? addresses(app) : null;
  const href = old ? app.ui && `/apps/${id}/` : at?.port;
  const hookUrl = !old && app.hook ? `${window.location.origin}/hooks/${id}/${app.hook}` : '';
  const ask = (text) => onAsk(text);
  const status = !old && !app.running ? ['failed', 'Not running', app.stopped || 'Its container is not running.']
    : app.paused ? ['', 'Paused', 'It will not run until you turn it on.']
    : running ? ['running', 'Running now', `Started ${when(last.run.at)}.`]
    : failed ? ['failed', 'Last run failed', `${when(last.run.at)}${last.run.seconds ? `, after ${sec(last.run.seconds)}` : ''}.`]
    : last ? ['finished', 'Last run succeeded', `${when(last.run.at)}${last.run.seconds ? `, took ${sec(last.run.seconds)}` : ''}.`]
    : runnable ? ['', 'Has not run yet', 'Run it now to see what it does.']
    : ['finished', 'Running', 'It is ready to open.'];
  const next = upcoming[0] && !app.paused ? ` Next: ${when(upcoming[0].at)}.` : '';

  // what it is, where it is, and whether it runs and notifies
  const about = <section className="app-about flex flex-col gap-2 text-sm" aria-label="About this app">
    {app.description && <p>{app.description}</p>}
    {at && <p className="app-addresses flex flex-col break-all">{[at.name, at.port].filter(Boolean).map((url) => <a key={url} className="text-link hover:underline" href={url} target="_blank" rel="noopener noreferrer">{url}</a>)}</p>}
    <div className="flex flex-wrap gap-4">
      {runnable && <label className="flex items-center gap-1.5">Enabled<Switch checked={!app.paused} disabled={busy === 'pause'} onCheckedChange={(on) => act('pause', () => agentApi(`apps/${id}/pause`, { paused: !on }))} aria-label="Enabled"/></label>}
      <label className="flex items-center gap-1.5">Notifications<Switch checked={!app.muted} disabled={busy === 'mute'} onCheckedChange={(on) => act('mute', () => agentApi(`apps/${id}/mute`, { muted: !on }))} aria-label="Notifications"/></label>
    </div>
  </section>;
  const tabs = old ? [['runs', 'Runs'], ['code', 'Code']] : [['canvas', 'Canvas'], ['runs', 'Runs'], ['settings', 'Settings'], ['versions', 'Versions']];
  const shown = tabs.some(([v]) => v === tab) ? tab : tabs[0][0];
  const stopped = !old && !app.running;

  return <section className="app-pane flex h-full min-h-0 flex-col" aria-label={app.name}>
    <header className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2">
      {nav}<Workflow className="size-4 text-muted-foreground"/>
      <div className="min-w-40 flex-1"><h2 className="truncate font-semibold">{app.name}</h2>
        <p className="app-status flex items-baseline gap-1.5 text-xs text-muted-foreground"><StatusDot state={status[0]} className="self-center"/>
          <span className="line-clamp-2"><span className="app-status-title font-medium text-foreground">{status[1]}</span>{` · ${status[2]}${next}${runnable ? ` ${sayCron(mainCron)}${mainCron && zone ? `, ${zone}` : ''}.` : ''}`}</span></p></div>
      {!old && <Button size="sm" variant="outline" onClick={() => ask(`Change my Homebot app “${app.name}” (id ${id}). First read it with app_get. What I want changed: `)}><MessageCircle data-icon="inline-start"/>Change with agent</Button>}
      {href && <Button size="sm" variant="outline" className="app-open" nativeButton={false} render={<a href={href} target="_blank" rel="noopener noreferrer"/>}>Open<ExternalLink data-icon="inline-end"/></Button>}
      {runnable && <Button size="sm" disabled={busy === 'run' || missing.length > 0} title={missing.length ? 'Add its secrets first' : undefined}
        onClick={() => act('run', async () => { setChosen(''); setTimeout(() => setNudge((n) => n + 1), 200); await agentApi(`apps/${id}/run`, { parameters: {} }); setNudge((n) => n + 1); })}><Play data-icon="inline-start"/>Run</Button>}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost"/>} aria-label="More"><MoreHorizontal/></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48"><DropdownMenuGroup>
          <DropdownMenuItem variant="destructive" onClick={() => { if (confirm(`Delete ${app.name}? Its code${old ? '' : ' and data are'}${old ? ' is' : ''} moved aside, not erased.`)) act('del', async () => { await agentApi(`apps/${id}/delete`, {}); onClose(); }); }}><Trash2/>Delete app</DropdownMenuItem>
        </DropdownMenuGroup></DropdownMenuContent>
      </DropdownMenu>
    </header>
    <Tabs value={shown} onValueChange={setTab} className="min-h-0 flex-1 gap-0 overflow-auto">
      {(error || old || stopped || missing.length > 0 || failed) && <div className="flex flex-col gap-2 px-3.5 pt-2.5">
        <Problem>{error}</Problem>
        {old && <Alert className="app-not-moved"><AlertTitle>Not moved yet</AlertTitle><AlertDescription>This app still runs the old way, as before. It can be changed once it has been moved to the new platform.</AlertDescription></Alert>}
        {stopped && <Alert className="app-stopped"><AlertTitle>Not running</AlertTitle><AlertDescription>{app.stopped || 'Its container is not running.'}</AlertDescription>
          <AlertAction><Button size="sm" variant="outline" disabled={busy === 'start'} onClick={() => act('start', () => agentApi(`apps/${id}/start`, {}))}>Start</Button></AlertAction></Alert>}
        {missing.length > 0 && <Alert className="app-need"><AlertTitle>Add {missing.length > 1 ? `${missing.length} secrets` : 'a secret'} before it can run</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <span>Keys and passwords belong to this app alone. The agents never see the values.</span>
            {missing.map((name) => <form key={name} className="flex gap-2" onSubmit={(e) => { e.preventDefault(); act('sec', async () => { await agentApi(`apps/${id}/secrets`, { name, value: sec_[name] }); setSec({ ...sec_, [name]: '' }); }); }}>
              <span className="flex w-40 shrink-0 items-center text-sm font-medium">{name}</span>
              <Input aria-label={`Value for ${name}`} type="password" autoComplete="off" value={sec_[name] || ''} onChange={(e) => setSec({ ...sec_, [name]: e.target.value })}/>
              <Button type="submit" variant="outline" disabled={!sec_[name]}>Save</Button></form>)}
          </AlertDescription></Alert>}

        {failed && <Alert variant="destructive" className="app-failed"><AlertTitle>The last run failed</AlertTitle>
          <AlertDescription><span className="line-clamp-3 break-words">{last.run.message || 'No message. The log has the details.'}</span></AlertDescription>
          {!old && <AlertAction><Button size="sm" variant="outline" onClick={() => ask(`My Homebot app “${app.name}” (id ${id}) failed on ${when(last.run.at)} with: ${last.run.message || 'no message'}. Read the run with app_logs, find the cause, fix it, test it with app_test and update the app.`)}><MessageCircle data-icon="inline-start"/>Ask Claude to fix it</Button></AlertAction>}</Alert>}

      </div>}
      <TabsList className="mx-3.5 my-2 shrink-0">{tabs.map(([v, l]) => <TabsTrigger key={v} value={v}>{l}</TabsTrigger>)}</TabsList>

      {!old && <TabsContent value="canvas" className="flex min-h-80 flex-col border-t"><AppCanvas id={id} chosen={chosen} onChoose={setChosen} nudge={nudge} onNews={load}/></TabsContent>}

      <TabsContent value="runs" className="flex-none"><div className="mx-auto flex max-w-3xl flex-col gap-4 p-3.5">
        {old && about}
            {last ? <div className="flex flex-col gap-2"><h3 className="text-sm font-medium">{running ? 'Output so far' : 'What it said last time'}<span className="font-normal text-muted-foreground"> ({when(last.run.at)})</span></h3>
              {last.detail ? <><Steps steps={last.detail.steps}/><Log detail={last.detail}/></> : <Skeleton className="h-24"/>}</div>
              : <p className="text-sm text-muted-foreground">{runnable ? 'Nothing yet. Press Run, and its output shows up here.' : 'Nothing yet. What you do on its page shows up here.'}</p>}
            {past.length > 0 && <div className="flex flex-col gap-1.5"><h3 className="text-sm font-medium">Recent runs<span className="font-normal text-muted-foreground"> ({past.filter((r) => FAILED.has(r.state)).length} of {past.length} failed)</span></h3>
              <RunBars runs={[...past].reverse()} label={`${past.length} recent runs`}/></div>}
        <div>
            {upcoming.length > 0 && <div className="pb-3"><h3 className="pb-1 text-sm font-medium text-muted-foreground">Upcoming</h3><ul>{upcoming.map((r) => <li key={r.id} className="flex items-center gap-2 border-b py-2 text-sm"><StatusDot state="scheduled"/><span className="flex-1">{when(r.at)}</span><span className="text-muted-foreground">Scheduled</span></li>)}</ul></div>}
            <h3 className="pb-1 text-sm font-medium text-muted-foreground">History</h3>
            <ul>{past.map((r) => <Run key={r.id} run={r} url={runUrl(app, id, r.id)} onOpen={old ? onOpen : undefined} onShow={old ? undefined : (run) => { setChosen(run); setTab('canvas'); }}/>)}</ul>{!past.length && <p className="text-sm text-muted-foreground">It has not run yet.</p>}
        </div>
      </div></TabsContent>

      {!old && <TabsContent value="settings" className="flex-none"><div className="mx-auto flex max-w-3xl flex-col gap-6 p-3.5">
            {about}
            {flows.map((flow) => <Schedule key={flow} app={app} flow={flow} title={flows.length > 1 ? `Schedule: ${flow}` : 'Schedule'} busy={busy} act={act}/>)}

            {app.flows && <section className="app-hook flex flex-col gap-2" aria-label="Webhook">
              <label className="flex w-fit items-center gap-2 text-sm font-medium">Webhook<Switch checked={!!app.hook} disabled={busy === 'hook'} onCheckedChange={(on) => act('hook', () => agentApi(`apps/${id}/hook`, { on }))} aria-label="Webhook"/></label>
              <p className="text-sm text-muted-foreground">Another program or device can start this app by sending a POST to its address. Anyone who has the address can start it, so keep it private.</p>
              {app.hook && <div className="flex flex-wrap gap-2"><Input readOnly aria-label="Webhook address" className="min-w-48 flex-1 font-mono text-xs" value={hookUrl} onFocus={(e) => e.target.select()}/>
                <Button variant="outline" onClick={() => navigator.clipboard?.writeText(hookUrl).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}>{copied ? 'Copied' : 'Copy'}</Button>
                <Button variant="outline" disabled={busy === 'hook'} onClick={() => { if (confirm('Make a new address? The old one stops working at once.')) act('hook', () => agentApi(`apps/${id}/hook`, { on: true })); }}>New address</Button></div>}</section>}

            {settings.length > 0 && <section className="flex flex-col gap-3" aria-label="Settings"><h3 className="text-sm font-medium">Settings</h3>
              {settings.map(([group, name, spec]) => <Field key={`${group}.${name}`} id={`${group}-${name}`} name={name} spec={{ ...spec, title: groups > 1 ? `${group}: ${name.replace(/_/g, ' ')}` : undefined }} value={values?.[group]?.[name]} onChange={(v) => setValues({ ...values, [group]: { ...values[group], [name]: v } })}/>)}
              <Button className="w-fit" variant="outline" disabled={busy === 'settings'} onClick={() => act('settings', () => {
                const out = structuredClone(app.settings);
                for (const [group, name, spec] of settings) out[group][name] = coerce(spec, values?.[group]?.[name] ?? out[group][name]);
                return agentApi(`apps/${id}/settings`, { settings: out });
              })}>Save settings</Button></section>}

            <Secrets app={app} act={act}/>
      </div></TabsContent>}

      <TabsContent value={old ? 'code' : 'versions'} className="flex-none"><div className="mx-auto flex max-w-3xl flex-col gap-2 p-3.5">
        {!old && <h3 className="app-version text-sm font-medium">Version {app.version}<span className="font-normal text-muted-foreground"> (running)</span></h3>}
            {old ? <><pre className="app-code overflow-auto rounded-md bg-muted p-3 text-xs">{app.code}</pre>{app.requirements && <pre className="rounded-md bg-muted p-3 text-xs">{app.requirements}</pre>}</>
              : Object.entries(app.files).map(([name, text]) => <div key={name} className="flex flex-col gap-1"><h3 className="font-mono text-xs text-muted-foreground">{name}</h3><pre className="app-code max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs">{text}</pre></div>)}
            <p className="text-xs text-muted-foreground">The agent tests every change before it is applied.</p>
      </div></TabsContent>
    </Tabs>
  </section>;
}
