'use client';

// The audit log for an organisation's administrator, and other people's chats for whoever may read them.
import { useCallback, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { Download, ListFilter, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Muted, Problem, Rows } from './forms';
import { useIsMobile } from '@/hooks/use-mobile';
import { actionWords } from '../../lib/audit';
import { agentApi, PROVIDERS } from '../../lib/chat';

// loaded when a chat is opened: chat.js is large, and imports much that imports this
const ChatPane = dynamic(() => import('./chat'), { ssr: false });

const when = (at) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const who = (r) => r.person || (r.actor === 'server' ? 'The server' : r.user_id ? 'A removed person' : 'Not signed in');
const ROW = 'flex w-full flex-wrap items-baseline gap-x-2 rounded-xl border bg-card px-4 py-2 text-left text-sm hover:bg-accent focus-visible:shadow-(--glow)';
const DETAILS = [['When', (r) => when(r.at)], ['Who', who], ['Acting as', (r) => r.actor], ['Action', (r) => r.action], ['Result', (r) => r.result], ['Whose', (r) => r.whose], ['About', (r) => r.target], ['Team', (r) => r.team],
  ['From', (r) => r.address], ['Chat or run', (r) => r.ref], ['Session', (r) => r.session], ['Request', (r) => r.request], ['Number', (r) => r.id]];

function Pick({ label, value, onChange, items }) {
  const list = [['any', `Any ${label.toLowerCase()}`], ...items].map(([v, l]) => ({ value: v, label: l }));
  return <Select value={value || 'any'} onValueChange={(v) => onChange(v === 'any' ? '' : v)} items={list}>
    <SelectTrigger aria-label={label} className="w-full"><SelectValue/></SelectTrigger>
    <SelectContent><SelectGroup>{list.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}

function Retention({ days, min, max, onSaved }) {
  const [value, setValue] = useState(String(days));
  const [error, setError] = useState('');
  const save = async (e) => {
    e.preventDefault();
    setError('');
    try { await agentApi('audit/retention', { days: Number(value) }); onSaved(Number(value)); } catch (x) { setError(x.message); }
  };
  return <form onSubmit={save} aria-label="How long the log is kept" className="rounded-xl border bg-card p-4">
    <Field><FieldLabel htmlFor="audit-days">Days the log is kept</FieldLabel>
      <div className="flex gap-2"><Input id="audit-days" type="number" min={min} max={max} required value={value} onChange={(e) => setValue(e.target.value)}/>
        <Button type="submit" variant="outline" disabled={Number(value) === days}>Save</Button></div>
      <FieldDescription>At least {min}. Older records are removed once a day, and the removal is recorded.</FieldDescription></Field>
    <Problem>{error}</Problem>
  </form>;
}

export function Audit() {
  const [filters, setFilters] = useState({});
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const [again, setAgain] = useState(0);
  const phone = useIsMobile(), [filtering, setFiltering] = useState(false); // a phone folds the filters, so the log comes first
  const on = Object.values(filters).filter(Boolean).length;
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  useEffect(() => {
    let stale = false;
    setError('');
    agentApi(`audit?${query}`).then((d) => { if (!stale) setData(d); }, (e) => { if (!stale) setError(e.message); });
    return () => { stale = true; };
  }, [query, again]);
  const older = async () => {
    try {
      const more = await agentApi(`audit?${query}${query && '&'}before=${data.next}`);
      setData((d) => ({ ...d, rows: [...d.rows, ...more.rows], next: more.next }));
    } catch (e) { setError(e.message); }
  };
  if (!data) return error ? <Problem onRetry={() => setAgain((n) => n + 1)}>{error}</Problem> : <Rows/>;
  const set = (k) => (v) => setFilters((f) => ({ ...f, [k]: v }));
  const date = (k, label) => <Field><FieldLabel htmlFor={`audit-${k}`}>{label}</FieldLabel><Input id={`audit-${k}`} type="date" value={filters[k] || ''} onChange={(e) => set(k)(e.target.value)}/></Field>;
  const download = (format, label) => <Button variant="outline" size="sm" nativeButton={false} render={<a href={`/agents/api/audit/export?format=${format}${query && `&${query}`}`} download/>}><Download data-icon="inline-start"/>{label}</Button>;
  return <div className="audit flex flex-col gap-3">
    {phone && <Button variant="outline" className="self-start" aria-expanded={filtering} onClick={() => setFiltering(!filtering)}><ListFilter data-icon="inline-start"/>Filter{on > 0 && ` (${on} on)`}</Button>}
    <div className={`grid gap-2 sm:grid-cols-2 ${phone && !filtering ? 'hidden' : ''}`}>
      <Pick label="Person" value={filters.person} onChange={set('person')} items={data.people.map((p) => [p.id, p.name])}/>
      <Pick label="Team" value={filters.team} onChange={set('team')} items={data.teams.map((t) => [t.id, t.name])}/>
      <Pick label="Action" value={filters.action} onChange={set('action')} items={data.actions.map((a) => [a, actionWords(a)]).sort((a, b) => a[1].localeCompare(b[1]))}/>
      <Pick label="Result" value={filters.result} onChange={set('result')} items={[['allowed', 'Allowed'], ['failed', 'Failed'], ['refused', 'Refused']]}/>
      {date('from', 'From (UTC)')}
      {date('to', 'To (UTC)')}
    </div>
    <div className="flex flex-wrap gap-2">{download('csv', 'CSV')}{download('jsonl', 'JSON lines')}<Button variant="ghost" size="sm" onClick={() => setAgain((n) => n + 1)}>Refresh</Button></div>
    <Problem>{error}</Problem>
    {!data.rows.length && <div className="flex flex-col items-start gap-2"><Muted>{on ? 'No records match the filter.' : 'Nothing has been recorded yet.'}</Muted>{on > 0 && <Button size="sm" variant="outline" onClick={() => setFilters({})}>Clear filter</Button>}</div>}
    <ul className="flex flex-col gap-1.5">{data.rows.map((r) => <li key={r.id}>
      <button type="button" className={`audit-row ${ROW}`} onClick={() => setOpen(r)}>
        <span className="font-medium">{actionWords(r.action)}</span><span className="min-w-0 flex-1 truncate text-muted-foreground max-md:order-last max-md:basis-full">{who(r)}{r.whose && ` read ${r.whose}’s chat`}</span>
        {r.result !== 'allowed' && <Badge variant="destructive">{r.result}</Badge>}
        <span className="text-xs text-muted-foreground tabular-nums">{when(r.at)}</span>
      </button></li>)}</ul>
    {data.next > 0 && <Button variant="outline" size="sm" className="self-center" onClick={older}>Show older</Button>}
    <Retention days={data.days} min={data.min} max={data.max} onSaved={(days) => setData((d) => ({ ...d, days }))}/>
    <Dialog open={!!open} onOpenChange={(next) => !next && setOpen(null)}>
      <DialogContent className="audit-event max-h-[85dvh] overflow-auto">
        <DialogHeader><DialogTitle>{open && actionWords(open.action)}</DialogTitle><DialogDescription>One record of the audit log. It cannot be changed.</DialogDescription></DialogHeader>
        {open && <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">{DETAILS.filter(([, of]) => of(open)).map(([label, of]) => <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 wrap-anywhere">{of(open)}</dd></div>)}</dl>}
      </DialogContent>
    </Dialog>
  </div>;
}

