'use client';

// Usage and cost as you may see it, over a period and split one way, with budgets (the ?set=costs screen); and one ticket's or chat's own.
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Download, TriangleAlert } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted, Problem, Rows } from './forms';
import { agentApi } from '../../lib/chat';
import { budgetState, costParts, money, tokensText } from '../../lib/costs';
import { mayLeave, unsaved } from '../../lib/unsaved';

const PERIODS = [[1, 'Today'], [7, '7 days'], [30, '30 days'], [90, '90 days'], [365, 'A year']];
const SPLITS = [['person', 'Person'], ['team', 'Team'], ['project', 'Project'], ['ticket', 'Ticket'], ['agent', 'Agent'], ['model', 'Model']];
// told apart by words and by the line under it, so colour is not needed
const LOOK = { exact: 'font-semibold', estimate: 'italic underline decoration-dashed underline-offset-2', unknown: 'underline decoration-dotted underline-offset-2' };

export function Cost({ figures }) {
  const parts = costParts(figures);
  if (!parts.length) return <span>no cost</span>;
  return parts.map((p, i) => <span key={p.kind}>{i > 0 && ' + '}<span className={`cost-${p.kind} ${LOOK[p.kind]}`}>{p.text}</span></span>);
}
// the total: one figure to read, and under it what it leaves out
function Total({ figures }) {
  const [first, ...rest] = costParts(figures);
  return first ? <>{first.text}{rest.length > 0 && <span className="block text-xs font-normal text-muted-foreground">{rest.map((p) => ` + ${p.text}`).join('')}</span>}</> : 'no cost';
}
const Figures = ({ figures }) => <span className="text-right tabular-nums">{tokensText(figures.tokens)} tokens, <Cost figures={figures}/></span>;

// round: changes when the figures may have moved. quiet: nothing until there is something to say (a ticket has no room to spare)
export function OwnCost({ chat, tickets, round, quiet = false }) {
  const [got, setGot] = useState(null);
  const [error, setError] = useState('');
  const query = [['days', 0], ...(chat ? [['chat', chat]] : []), ...(tickets || []).map((t) => ['ticket', t])];
  const asked = new URLSearchParams(query).toString(), none = !chat && !tickets?.length;
  useEffect(() => { setGot(null); setError(''); }, [asked]);
  useEffect(() => {
    if (none) return;
    let stale = false;
    agentApi(`usage/report?${asked}`).then((d) => { if (!stale) { setGot(d.total); setError(''); } }, (e) => { if (!stale) setError(e.message); });
    return () => { stale = true; };
  }, [asked, round, none]);
  if (quiet && !error && !(got && (got.tokens || got.unknown))) return null;
  return <p className="own-cost text-xs text-muted-foreground" aria-live="polite">
    {error ? `Cost not read: ${error}` : none || (got && !got.tokens && !got.unknown) ? 'Nothing used yet.' : got ? <>Used {tokensText(got.tokens)} tokens, <Cost figures={got}/></> : 'Reading the cost…'}
  </p>;
}

