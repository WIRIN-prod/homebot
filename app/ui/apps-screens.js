'use client';

// Apps: small web apps the agents write. The list sits beside the chats; an app opens in the main pane.
import { sure } from './confirm';
import { appOutput } from '../../lib/app-state';
import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ExternalLink, LayoutDashboard, MessageCircle, MoreHorizontal, Play, Trash2, Workflow } from 'lucide-react';
import { cn } from 'cn';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { AppPage, Charts } from './placeholders';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Problem } from './forms';
import StatusDot from './status-dot';
import AppCanvas from './app-canvas';
import Versions from './app-versions';
import { Access, addresses, MissingSecrets, Schedule, Secrets, SettingsForm, specOf, Webhook } from './app-forms';
import { agentApi, ago } from '../../lib/chat';
import { sayCron } from '../../lib/canvas';
import { APPS, BAD, BAR, FAILED, OK, OVERVIEW, dot, runView, sec, when } from './apps';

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
  const failing = (apps || []).filter((a) => a.last && FAILED.has(a.last.state)).length;
  const steps = data?.steps || { total: 0, failed: 0 };
  return <section className="apps-dashboard flex h-full min-h-0 flex-col" aria-label="Apps dashboard">
    <header className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2">
      {nav}<LayoutDashboard className="size-4 text-muted-foreground"/><h2 className="min-w-0 flex-1 font-semibold">Dashboard</h2>
      <ToggleGroup variant="outline" size="sm" className="max-sm:order-last max-sm:w-full" value={[seconds]} onValueChange={([v]) => v && setSeconds(v)} aria-label="Period">{WINDOWS.map(([v, l]) => <ToggleGroupItem key={v} value={v}>{l}</ToggleGroupItem>)}</ToggleGroup>
    </header>
    <div className="min-h-0 flex-1 overflow-auto p-3.5">
      <Problem>{error}</Problem>
      {!data && !error && <Charts/>}
      {data && <div className="grid items-start gap-3 @container lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card className="flow-runs-card">
          <CardHeader><CardTitle className="flex items-baseline justify-between"><span>Runs</span><span className="text-sm font-normal text-muted-foreground">{runs.length} total</span></CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-3">
            <RunBars runs={runs} label={`${runs.length} runs, ${counts.FAILED} failed`}/>
            <ToggleGroup variant="outline" className="w-full flex-wrap max-sm:grid max-sm:grid-cols-3" value={[current]} onValueChange={([v]) => v && setTab(v)} aria-label="Run state">
              {STATES.map(([key, name, , tone]) => <ToggleGroupItem key={key} value={key} className="state-tab h-auto min-w-24 flex-1 flex-col gap-0.5 py-1.5" aria-label={`${name}: ${counts[key]}`}>
                <span className={cn('h-0.5 w-5 rounded-full', tone)}/><span className="text-base font-semibold tabular-nums">{counts[key]}</span><span className="text-xs text-muted-foreground">{name}</span></ToggleGroupItem>)}
            </ToggleGroup>
            {!groups.length && <p className="py-2 text-sm text-muted-foreground">{apps?.length ? `Nothing ${STATES.find(([k]) => k === current)[1].toLowerCase()} in this period.` : 'No apps yet. Ask Claude, Codex or OpenCode in a chat to build one.'}</p>}
            <ul className="flex flex-col">
              {groups.map((g) => <li key={g.name} className="app-group border-t py-2 first:border-t-0">
                <button type="button" className="flex w-full items-center gap-2 text-left max-md:min-h-11" aria-expanded={open === g.name} onClick={() => setOpen(open === g.name ? '' : g.name)}>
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
              <div className="running-row flex items-center gap-2 text-sm"><StatusDot state={data.apps.running < data.apps.total || failing ? 'failed' : 'finished'}/>
                <span className="flex-1">{data.apps.running < data.apps.total ? `${data.apps.running} of ${data.apps.total}` : data.apps.total} {data.apps.total === 1 ? 'app' : 'apps'} ready{failing > 0 && ` · ${failing} failed ${failing === 1 ? 'its' : 'their'} last run`}</span></div>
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
function Log({ detail }) {
  const [all, setAll] = useState(() => !outputOf(detail) && detail.logs?.length > 0); // nothing of its own: what went wrong is in the rest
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
    <button type="button" className="flex w-full items-center gap-2 text-left text-sm max-md:min-h-11" aria-expanded={open} onClick={() => setOpen(!open)}>
      <StatusDot state={dot(run)} said/><span className="flex-1">{when(run.at)}</span><span className="text-muted-foreground">{run.name}{run.seconds ? `, ${sec(run.seconds)}` : ''}</span>
    </button>
    {open && (detail ? <div className="flex flex-col gap-2 pt-2 pl-4"><Steps steps={detail.steps}/><Log detail={detail}/>
      {onOpen && <Button variant="link" size="sm" className="h-auto w-fit p-0 text-xs" onClick={() => onOpen(runView(run.id))}>Open run</Button>}
      {onShow && <Button variant="link" size="sm" className="h-auto w-fit p-0 text-xs" onClick={() => onShow(run.id)}>Show on canvas</Button>}</div> : <Skeleton className="mt-2 h-12"/>)}
  </li>;
}

// view: the open tab, from the address
export function AppPane({ id, onReload, onClose, onAsk, onOpen, onOpenChat, view, onView, nav }) {
  const [app, setApp] = useState(null);
  const [last, setLast] = useState(null); // the newest finished run, in full
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [chosen, setChosen] = useState(''); // the run on the canvas; '' is the newest
  const [nudge, setNudge] = useState(0);
  const load = useCallback(async () => {
    try {
      const a = await agentApi(`apps/${id}`);
      const newest = a.runs.find((r) => r.state !== 'SCHEDULED');
      const detail = newest ? await agentApi(runUrl(a, id, newest.id)).catch(() => null) : null;
      setApp(a); setLast(newest ? { run: newest, detail } : null); setError(''); // together, so the status never shows before the last run is known
    } catch (e) { setError(e.message); }
  }, [id]);
  useEffect(() => { setApp(null); setLast(null); setChosen(''); load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, [load]);
  const act = async (name, fn) => { setBusy(name); setError(''); try { await fn(); await load(); onReload(); } catch (e) { setError(e.message); } finally { setBusy(''); } };
  if (!app) return error ? <div className="flex flex-col gap-3 p-4">{nav}<Problem onRetry={load} action={<Button size="sm" variant="outline" onClick={() => onOpen(APPS)}>All apps</Button>}>{error}</Problem></div> : <AppPage nav={nav}/>;

  const old = !!app.notMoved; // still on the old platform: it runs as before, and can't be changed until moved
  const upcoming = (old ? app.runs.filter((r) => r.state === 'SCHEDULED') : app.upcoming).slice().sort((a, b) => a.at - b.at);
  const past = app.runs.filter((r) => r.state !== 'SCHEDULED');
  const missing = old ? [] : (app.secrets || []).filter((s) => !app.secretsSet.includes(s));
  const failed = last && FAILED.has(last.run.state);
  const running = last && (last.run.state === 'RUNNING' || last.run.state === 'PENDING');
  const runnable = old || app.flows;
  const flows = old || !app.flows ? [] : [...new Set([app.flowNames?.includes('run') ? 'run' : app.flowNames?.[0] || 'run', ...Object.keys(app.schedules || {})])];
  const [mainCron, zone] = old ? [app.cron, app.timezone] : [app.schedules?.[flows[0]]?.cron, app.schedules?.[flows[0]]?.timezone];
  const groups = Object.keys(app.settings || {}).length;
  const settings = old ? [] : Object.entries(app.settings || {}).flatMap(([group, args]) => Object.entries(args).map(([name, v]) => ({ group, name, spec: specOf(v), label: groups > 1 ? `${group}: ${name.replace(/_/g, ' ')}` : '' })));
  const at = !old && app.ui ? addresses(app) : null;
  const href = at?.port;
  const ask = (text) => onAsk(text);
  const stopped = !old && !app.running && (!app.asleep || !!app.wakeFailed);
  const status = stopped ? ['failed', 'Not running', app.stopped || (app.wakeFailed ? 'It did not start again.' : 'Its container is not running.')]
    : app.paused ? ['', 'Paused', 'It will not run until you turn it on.']
    : app.asleep ? ['', 'Asleep', 'Unused for a while. It starts on the next visit, webhook or scheduled run.']
    : running ? ['running', 'Running now', `Started ${when(last.run.at)}.`]
    : failed ? ['failed', 'Last run failed', `${when(last.run.at)}${last.run.seconds ? `, after ${sec(last.run.seconds)}` : ''}.`]
    : last ? ['finished', 'Last run succeeded', `${when(last.run.at)}${last.run.seconds ? `, took ${sec(last.run.seconds)}` : ''}.`]
    : runnable ? ['', 'Has not run yet', 'Run it now to see what it does.']
    : ['finished', 'Ready', 'Open it to use it.'];
  const next = upcoming[0] && !app.paused ? ` Next: ${when(upcoming[0].at)}.` : '';

  // what it is, where it is, and whether it runs and notifies
  const about = <section className="app-about flex flex-col gap-2 text-sm" aria-label="About this app">
    {app.description && <p>{app.description}</p>}
    {at && <p className="app-addresses flex flex-col break-all">{[at.name, at.port].filter(Boolean).map((url) => <a key={url} className="text-link hover:underline" href={url} target="_blank" rel="noopener noreferrer">{url}</a>)}</p>}
    <div className="flex flex-wrap gap-4">
      {runnable && <label className="flex items-center gap-1.5">Enabled<Switch checked={!app.paused} disabled={busy === 'pause'} onCheckedChange={(on) => act('pause', () => agentApi(`apps/${id}/pause`, { paused: !on }))} aria-label="Enabled"/></label>}
      {old && <label className="flex items-center gap-1.5">Notifications<Switch checked={!app.muted} disabled={busy === 'mute'} onCheckedChange={(on) => act('mute', () => agentApi(`apps/${id}/mute`, { muted: !on }))} aria-label="Notifications"/></label>}
    </div>
  </section>;
  const tabs = old ? [['runs', 'Runs'], ['code', 'Code']] : [['canvas', 'Canvas'], ['runs', 'Runs'], ['settings', 'Settings'], ['versions', 'Versions']];
  const shown = tabs.some(([v]) => v === view) ? view : tabs[0][0];
  const setTab = (v) => onView(v === tabs[0][0] ? '' : v);

  return <section className="app-pane flex h-full min-h-0 flex-col" aria-label={app.name}>
    <header className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2">
      {nav}<Workflow className="size-4 text-muted-foreground"/>
      <div className="min-w-40 flex-1"><h2 className="truncate font-semibold">{app.name}</h2>
        <p className="app-status flex items-baseline gap-1.5 text-xs text-muted-foreground"><StatusDot state={status[0]} className="self-center"/>
          <span className="line-clamp-2"><span className="app-status-title font-medium text-foreground">{status[1]}</span>{` · ${status[2]}${next}${runnable ? ` ${sayCron(mainCron)}${mainCron && zone ? `, ${zone}` : ''}.` : ''}`}</span></p></div>
      {!old && <Button size="sm" variant="outline" onClick={() => ask(`Change my Homebot app “${app.name}” (id ${id}).${failed ? ` Its last run (${last.run.id}) failed.${last.run.message ? appOutput(last.run.message) : ''}` : ''} First read it with app_get, test your change with app_test, then app_update. What I want changed: `)}><MessageCircle data-icon="inline-start"/>Change with agent</Button>}
      {href && <Button size="sm" variant="outline" className="app-open" nativeButton={false} render={<a href={href} target="_blank" rel="noopener noreferrer"/>}>Open<ExternalLink data-icon="inline-end"/></Button>}
      {runnable && missing.length > 0 && <Button size="sm" variant="link" className="app-add-secret max-w-full truncate" onClick={() => document.querySelector('.app-need input')?.focus()}>Add {missing[0]} to run this app</Button>}
      {runnable && <Button size="sm" disabled={busy === 'run' || missing.length > 0} title={missing.length ? 'Add its secrets first' : undefined}
        onClick={() => act('run', async () => { setChosen(''); setTimeout(() => setNudge((n) => n + 1), 200); await agentApi(`apps/${id}/run`, { parameters: {} }); setNudge((n) => n + 1); })}><Play data-icon="inline-start"/>Run</Button>}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost"/>} aria-label="More"><MoreHorizontal/></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48"><DropdownMenuGroup>
          <DropdownMenuItem variant="destructive" onClick={() => sure({ title: `Delete ${app.name}?`, text: `Its code${old ? ' is' : ' and data are'} moved aside, not erased.`, action: 'Delete app', run: () => act('del', async () => { await agentApi(`apps/${id}/delete`, {}); onClose(); }) })}><Trash2/>Delete app</DropdownMenuItem>
        </DropdownMenuGroup></DropdownMenuContent>
      </DropdownMenu>
    </header>
    <Tabs value={shown} onValueChange={setTab} className="min-h-0 flex-1 gap-0 overflow-auto">
      {(error || old || stopped || app.dropped || missing.length > 0 || failed) && <div className="flex flex-col gap-2 px-3.5 pt-2.5">
        <Problem>{error}</Problem>
        {app.dropped && <Alert className="app-dropped"><AlertTitle>Some saved settings were dropped</AlertTitle><AlertDescription>The new version no longer has these, or takes another kind of value: {app.dropped.join(', ')}. Saving its settings clears this note.</AlertDescription></Alert>}
        {old && <Alert className="app-not-moved"><AlertTitle>Not moved yet</AlertTitle><AlertDescription>This app still runs the old way, as before. It can be changed once it has been moved to the new platform.</AlertDescription></Alert>}
        {stopped && <Alert className="app-stopped"><AlertTitle>Not running</AlertTitle><AlertDescription className="whitespace-pre-wrap break-words">{app.stopped || app.wakeFailed || 'Its container is not running.'}</AlertDescription>
          <AlertAction><Button size="sm" variant="outline" disabled={busy === 'start'} onClick={() => act('start', () => agentApi(`apps/${id}/start`, {}))}>Start</Button></AlertAction></Alert>}
        {missing.length > 0 && <Alert className="app-need"><AlertTitle>Add {missing.length > 1 ? `${missing.length} secrets` : 'a secret'} before it can run</AlertTitle>
          <AlertDescription><MissingSecrets app={app} missing={missing} onSaved={async () => { await load(); onReload(); }}/>
          </AlertDescription></Alert>}

        {failed && <Alert variant="destructive" className="app-failed"><AlertTitle>The last run failed</AlertTitle>
          <AlertDescription><span className="line-clamp-3 break-words">{last.run.message || 'No message. The log has the details.'}</span>{missing.length > 0 && <span className="block">It cannot run again until you add {missing.join(' and ')}.</span>}</AlertDescription>
          <AlertAction>{shown !== 'runs' && <Button size="sm" variant="outline" onClick={() => setTab('runs')}>Open the log</Button>}
            {!old && <Button size="sm" variant="outline" onClick={() => ask(`My Homebot app “${app.name}” (id ${id}) failed on ${when(last.run.at)}.${last.run.message ? appOutput(last.run.message) : ' '}Read the run with app_logs, find the cause, fix it, test it with app_test and update the app.`)}><MessageCircle data-icon="inline-start"/>Ask Claude to fix it</Button>}</AlertAction></Alert>}

      </div>}
      <TabsList className="mx-3.5 my-2 max-w-[calc(100%-1.75rem)] shrink-0 justify-start overflow-x-auto">{tabs.map(([v, l]) => <TabsTrigger key={v} value={v}>{l}</TabsTrigger>)}</TabsList>

      {!old && <TabsContent value="canvas" className="flex min-h-80 flex-col border-t"><AppCanvas app={app} chosen={chosen} onChoose={setChosen} nudge={nudge} onNews={load} onSaved={async () => { await load(); onReload(); }} onAsk={onAsk}/></TabsContent>}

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

            {app.flows && <Webhook app={app} busy={busy} act={act}/>}

            {settings.length > 0 && <SettingsForm app={app} items={settings} busy={busy} act={act}/>}

            <Secrets app={app} act={act}/>

            <Access key={app.id} app={app} busy={busy} act={act}/>
      </div></TabsContent>}

      <TabsContent value={old ? 'code' : 'versions'} className="flex-none"><div className="mx-auto flex max-w-3xl flex-col gap-2 p-3.5">
        {!old && <><h3 className="app-version text-sm font-medium">Version {app.version}<span className="font-normal text-muted-foreground"> (running)</span></h3>
          <Versions app={app} busy={busy} act={act} onOpenChat={onOpenChat}/><h3 className="pt-3 text-sm font-medium">Code of version {app.version}</h3></>}
            {old ? <><pre className="app-code overflow-auto rounded-md bg-muted p-3 text-xs">{app.code}</pre>{app.requirements && <pre className="rounded-md bg-muted p-3 text-xs">{app.requirements}</pre>}</>
              : Object.entries(app.files).map(([name, text]) => <div key={name} className="flex flex-col gap-1"><h3 className="font-mono text-xs text-muted-foreground">{name}</h3><pre className="app-code max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs">{text}</pre></div>)}
            <p className="text-xs text-muted-foreground">The agent tests every change before it is applied.</p>
      </div></TabsContent>
    </Tabs>
  </section>;
}