export function MemberChats() {
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [chats, setChats] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const load = useCallback(() => {
    setError(''); setChats(null);
    agentApi(`chats/others?q=${encodeURIComponent(q)}`).then((d) => setChats(d.chats), (e) => setError(e.message));
  }, [q]);
  useEffect(() => { load(); }, [load]);
  const nothing = useCallback(() => {}, []);
  return <div className="member-chats flex flex-col gap-3">
    <Muted>Read only. Opening a chat, and each search result, is recorded in the audit log with your name.</Muted>
    <form role="search" onSubmit={(e) => { e.preventDefault(); setQ(typed.trim()); }} className="flex gap-2">
      <Input aria-label="Search other people’s chats" placeholder="Search what was said" minLength={2} value={typed} onChange={(e) => setTyped(e.target.value)}/>
      <Button type="submit" variant="outline"><Search data-icon="inline-start"/>Search</Button>
    </form>
    <Problem onRetry={load}>{error}</Problem>
    {!chats && !error && <Rows/>}
    {chats && !chats.length && <Muted>{q ? 'Nothing found.' : 'No chats of other people.'}</Muted>}
    <ul className="flex flex-col gap-1.5">{chats?.map((c) => <li key={c.id}>
      <button type="button" className={`member-chat ${ROW}`} onClick={() => setOpen(c)}>
        <span className="font-medium">{c.person || 'The owner'}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{[c.project, PROVIDERS[c.provider]].filter(Boolean).join(' · ')}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{c.created ? when(c.created) : ''}</span>
        {c.snippet && <span className="w-full wrap-anywhere">{c.snippet}</span>}
      </button></li>)}</ul>
    <Dialog open={!!open} onOpenChange={(next) => !next && setOpen(null)}>
      <DialogContent className="member-read flex h-[85dvh] flex-col gap-2 p-2 pt-4 sm:max-w-3xl">
        <DialogHeader className="px-2"><DialogTitle>{open?.person || 'The owner'}’s chat</DialogTitle><DialogDescription>{[open?.project, PROVIDERS[open?.provider]].filter(Boolean).join(' · ')}</DialogDescription></DialogHeader>
        <div className="min-h-0 flex-1">{open && <ChatPane key={open.id} side chatId={open.id} reading={{ readOnly: true }} hostRoot="" home="" refresh={nothing}/>}</div>
      </DialogContent>
    </Dialog>
  </div>;
}