function Pick({ id, label, value, onChange, items }) {
  const list = items.map(([v, l]) => ({ value: v, label: l }));
  return <Select value={value} onValueChange={onChange} items={list}>
    <SelectTrigger id={id} aria-label={label} className="w-full"><SelectValue/></SelectTrigger>
    <SelectContent><SelectGroup>{list.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}

function Used() {
  const [days, setDays] = useState(30);
  const [by, setBy] = useState('project');
  const [got, setGot] = useState(null);
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let stale = false;
    setGot(null); setError('');
    agentApi(`usage/report?by=${by}&days=${days}`).then((d) => { if (!stale) setGot(d); }, (e) => { if (!stale) setError(e.message); });
    return () => { stale = true; };
  }, [by, days, again]);
  const top = Math.max(1, ...(got?.overTime || []).map((d) => d.tokens));
  const name = SPLITS.find(([v]) => v === by)[1].toLowerCase();
  return <div className="flex flex-col gap-3">
    <ToggleGroup variant="outline" size="sm" className="flex-wrap" value={[String(days)]} onValueChange={([v]) => v && setDays(Number(v))} aria-label="Period">
      {PERIODS.map(([n, l]) => <ToggleGroupItem key={n} value={String(n)}>{l}</ToggleGroupItem>)}
    </ToggleGroup>
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1"><Pick label="Split by" value={by} onChange={setBy} items={SPLITS.map(([v, l]) => [v, `By ${l.toLowerCase()}`])}/></div>
      <Button variant="outline" size="sm" className="costs-csv" nativeButton={false} render={<a href={`/agents/api/usage/report?by=${by}&days=${days}&format=csv`} download/>}><Download data-icon="inline-start"/>CSV</Button>
    </div>
    <Problem onRetry={() => setAgain((n) => n + 1)}>{error}</Problem>
    {!got && !error && <Rows/>}
    {got && !got.groups.length && <Muted>Nothing was used in this period.</Muted>}
    {got?.groups.length > 0 && <>
      <dl className="cost-total grid grid-cols-2 gap-3 lg:grid-cols-3">
        {[['Total tokens',tokensText(got.total.tokens)],['Total cost',<Total key="amount" figures={got.total}/>],['Active days',got.overTime.filter(d => d.tokens > 0).length]].map(([label,value]) =>
          <div key={label} className="rounded-xl border bg-card p-4"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-2 text-lg font-semibold tabular-nums">{value}</dd></div>)}
      </dl><div className="usage-breakdown">
      <section aria-label={`By ${name}`}>
        <h2 className="mb-1 text-sm font-semibold">By {name}</h2>
        <ul className="flex flex-col divide-y text-xs">{got.groups.map((g) => <li key={g.key} className="cost-group flex flex-wrap items-baseline justify-between gap-x-2 py-1.5">
          <span className="min-w-0 font-medium wrap-anywhere">{g.label}</span><Figures figures={g}/></li>)}</ul>
      </section>
      <section aria-label="Over time">
        <h2 className="mb-1 text-sm font-semibold">Over time</h2>
        <ul className="flex flex-col gap-1.5 text-xs">{got.overTime.slice().reverse().map((d) => <li key={d.day} className="cost-day grid grid-cols-[5.5rem_1fr] items-center gap-x-2 gap-y-0.5">
          <span className="text-muted-foreground tabular-nums">{d.day}</span>
          <span className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true"><span className="bg-sidebar-primary" style={{ width: `${(d.tokens / top) * 100}%` }}/></span>
          <span className="col-start-2 flex justify-end"><Figures figures={d}/></span>
        </li>)}</ul>
      </section></div>
    </>}
  </div>;
}

const placeKey = (p) => [p.scope, p.team || '', p.person || '', p.project || ''].join(' ');
// a project's place does not carry its team, and a team administrator's list holds only their own teams' places
const samePlace = (b, p) => b.scope === p.scope && (b.scope === 'project' ? b.project === p.project : (b.team || '') === (p.team || '') && (b.person || '') === (p.person || ''));

function Budget({ budget: b, mayChange, busy, onRemove }) {
  const [sure, setSure] = useState(false);
  const { percent, state } = budgetState(b);
  return <li className="budget-row flex flex-col gap-1 rounded-xl border bg-card px-4 py-2 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 flex-1 font-medium wrap-anywhere">{b.label}, {b.period === 'day' ? 'by the day' : 'by the month'}</span>
      {state && <span className={cn('flex items-center gap-1 text-xs font-semibold', state === 'Used up' && 'text-destructive')}><TriangleAlert className="size-3.5" aria-hidden="true"/>{state}</span>}
      {mayChange && <Button size="xs" variant={sure ? 'destructive' : 'ghost'} disabled={busy} onClick={() => (sure ? onRemove() : setSure(true))}>{sure ? 'Really remove?' : 'Remove'}</Button>}
    </div>
    <Progress value={Math.min(100, percent)} aria-label={`${b.label}: ${percent}% used`}/>
    <p className="text-xs text-muted-foreground tabular-nums">
      {percent}% used:
      {b.money !== null && <> <span className={LOOK.estimate}>≈ {money(b.used.money)}</span> of {money(b.money)} (includes estimates)</>}
      {b.money !== null && b.tokens !== null && ';'}
      {b.tokens !== null && <> {tokensText(b.used.tokens)} of {tokensText(b.tokens)} tokens</>}
      {b.used.unknown > 0 && <>; <span className={LOOK.unknown}>{b.used.unknown} of unknown cost</span></>}
    </p>
  </li>;
}

const BLANK = { place: '', period: 'month', money: '', tokens: '', warnAt: '80', stopRunning: false, unknown: 'count' };

function Budgets() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(BLANK);
  const load = useCallback(() => { setError(''); agentApi('budgets').then(setData, (e) => setError(e.message)); }, []);
  useEffect(() => { load(); }, [load]);
  const dirty = Object.keys(BLANK).some((k) => form[k] !== BLANK[k]);
  useEffect(() => {
    if (!dirty) return;
    unsaved(true);
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => { window.removeEventListener('beforeunload', warn); unsaved(false); };
  }, [dirty, form]); // form: set again if a declined question cleared it
  if (!data) return error ? <Problem onRetry={load}>{error}</Problem> : <Rows/>;
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const send = async (body) => {
    setBusy(true); setError('');
    try { setData(await agentApi('budgets', body)); return true; } catch (e) { setError(e.message); return false; } finally { setBusy(false); }
  };
  const all = data.places.some((p) => p.scope === 'org');
  const place = data.places.find((p) => placeKey(p) === form.place) || data.places[0];
  const save = async (e) => {
    e.preventDefault();
    const { scope, team, person, project } = place;
    const amount = (v) => (v === '' ? null : Number(v));
    if (await send({ scope, team, person, project, period: form.period, money: amount(form.money), tokens: amount(form.tokens), warnAt: Number(form.warnAt), stopRunning: form.stopRunning, unknown: form.unknown })) setForm(BLANK);
  };
  return <div className="flex flex-col gap-3">
    <Problem>{error}</Problem>
    {!data.budgets.length && <Muted>{place ? 'No budgets yet.' : 'No budget is set for you.'}</Muted>}
    <ul className="flex flex-col gap-2">{data.budgets.map((b) => <Budget key={b.id} budget={b} busy={busy} mayChange={all || data.places.some((p) => samePlace(b, p))} onRemove={() => send({ remove: b.id })}/>)}</ul>
    {place && <form onSubmit={save} aria-label="Set a budget" className="rounded-xl border bg-card p-4">
      <FieldGroup className="gap-3">
        <Field><FieldLabel htmlFor="budget-for">For</FieldLabel><Pick id="budget-for" label="For" value={placeKey(place)} onChange={set('place')} items={data.places.map((p) => [placeKey(p), p.label])}/></Field>
        <Field><FieldLabel htmlFor="budget-period">Period</FieldLabel><Pick id="budget-period" label="Period" value={form.period} onChange={set('period')} items={[['day', 'By the day (UTC)'], ['month', 'By the month (UTC)']]}/></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field><FieldLabel htmlFor="budget-money">Dollars</FieldLabel><Input id="budget-money" type="number" min="0.01" step="0.01" value={form.money} onChange={(e) => set('money')(e.target.value)} required={form.tokens === ''}/></Field>
          <Field><FieldLabel htmlFor="budget-tokens">Tokens</FieldLabel><Input id="budget-tokens" type="number" min="1" step="1" value={form.tokens} onChange={(e) => set('tokens')(e.target.value)}/></Field>
          <Field><FieldLabel htmlFor="budget-warn">Warn at %</FieldLabel><Input id="budget-warn" type="number" min="1" max="100" required value={form.warnAt} onChange={(e) => set('warnAt')(e.target.value)}/></Field>
        </div>
        <Field orientation="horizontal"><Switch id="budget-stop" checked={form.stopRunning} onCheckedChange={set('stopRunning')}/><FieldLabel htmlFor="budget-stop">Stop running work too when it is used up</FieldLabel></Field>
        <Field><FieldLabel htmlFor="budget-unknown">Work of unknown cost</FieldLabel><Pick id="budget-unknown" label="Work of unknown cost" value={form.unknown} onChange={set('unknown')} items={[['count', 'Count its tokens only'], ['refuse', 'Refuse new work under a dollar budget']]}/>
          <FieldDescription>A budget already set for the same thing and period is replaced.</FieldDescription></Field>
        <Button type="submit" className="self-end" disabled={busy}>Save budget</Button>
      </FieldGroup>
    </form>}
  </div>;
}

export default function CostsScreen() {
  const [tab, setTab] = useState('used');
  return <div className="costs flex flex-col gap-3">
    <Muted>What the agents used through Homebot, cached reads included. Work in terminals is not counted.</Muted>
    {/* the budget form goes with its tab */}
    <Tabs value={tab} onValueChange={(next) => mayLeave(() => setTab(next))}>
      <TabsList><TabsTrigger value="used">Usage</TabsTrigger><TabsTrigger value="budgets">Budgets</TabsTrigger></TabsList>
      <TabsContent value="used"><Used/></TabsContent>
      <TabsContent value="budgets"><Budgets/></TabsContent>
    </Tabs>
  </div>;
}

// the shell says how to get to that screen, for the buttons deep inside other pages
export const OpenCosts = createContext(() => {});
export function CostsButton() {
  const open = useContext(OpenCosts);
  return <Button variant="outline" size="sm" className="costs-open w-fit" onClick={open}>Usage and costs</Button>;
}
