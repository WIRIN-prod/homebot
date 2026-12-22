'use client';

// Apps: small programs the agents write. The list sits beside the chats; an app opens in the main pane.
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
import { agentApi, ago } from '../../lib/chat';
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
            {!groups.length && <p className="py-2 text-sm text-muted-foreground">{apps?.length ? `Nothing ${STATES.find(([k]) => k === current)[1].toLowerCase()} in this period.` : 'No apps yet. Ask Claude, Codex or OpenCode in a chat to build one.'}</p>}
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


// what the app printed: its own lines, without Prefect's bookkeeping
const NOISE = /^(Beginning flow run|Finished in state|View at)/;
const outputOf = (detail) => (detail?.logs || []).filter((l) => l.logger === 'prefect.flow_runs' && !NOISE.test(l.message)).map((l) => l.message).join('\n');

// "0 10,15 * * *" as words; anything it cannot read stays as the cron
export function sayCron(cron) {
  if (!cron) return 'Manual only';
  const [min, hour, dom, mon, dow] = cron.trim().split(/\s+/);
  const every = /^\*\/(\d+)$/.exec(min);
  if (every && hour === '*' && dom === '*' && mon === '*' && dow === '*') return `Every ${every[1]} minutes`;
  if (/^\d+$/.test(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*') return min === '0' ? 'Every hour' : `Every hour at :${min.padStart(2, '0')}`;
  if (/^\d+$/.test(min) && /^\d+(,\d+)*$/.test(hour || '') && dom === '*' && mon === '*' && ['*', '1-5'].includes(dow)) {
    const times = hour.split(',').map((h) => `${h.padStart(2, '0')}:${min.padStart(2, '0')}`);
    return `${dow === '*' ? 'Every day' : 'Weekdays'} at ${times.length > 1 ? `${times.slice(0, -1).join(', ')} and ${times.at(-1)}` : times[0]}`;
  }
  return cron;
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

function Run({ run, onOpen }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState(null);
  useEffect(() => { if (open) agentApi(`apps/runs/${run.id}`).then(setDetail, () => setDetail({ steps: [], logs: [] })); }, [open, run.id]);
  return <li className="app-run border-b py-2">
    <button type="button" className="flex w-full items-center gap-2 text-left text-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
      <StatusDot state={dot(run)}/><span className="flex-1">{when(run.at)}</span><span className="text-muted-foreground">{run.name}{run.seconds ? `, ${sec(run.seconds)}` : ''}</span>
    </button>
    {open && (detail ? <div className="flex flex-col gap-2 pt-2 pl-4"><Steps steps={detail.steps}/><Log detail={detail}/>
      {onOpen && <Button variant="link" size="sm" className="h-auto w-fit p-0 text-xs" onClick={() => onOpen(runView(run.id))}>Open run</Button>}</div> : <Skeleton className="mt-2 h-12"/>)}
  </li>;
}

// one field of the app's settings, by the type it declares
function Field({ name, spec, value, onChange }) {
  const label = spec.title || name.replace(/_/g, ' ');
  const id = `app-setting-${name}`;
  if (spec.type === 'boolean') return <div className="flex items-center justify-between gap-3"><label htmlFor={id} className="text-sm">{label}</label><Switch id={id} checked={!!value} onCheckedChange={onChange}/></div>;
  const numeric = spec.type === 'integer' || spec.type === 'number';
  const structured = !numeric && spec.type !== 'string';
  return <div className="flex flex-col gap-1.5"><label htmlFor={id} className="text-sm">{label}</label>
    {structured ? <Textarea id={id} className="font-mono text-xs" rows={3} value={typeof value === 'string' ? value : JSON.stringify(value ?? null)} onChange={(e) => onChange(e.target.value)}/>
      : <Input id={id} type={numeric ? 'number' : 'text'} value={value ?? ''} onChange={(e) => onChange(e.target.value)}/>}</div>;
}
const coerce = (spec, v) => (spec.type === 'integer' ? Math.trunc(Number(v)) : spec.type === 'number' ? Number(v) : spec.type === 'boolean' || spec.type === 'string' ? v : (() => { try { return JSON.parse(v); } catch { return v; } })());

// the stored secrets every app can use; act(name, fn) runs a change, then reloads
export function Secrets({ secrets, used = [], act }) {
  const [sec_, setSec] = useState({});
  return <section className="flex flex-col gap-2" aria-label="Secrets"><h3 className="text-sm font-medium">Secrets</h3>
    <ul>{secrets.map((s) => <li key={s} className="flex items-center gap-2 py-1 text-sm"><span className="flex-1">{s}{used.includes(s) && <Badge variant="secondary" className="ml-2">used here</Badge>}</span>
      <Button variant="ghost" size="icon-sm" aria-label={`Remove ${s}`} onClick={() => act('sec', () => agentApi('apps/secrets', { remove: true, name: s }))}><Trash2/></Button></li>)}</ul>
    {!secrets.length && <p className="text-sm text-muted-foreground">None stored yet.</p>}
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); act('sec', async () => { await agentApi('apps/secrets', { name: sec_.name, value: sec_.value }); setSec({}); }); }}>
      <Input aria-label="Secret name" placeholder="name" value={sec_.name || ''} onChange={(e) => setSec({ ...sec_, name: e.target.value })}/>
      <Input aria-label="Secret value" type="password" autoComplete="off" placeholder="value" value={sec_.value || ''} onChange={(e) => setSec({ ...sec_, value: e.target.value })}/>
      <Button type="submit" variant="outline" disabled={!sec_.name || !sec_.value}><Plus data-icon="inline-start"/>Add</Button></form></section>;
}

