'use client';

// Every Prefect workflow, laid out like Prefect's own UI: Runs (scatter + run cards), Flows (table) and one run (logs, task runs, parameters).
import { useCallback, useEffect, useState } from 'react';
import { Ban, Check, ChevronRight, CircleDashed, Clock, ExternalLink, ListTree, Loader, Search, SlidersHorizontal, Workflow, X } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Problem } from './forms';
import { useKept } from './keep';
import { agentApi, ago } from '../../lib/chat';
import { FLOWS, RUNS, runView, sec, when } from './apps';

const flowRuns = (id) => `_runs.${id}`;

// Prefect's state colors, mapped onto the theme's tokens
const LOOK = {
  COMPLETED: ['text-success', 'bg-success', Check], FAILED: ['text-destructive', 'bg-destructive', X], CRASHED: ['text-destructive', 'bg-destructive', X],
  RUNNING: ['text-sidebar-primary', 'bg-sidebar-primary', Loader], PENDING: ['text-muted-foreground', 'bg-muted-foreground', CircleDashed],
  SCHEDULED: ['text-warning', 'bg-warning', Clock], CANCELLED: ['text-muted-foreground', 'bg-muted-foreground', Ban], CANCELLING: ['text-muted-foreground', 'bg-muted-foreground', Ban],
};
const look = (state) => LOOK[state] || ['text-muted-foreground', 'bg-muted-foreground', CircleDashed];
const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : 'Unknown');
const stamp = (t) => (t ? new Date(t).toLocaleString([], { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');

export function StateBadge({ state, name, className }) {
  const [text, , Icon] = look(state);
  return <span className={cn('state-badge inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-xs tabular-nums font-medium', text, className)} style={{ background: 'color-mix(in oklab, currentColor 14%, transparent)' }}>
    <Icon aria-hidden="true" className={cn('size-3', state === 'RUNNING' && 'animate-spin motion-reduce:animate-none')}/>{name || title(state)}</span>;
}

const Meta = ({ icon: Icon, children, mono }) => <span className={cn('inline-flex items-center gap-1 text-xs text-muted-foreground', mono && 'font-mono')}><Icon aria-hidden="true" className="size-3.5"/>{children}</span>;
const Header = ({ nav, children, right }) => <header className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2">{nav}{children}<span className="flex-1"/>{right}</header>;
const WINDOWS = [['86400', 'Past day'], ['604800', 'Past week'], ['2592000', 'Past month']];
const FILTERS = [['all', 'All'], ['COMPLETED', 'Completed'], ['FAILED', 'Failed'], ['RUNNING', 'Running'], ['CANCELLED', 'Cancelled']];
const matches = (filter, r) => filter === 'all' || r.state === filter || (filter === 'FAILED' && r.state === 'CRASHED') || (filter === 'RUNNING' && r.state === 'PENDING') || (filter === 'CANCELLED' && r.state === 'CANCELLING');

// each dot is one run: when it started (across) and how long it took (up), like Prefect's runs chart
function Scatter({ runs, seconds, onOpen }) {
  const end = Date.now(); const start = end - seconds * 1000;
  const top = Math.max(4, ...runs.map((r) => r.seconds || 0)) * 1.1;
  const ticks = Array.from({ length: 6 }, (_, i) => start + ((i + 0.5) * seconds * 1000) / 6);
  const x = (t) => `${Math.min(100, Math.max(0, ((t - start) / (end - start)) * 100))}%`;
  return <div className="runs-chart rounded-xl border bg-card p-4 shadow-xs">
    <div className="flex gap-2">
      <div aria-hidden="true" className="flex h-44 w-8 shrink-0 flex-col justify-between text-right text-xs text-muted-foreground">{[4, 3, 2, 1, 0].map((i) => <span key={i}>{sec(Math.round((top * i) / 4))}</span>)}</div>
      <div className="relative h-44 flex-1 border-b border-l">
        {[1, 2, 3].map((i) => <span key={i} aria-hidden="true" className="absolute inset-x-0 border-t border-dashed border-border/70" style={{ top: `${i * 25}%` }}/>)}
        {runs.map((r) => <button key={r.id} type="button" onClick={() => onOpen(runView(r.id))} aria-label={`${r.flowName} / ${r.run}: ${title(r.state)}, ${stamp(r.at)}, ${sec(r.seconds || 0)}`} title={`${r.flowName} / ${r.run} · ${sec(r.seconds || 0)}`}
          className={cn('run-dot absolute size-3 -translate-x-1/2 translate-y-1/2 rounded-full opacity-75 ring-background transition-transform hover:scale-150 hover:opacity-100 focus-visible:scale-150 focus-visible:opacity-100 focus-visible:shadow-(--glow)', look(r.state)[1])}
          style={{ left: x(r.at), bottom: `${((r.seconds || 0) / top) * 100}%` }}/>)}
      </div>
    </div>
    <div aria-hidden="true" className="relative ml-10 h-5 text-xs text-muted-foreground">{ticks.map((t) => <span key={t} className="absolute -translate-x-1/2 pt-1 whitespace-nowrap" style={{ left: x(t) }}>
      {seconds > 86400 ? new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' }) : new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>)}</div>
  </div>;
}

function RunCard({ run, onOpen }) {
  return <li className={cn('run-card relative overflow-hidden rounded-xl border bg-card py-3 pr-4 pl-5 shadow-xs hover:bg-accent/50')}>
    <span aria-hidden="true" className={cn('absolute inset-y-0 left-0 w-1', look(run.state)[1])}/>
    {/* the whole card is the link */}
    <p className="flex min-w-0 items-baseline gap-2 text-sm"><button type="button" className="run-name truncate font-semibold text-link after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:rounded-xl focus-visible:after:ring-3 focus-visible:after:ring-ring focus-visible:after:ring-inset" onClick={() => onOpen(runView(run.id))}>{run.deployment || run.flowName}</button>
      <span className="truncate text-xs text-muted-foreground">{run.run}</span></p>
    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1"><StateBadge state={run.state} name={run.name}/>
      <Meta icon={Clock} mono>{stamp(run.at)}</Meta><Meta icon={SlidersHorizontal}>{run.params} {run.params === 1 ? 'setting' : 'settings'}</Meta>
      <Meta icon={Loader}>{sec(run.seconds || 0)}</Meta><Meta icon={ListTree}>{run.tasks} {run.tasks === 1 ? 'step' : 'steps'}</Meta></div>
  </li>;
}

export function RunsView({ flow = '', flows, onOpen, nav }) {
  const [seconds, setSeconds] = useKept(`runs-period:${flow}`, '604800');
  const [filter, setFilter] = useKept(`runs-state:${flow}`, 'all');
  const [q, setQ] = useKept(`runs-search:${flow}`, '');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => agentApi(`apps/runs?seconds=${seconds}${flow ? `&flow=${flow}` : ''}`).then((d) => { setData(d); setError(''); }, (e) => setError(e.message)), [seconds, flow]);
  useEffect(() => { setData(null); load(); const t = setInterval(load, 15_000); return () => clearInterval(t); }, [load]);
  const runs = (data?.runs || []).filter((r) => matches(filter, r) && (!q || `${r.deployment} ${r.flowName} ${r.run}`.toLowerCase().includes(q.toLowerCase())));
  const flowName = flow && (data?.runs?.[0]?.flowName || flows?.find((f) => f.id === flow)?.name);
  return <section className="runs-view flex h-full min-h-0 flex-col" aria-label="Runs">
    <Header nav={nav} right={<Button size="icon-sm" variant="ghost" aria-label="Open Prefect" title="Open Prefect" render={<a href="/prefect/v2/runs" target="_blank" rel="noreferrer"/>}><ExternalLink/></Button>}>
      <h1 className="flex min-w-0 items-center gap-1.5 font-semibold">{flow ? <><button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => onOpen(RUNS)}>Runs</button><ChevronRight aria-hidden="true" className="size-4 text-muted-foreground"/><span className="truncate">{flowName || 'App'}</span></> : 'Runs'}</h1>
    </Header>
    <div className="min-h-0 flex-1 overflow-auto p-3.5">
      <div className="mx-auto flex max-w-5xl flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <ToggleGroup variant="outline" size="sm" value={[seconds]} onValueChange={([v]) => v && setSeconds(v)} aria-label="Period">{WINDOWS.map(([v, l]) => <ToggleGroupItem key={v} value={v}>{l}</ToggleGroupItem>)}</ToggleGroup>
          <ToggleGroup variant="outline" size="sm" className="flex-wrap sm:ml-auto" value={[filter]} onValueChange={([v]) => v && setFilter(v)} aria-label="State">{FILTERS.map(([v, l]) => <ToggleGroupItem key={v} value={v}>{l}</ToggleGroupItem>)}</ToggleGroup>
        </div>
        <Problem>{error}</Problem>
        {!data && !error ? <Skeleton className="h-52"/> : data && <Scatter runs={runs} seconds={Number(seconds)} onOpen={onOpen}/>}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <p className="flex-1 text-sm text-muted-foreground"><span className="font-medium text-foreground tabular-nums">{runs.length}</span> {runs.length === 1 ? 'run' : 'runs'}</p>
          <label className="relative w-64 max-sm:w-full"><Search aria-hidden="true" className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"/>
            <Input aria-label="Search runs" placeholder="Search runs" className="pl-8" value={q} onChange={(e) => setQ(e.target.value)}/></label>
        </div>
        {data && !runs.length && <p className="py-6 text-center text-sm text-muted-foreground">No runs match. Try a longer period or another state.</p>}
        <ul className="flex flex-col gap-2">{runs.map((r) => <RunCard key={r.id} run={r} onOpen={onOpen}/>)}</ul>
      </div>
    </div>
  </section>;
}

function Activity({ runs }) {
  const top = Math.max(1, ...runs.map((r) => r.seconds || 0));
  return <span role="img" aria-label={`${runs.length} recent runs, ${runs.filter((r) => r.state === 'FAILED' || r.state === 'CRASHED').length} failed`} className="flow-activity flex h-5 items-end gap-0.5">
    {Array.from({ length: 20 - runs.length }, (_, i) => <span key={`e${i}`} className="size-1 rounded-full bg-muted"/>)}
    {runs.map((r) => <span key={r.id} className={cn('w-1 rounded-full', look(r.state)[1])} style={{ height: `${Math.max(4, ((r.seconds || 0) / top) * 20)}px` }}/>)}</span>;
}

export function FlowsView({ onOpen, nav }) {
  const [flows, setFlows] = useState(null);
  const [error, setError] = useState('');
  const [q, setQ] = useKept('flows-search', '');
  useEffect(() => { const load = () => agentApi('apps/flows').then((d) => { setFlows(d.flows); setError(''); }, (e) => setError(e.message)); load(); const t = setInterval(load, 15_000); return () => clearInterval(t); }, []);
  const called = (f) => (f.deployments.length === 1 ? f.deployments[0].name : f.name); // its app's name, where it has one
  const shown = (flows || []).filter((f) => !q || `${called(f)} ${f.name}`.toLowerCase().includes(q.toLowerCase()));
  const RunLink = ({ run }) => run ? <button type="button" className="relative z-10 inline-flex max-w-full min-w-0 items-center gap-1 text-link hover:underline max-md:min-h-11" onClick={() => onOpen(runView(run.id))}>
    {(() => { const [text, , Icon] = look(run.state); return <Icon aria-label={title(run.state)} className={cn('size-3.5 shrink-0', text)}/>; })()}<span className="truncate" title={run.run}>{run.at ? when(run.at) : run.run}</span></button> : <span className="text-muted-foreground">None</span>;
  return <section className="flows-view flex h-full min-h-0 flex-col" aria-label="Schedule">
    <Header nav={nav} right={<Button size="icon-sm" variant="ghost" aria-label="Open Prefect" title="Open Prefect" render={<a href="/prefect/v2/flows" target="_blank" rel="noreferrer"/>}><ExternalLink/></Button>}><h2 className="font-semibold">Schedule</h2></Header>
    <div className="min-h-0 flex-1 overflow-auto p-3.5">
      <div className="mx-auto flex max-w-5xl flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2"><p className="flex-1 text-sm text-muted-foreground"><span className="font-medium text-foreground tabular-nums">{shown.length}</span> scheduled or run so far</p>
          <label className="relative w-64 max-sm:w-full"><Search aria-hidden="true" className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"/><Input aria-label="Search the schedule" placeholder="Search by name" className="pl-8" value={q} onChange={(e) => setQ(e.target.value)}/></label></div>
        <Problem>{error}</Problem>
        {!flows && !error && <Skeleton className="h-40"/>}
        {flows && <div className="overflow-x-auto rounded-lg border">
          <table className="flows-table w-full text-sm">
            <thead className="border-b text-left text-muted-foreground"><tr>{['Name', 'Last run', 'Next run', 'App', 'Recent runs'].map((h, i) => <th key={h} scope="col" className={cn('px-3 py-2 font-medium', (i === 2 || i === 3) && 'max-sm:hidden')}>{h}</th>)}</tr></thead>
            <tbody>{shown.map((f) => <tr key={f.id} className="flow-row relative border-b last:border-b-0 hover:bg-muted/40">
              <td className="px-3 py-2"><button type="button" className="text-left font-semibold text-link after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:ring-3 focus-visible:after:ring-ring focus-visible:after:ring-inset" onClick={() => onOpen(flowRuns(f.id))}>{called(f)}</button>
                <span className="block text-xs text-muted-foreground">Created {new Date(f.created).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}</span></td>
              <td className="max-w-40 px-3 py-2"><RunLink run={f.last}/></td>
              <td className="max-w-40 px-3 py-2 max-sm:hidden">{f.next ? <span className="inline-flex items-center gap-1"><Clock aria-hidden="true" className="size-3.5 text-warning"/>{ago(Date.now(), f.next.at) === 'now' ? 'now' : `in ${ago(Date.now(), f.next.at)}`}</span> : <span className="text-muted-foreground">None</span>}</td>
              <td className="px-3 py-2 max-sm:hidden">{f.deployments.length ? f.deployments.map((d) => d.app ? <button key={d.id} type="button" className="relative z-10 mr-2 inline-flex items-center gap-1 text-link hover:underline max-md:min-h-11" onClick={() => onOpen(d.app)}><Workflow aria-hidden="true" className="size-3.5"/>{d.name}</button>
                : <span key={d.id} className="mr-2">{d.name}</span>) : <span className="text-muted-foreground">None</span>}</td>
              <td className="px-3 py-2"><Activity runs={f.activity}/></td></tr>)}</tbody>
          </table></div>}
        {flows && !flows.length && <p className="py-6 text-center text-sm text-muted-foreground">Nothing is scheduled and nothing has run yet. Ask Claude, Codex or OpenCode in a chat to build an app.</p>}
      </div>
    </div>
  </section>;
}

const LEVELS = { 10: ['DEBUG', 'bg-muted text-muted-foreground'], 20: ['INFO', 'bg-sidebar-primary text-sidebar-primary-foreground'], 30: ['WARNING', 'bg-warning text-background'], 40: ['ERROR', 'bg-destructive text-background'], 50: ['CRITICAL', 'bg-destructive text-background'] };

export function RunView({ id, onOpen, nav }) {
  const [run, setRun] = useState(null);
  const [error, setError] = useState('');
  const [level, setLevel] = useState('0');
  useEffect(() => {
    const load = () => agentApi(`apps/runs/${id}`).then((d) => { setRun(d); setError(''); }, (e) => setError(e.message));
    setRun(null); load(); const t = setInterval(load, 8000); return () => clearInterval(t);
  }, [id]);
  const logs = (run?.logs || []).filter((l) => l.level >= Number(level));
  return <section className="run-view flex h-full min-h-0 flex-col" aria-label="Run">
    <Header nav={nav} right={<Button size="sm" variant="outline" render={<a href={`/prefect/v2/runs/flow-run/${id}`} target="_blank" rel="noreferrer"/>}><ExternalLink data-icon="inline-start"/>Open in Prefect</Button>}>
      <h1 className="flex min-w-0 items-center gap-1.5 font-semibold"><button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => onOpen(RUNS)}>Runs</button><ChevronRight aria-hidden="true" className="size-4 text-muted-foreground"/><span className="run-title truncate">{run ? `${run.deployment || run.flowName} · ${run.run}` : '…'}</span></h1>
    </Header>
    <div className="min-h-0 flex-1 overflow-auto p-3.5">
      <div className="mx-auto flex max-w-5xl flex-col gap-3">
        <Problem>{error}</Problem>
        {!run && !error && <Skeleton className="h-40"/>}
        {run && <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5"><StateBadge state={run.state} name={run.name}/><Meta icon={Clock} mono>{stamp(run.at)}</Meta><Meta icon={Loader}>{sec(run.seconds || 0)}</Meta>
            <span className="inline-flex items-center gap-1 text-sm"><span className="text-muted-foreground">All runs of</span><button type="button" className="text-link hover:underline" onClick={() => onOpen(flowRuns(run.flow))}>{run.flowName || 'it'}</button>
              {run.deployment && <><span className="pl-2 text-muted-foreground">App</span>{run.app ? <button type="button" className="text-link hover:underline" onClick={() => onOpen(run.app)}>{run.deployment}</button> : run.deployment}</>}</span></div>
          {run.message && (run.state === 'FAILED' || run.state === 'CRASHED') && <p className="run-message rounded-md border border-destructive/40 p-2.5 font-mono text-xs break-words text-destructive">{run.message}</p>}
          <Tabs defaultValue="logs">
            <TabsList><TabsTrigger value="logs">Logs</TabsTrigger><TabsTrigger value="tasks">Steps</TabsTrigger><TabsTrigger value="params">Settings</TabsTrigger></TabsList>
            <TabsContent value="logs" className="flex flex-col gap-2 pt-2">
              <ToggleGroup variant="outline" size="sm" className="self-end" value={[level]} onValueChange={([v]) => v && setLevel(v)} aria-label="Log level">
                {[['0', 'Level: All'], ['30', 'Warnings'], ['40', 'Errors']].map(([v, l]) => <ToggleGroupItem key={v} value={v}>{l}</ToggleGroupItem>)}</ToggleGroup>
              <ol className="run-logs rounded-xl border bg-card p-4 shadow-xs">
                {!logs.length && <li className="py-4 text-center text-sm text-muted-foreground">No logs{level !== '0' ? ' at this level' : ''}.</li>}
                {logs.map((l, i) => <li key={i} className="grid grid-cols-[5rem_minmax(0,1fr)_auto] gap-3 py-1.5 max-sm:grid-cols-[4.5rem_minmax(0,1fr)]">
                  <span className={cn('h-fit w-fit rounded-md px-1.5 py-0.5 font-mono text-xs font-semibold', (LEVELS[l.level] || LEVELS[20])[1])}>{(LEVELS[l.level] || [String(l.level)])[0]}</span>
                  <pre className="font-mono text-xs leading-5 whitespace-pre-wrap break-words">{l.message}</pre>
                  <span className="text-right font-mono text-xs leading-5 text-muted-foreground max-sm:hidden">{new Date(l.at).toLocaleTimeString()}<br/>{l.logger}</span></li>)}
              </ol>
            </TabsContent>
            <TabsContent value="tasks" className="pt-2">
              {!run.steps.length ? <p className="py-4 text-sm text-muted-foreground">This run had no steps.</p>
                : <ul className="flex flex-col gap-2">{run.steps.map((s, i) => <li key={i} className="relative overflow-hidden rounded-lg border bg-card py-2 pr-3 pl-4">
                  <span aria-hidden="true" className={cn('absolute inset-y-0 left-0 w-1', look(s.state)[1])}/>
                  <p className="text-sm font-semibold">{s.name}{s.runs > 1 && <span className="font-normal text-muted-foreground"> · tried {s.runs} times</span>}</p>
                  <div className="mt-1 flex flex-wrap gap-3"><StateBadge state={s.state}/>{s.at > 0 && <Meta icon={Clock} mono>{stamp(s.at)}</Meta>}<Meta icon={Loader}>{sec(s.seconds || 0)}</Meta></div></li>)}</ul>}
            </TabsContent>
            <TabsContent value="params" className="pt-2"><pre className="run-params overflow-auto rounded-lg border bg-card p-3 font-mono text-xs">{JSON.stringify(run.parameters, null, 2)}</pre></TabsContent>
          </Tabs>
        </>}
      </div>
    </div>
  </section>;
}

// the one entry point the shell renders for any view id
export function PrefectView({ id, ...props }) {
  if (id === FLOWS) return <FlowsView {...props}/>;
  if (id.startsWith('_run.')) return <RunView key={id} id={id.slice(5)} {...props}/>;
  return <RunsView key={id} flow={id.startsWith('_runs.') ? id.slice(6) : ''} {...props}/>;
}