export function AppPane({ id, secrets, onReload, onClose, onAsk, onOpen, nav }) {
  const [app, setApp] = useState(null);
  const [last, setLast] = useState(null); // the newest finished run, in full
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [cron, setCron] = useState(null);
  const [values, setValues] = useState(null);
  const [sec_, setSec] = useState({});
  const [tab, setTab] = useState('overview');
  const [copied, setCopied] = useState(false);
  const load = useCallback(async () => {
    try {
      const a = await agentApi(`apps/${id}`);
      const newest = a.runs.find((r) => r.state !== 'SCHEDULED');
      const detail = newest ? await agentApi(`apps/runs/${newest.id}`).catch(() => null) : null;
      setApp(a); setLast(newest ? { run: newest, detail } : null); setError(''); // together, so the status never shows before the last run is known
      setCron((c) => c ?? a.cron ?? '');
      setValues((v) => v ?? Object.fromEntries(Object.keys(a.parameterSchema || {}).map((k) => [k, a.parameters?.[k] ?? a.parameterSchema[k].default ?? ''])));
    } catch (e) { setError(e.message); }
  }, [id]);
  useEffect(() => { setApp(null); setLast(null); setCron(null); setValues(null); setTab('overview'); load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, [load]);
  const act = async (name, fn) => { setBusy(name); setError(''); try { await fn(); await load(); onReload(); } catch (e) { setError(e.message); } finally { setBusy(''); } };
  if (!app) return <div className="flex flex-col gap-3 p-4">{nav}<Problem>{error}</Problem>{!error && <Skeleton className="h-24"/>}</div>;

  const upcoming = app.runs.filter((r) => r.state === 'SCHEDULED').sort((a, b) => a.at - b.at);
  const past = app.runs.filter((r) => r.state !== 'SCHEDULED');
  const missing = (app.secrets || []).filter((s) => !secrets.includes(s));
  const failed = last && FAILED.has(last.run.state);
  const running = last && (last.run.state === 'RUNNING' || last.run.state === 'PENDING');
  const schema = app.parameterSchema || {};
  const hookUrl = app.hook ? `${window.location.origin}/hooks/${id}/${app.hook}` : '';
  const ask = (text) => onAsk(text);
  const status = app.paused ? ['', 'Paused', 'It will not run until you turn it on.']
    : running ? ['running', 'Running now', `Started ${when(last.run.at)}.`]
    : failed ? ['failed', 'Last run failed', `${when(last.run.at)}${last.run.seconds ? `, after ${sec(last.run.seconds)}` : ''}.`]
    : last ? ['finished', 'Last run succeeded', `${when(last.run.at)}${last.run.seconds ? `, took ${sec(last.run.seconds)}` : ''}.`]
    : ['', 'Has not run yet', 'Run it now to see what it does.'];
  const next = upcoming[0] && !app.paused ? ` Next: ${when(upcoming[0].at)}.` : '';

  return <section className="app-pane flex h-full min-h-0 flex-col" aria-label={app.name}>
    <header className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2">
      {nav}<Workflow className="size-4 text-muted-foreground"/><h2 className="min-w-0 flex-1 truncate font-semibold">{app.name}</h2>
      <Button size="sm" variant="outline" onClick={() => ask(`Change my Homebot app “${app.name}” (id ${id}). First read it with app_get. What I want changed: `)}><MessageCircle data-icon="inline-start"/>Change with agent</Button>
      {app.ui && <Button size="sm" variant="outline" className="app-open" nativeButton={false} render={<a href={`/apps/${id}/`} target="_blank" rel="noopener noreferrer"/>}>Open<ExternalLink data-icon="inline-end"/></Button>}
      <Button size="sm" disabled={busy === 'run' || missing.length > 0} title={missing.length ? 'Add its secrets first' : undefined} onClick={() => act('run', () => agentApi(`apps/${id}/run`, { parameters: {} }))}><Play data-icon="inline-start"/>Run now</Button>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost"/>} aria-label="More"><MoreHorizontal/></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48"><DropdownMenuGroup>
          <DropdownMenuItem render={<a href={`/prefect/v2/deployments/deployment/${app.deployment}`} target="_blank" rel="noreferrer"/>}><ExternalLink/>Open in Prefect</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => { if (confirm(`Delete ${app.name}? Its code is moved aside, not erased.`)) act('del', async () => { await agentApi(`apps/${id}/delete`, {}); onClose(); }); }}><Trash2/>Delete app</DropdownMenuItem>
        </DropdownMenuGroup></DropdownMenuContent>
      </DropdownMenu>
    </header>
    <div className="min-h-0 flex-1 overflow-auto p-3.5">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <Problem>{error}</Problem>
        <div className="app-status flex items-start gap-3">
          <StatusDot state={status[0]} className="mt-2.5 size-3"/>
          <div className="min-w-0 flex-1"><p className="app-status-title text-xl font-semibold">{status[1]}</p>
            <p className="text-sm text-muted-foreground">{status[2]}{next} {sayCron(app.cron)}{app.cron && app.timezone ? `, ${app.timezone}` : ''}.</p>
            {app.description && <p className="pt-1 text-sm">{app.description}</p>}</div>
          <div className="flex shrink-0 flex-col items-end gap-2 pt-1 text-sm">
          <label className="flex items-center gap-1.5">Enabled<Switch checked={!app.paused} disabled={busy === 'pause'} onCheckedChange={(on) => act('pause', () => agentApi(`apps/${id}/pause`, { paused: !on }))} aria-label="Enabled"/></label>
          <label className="flex items-center gap-1.5">Notifications<Switch checked={!app.muted} disabled={busy === 'mute'} onCheckedChange={(on) => act('mute', () => agentApi(`apps/${id}/mute`, { muted: !on }))} aria-label="Notifications"/></label>
          </div>
        </div>

        {missing.length > 0 && <Alert className="app-need"><AlertTitle>Add {missing.length > 1 ? `${missing.length} secrets` : 'a secret'} before it can run</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <span>Keys and passwords are stored in Prefect. The agents never see the values.</span>
            {missing.map((name) => <form key={name} className="flex gap-2" onSubmit={(e) => { e.preventDefault(); act('sec', async () => { await agentApi('apps/secrets', { name, value: sec_[name] }); setSec({ ...sec_, [name]: '' }); }); }}>
              <span className="flex w-40 shrink-0 items-center text-sm font-medium">{name}</span>
              <Input aria-label={`Value for ${name}`} type="password" autoComplete="off" value={sec_[name] || ''} onChange={(e) => setSec({ ...sec_, [name]: e.target.value })}/>
              <Button type="submit" variant="outline" disabled={!sec_[name]}>Save</Button></form>)}
          </AlertDescription></Alert>}

        {failed && <Alert variant="destructive" className="app-failed"><AlertTitle>The last run failed</AlertTitle>
          <AlertDescription><span className="line-clamp-3 break-words">{last.run.message || 'No message. The log has the details.'}</span></AlertDescription>
          <AlertAction><Button size="sm" variant="outline" onClick={() => ask(`My Homebot app “${app.name}” (id ${id}) failed on ${when(last.run.at)} with: ${last.run.message || 'no message'}. Read the run with app_logs, find the cause, fix it, test it with app_test and update the app.`)}><MessageCircle data-icon="inline-start"/>Ask Claude to fix it</Button></AlertAction></Alert>}

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList><TabsTrigger value="overview">Overview</TabsTrigger><TabsTrigger value="runs">Runs</TabsTrigger><TabsTrigger value="settings">Settings</TabsTrigger><TabsTrigger value="code">Code</TabsTrigger></TabsList>

          <TabsContent value="overview" className="flex flex-col gap-4 pt-3">
            {last ? <div className="flex flex-col gap-2"><h3 className="text-sm font-medium">{running ? 'Output so far' : 'What it said last time'}<span className="font-normal text-muted-foreground"> ({when(last.run.at)})</span></h3>
              {last.detail ? <><Steps steps={last.detail.steps}/><Log detail={last.detail}/></> : <Skeleton className="h-24"/>}</div>
              : <p className="text-sm text-muted-foreground">Nothing yet. Press Run now, and its output shows up here.</p>}
            {past.length > 0 && <div className="flex flex-col gap-1.5"><h3 className="text-sm font-medium">Recent runs<span className="font-normal text-muted-foreground"> ({past.filter((r) => FAILED.has(r.state)).length} of {past.length} failed)</span></h3>
              <RunBars runs={[...past].reverse()} label={`${past.length} recent runs`}/></div>}
            {upcoming.length > 0 && !app.paused && <div><h3 className="pb-1 text-sm font-medium">Coming up</h3><ul>{upcoming.slice(0, 3).map((r) => <li key={r.id} className="flex items-center gap-2 border-b py-2 text-sm"><StatusDot state="scheduled"/><span>{when(r.at)}</span></li>)}</ul></div>}
          </TabsContent>

          <TabsContent value="runs" className="pt-3">
            {upcoming.length > 0 && <div className="pb-3"><h3 className="pb-1 text-sm font-medium text-muted-foreground">Upcoming</h3><ul>{upcoming.map((r) => <li key={r.id} className="flex items-center gap-2 border-b py-2 text-sm"><StatusDot state="scheduled"/><span className="flex-1">{when(r.at)}</span><span className="text-muted-foreground">Scheduled</span></li>)}</ul></div>}
            <h3 className="pb-1 text-sm font-medium text-muted-foreground">History</h3>
            <ul>{past.map((r) => <Run key={r.id} run={r} onOpen={onOpen}/>)}</ul>{!past.length && <p className="text-sm text-muted-foreground">It has not run yet.</p>}
          </TabsContent>

          <TabsContent value="settings" className="flex flex-col gap-6 pt-3">
            <section className="flex flex-col gap-2" aria-label="Schedule"><h3 className="text-sm font-medium">Schedule</h3>
              <p className="text-sm text-muted-foreground">{sayCron(cron ?? app.cron)}{(cron ?? app.cron) && app.timezone ? `, ${app.timezone}` : ''}</p>
              <ToggleGroup variant="outline" size="sm" className="flex-wrap" value={[cron ?? '']} onValueChange={([v]) => v !== undefined && setCron(v)} aria-label="Schedule presets">{PRESETS.map(([c, l]) => <ToggleGroupItem key={l} value={c}>{l}</ToggleGroupItem>)}</ToggleGroup>
              <div className="flex gap-2"><Input aria-label="Cron" value={cron ?? ''} onChange={(e) => setCron(e.target.value)} placeholder="0 9 * * *  (empty for manual only)"/>
                <Button variant="outline" disabled={busy === 'sched' || (cron ?? '') === (app.cron || '')} onClick={() => act('sched', () => agentApi(`apps/${id}/schedule`, { cron: cron ?? '', timezone: app.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone }))}>Save schedule</Button></div></section>

            <section className="app-hook flex flex-col gap-2" aria-label="Webhook">
              <label className="flex w-fit items-center gap-2 text-sm font-medium">Webhook<Switch checked={!!app.hook} disabled={busy === 'hook'} onCheckedChange={(on) => act('hook', () => agentApi(`apps/${id}/hook`, { on }))} aria-label="Webhook"/></label>
              <p className="text-sm text-muted-foreground">Another program or device can start this app by sending a POST to its address. Anyone who has the address can start it, so keep it private.</p>
              {app.hook && <div className="flex flex-wrap gap-2"><Input readOnly aria-label="Webhook address" className="min-w-48 flex-1 font-mono text-xs" value={hookUrl} onFocus={(e) => e.target.select()}/>
                <Button variant="outline" onClick={() => navigator.clipboard?.writeText(hookUrl).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}>{copied ? 'Copied' : 'Copy'}</Button>
                <Button variant="outline" disabled={busy === 'hook'} onClick={() => { if (confirm('Make a new address? The old one stops working at once.')) act('hook', () => agentApi(`apps/${id}/hook`, { on: true })); }}>New address</Button></div>}</section>

            {Object.keys(schema).length > 0 && <section className="flex flex-col gap-3" aria-label="Settings"><h3 className="text-sm font-medium">Settings</h3>
              <p className="text-xs text-muted-foreground">Scheduled runs and Run now both start from these.</p>
              {Object.entries(schema).map(([name, spec]) => <Field key={name} name={name} spec={spec} value={values?.[name]} onChange={(v) => setValues({ ...values, [name]: v })}/>)}
              <Button className="w-fit" variant="outline" disabled={busy === 'settings'} onClick={() => act('settings', () => agentApi(`apps/${id}/settings`, { parameters: Object.fromEntries(Object.entries(schema).map(([k, spec]) => [k, coerce(spec, values[k])])) }))}>Save settings</Button></section>}

            <Secrets secrets={secrets} used={app.secrets || []} act={act}/>
          </TabsContent>

          <TabsContent value="code" className="flex flex-col gap-2 pt-3">
            <pre className="app-code overflow-auto rounded-md bg-muted p-3 text-xs">{app.code}</pre>{app.requirements && <pre className="rounded-md bg-muted p-3 text-xs">{app.requirements}</pre>}
            <p className="text-xs text-muted-foreground">The agent tests every change before it is applied.</p>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  </section>;
}
