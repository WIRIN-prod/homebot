'use client';

// Your data as files; for an organisation administrator also anyone's, deleting for good, and how long things are kept.
import { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Muted, Problem, Row, Rows } from './forms';
import { useWhy } from './me';
import { agentApi } from '../../lib/chat';

const day = (at) => new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' });
const size = (bytes) => (bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} kB` : `${(bytes / 1e6).toFixed(1)} MB`);
const about = (x) => (x.kind === 'org' ? 'The whole organisation' : `${x.kind === 'team' ? 'Team ' : ''}${x.name || 'deleted'}`);
const Head = ({ children }) => <p className="mt-4 text-sm font-semibold">{children}</p>;

// whose data: "kind id", the two a request takes
function Whose({ label, value, onChange, items }) {
  return <Select value={value} onValueChange={onChange} items={items}>
    <SelectTrigger aria-label={label} className="w-full"><SelectValue placeholder={label}/></SelectTrigger>
    <SelectContent><SelectGroup>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}

function Exports({ admin }) {
  const [list, setList] = useState();
  const [others, setOthers] = useState([]);
  const [whose, setWhose] = useState('person ');
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setList((await agentApi('exports')).exports); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!admin) return;
    Promise.all([agentApi('people'), agentApi('teams'), agentApi('deletions')]).then(([p, t, d]) => {
      const people = new Map([...p.people, ...p.left, ...d.people].filter((x) => x.id !== p.me).map((x) => [x.id, x.name || x.email]));
      setOthers([...[...people].map(([id, name]) => ({ value: `person ${id}`, label: name })), ...t.teams.map((x) => ({ value: `team ${x.id}`, label: `Team ${x.name}` })), { value: 'org ', label: 'The whole organisation' }]);
    }, (e) => setError(e.message));
  }, [admin]);
  const making = !!list?.some((x) => x.state === 'queued');
  useEffect(() => {
    if (!making) return undefined;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [making, load]);
  const ask = async () => {
    const [kind, id] = whose.split(' ');
    setError('');
    try { setList((await agentApi('exports', { kind, id })).exports); } catch (e) { setError(e.message); }
  };
  return <section className="data-exports flex flex-col gap-2">
    <Head>Export</Head>
    <Muted>Chats, tickets, files, apps and workspaces as one .tar.gz, described in its README. Secrets are named, not included. Only you can download it, for a limited time.</Muted>
    <div className="flex gap-2">
      {admin && <Whose label="Whose data" value={whose} onChange={setWhose} items={[{ value: 'person ', label: 'My data' }, ...others]}/>}
      <Button variant="outline" onClick={ask} disabled={making}>{making && <Spinner data-icon="inline-start"/>}{admin ? 'Export' : 'Export my data'}</Button>
    </div>
    <Problem>{error}</Problem>
    {!list && !error && <Rows n={1}/>}
    {list?.map((x) => <Row key={x.id} className="flex-wrap">
      <div className="min-w-0 flex-1"><div className="truncate">{about(x)}</div>
        <div className="text-xs text-muted-foreground">{day(x.created)}{x.state === 'ready' && ` · ${size(x.size)} · until ${day(x.expires)}`}{x.state === 'queued' && ' · being made'}</div>
        {x.problem && <div className="text-xs text-muted-foreground">{x.problem}</div>}</div>
      {x.state === 'failed' && <Badge variant="destructive">Failed</Badge>}
      {x.state === 'ready' && <Button size="sm" variant="outline" nativeButton={false} render={<a href={`/agents/api/exports/${x.id}/file`} download/>}><Download data-icon="inline-start"/>Download</Button>}
    </Row>)}
  </section>;
}

function Deletions({ onAsk }) {
  const [data, setData] = useState();
  const [whose, setWhose] = useState(null);
  const [error, setError] = useState('');
  const act = useCallback(async (path, body) => {
    setError('');
    try { setData(await agentApi(path, body)); setWhose(null); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { act('deletions'); }, [act]);
  if (!data) return error ? <Problem>{error}</Problem> : <Rows n={1}/>;
  const items = [...data.people.map((p) => ({ value: `person ${p.id}`, label: p.name })), ...data.teams.map((t) => ({ value: `team ${t.id}`, label: `Team ${t.name}` }))];
  const ask = () => {
    const [kind, id] = whose.split(' ');
    onAsk({ title: `Delete ${items.find((i) => i.value === whose).label} for good?`, text: `Their data is deleted in ${data.waitDays} days. Until then you can undo it.`, action: 'Delete', run: () => act('deletions', { kind, id }) });
  };
  return <section className="data-deletions flex flex-col gap-2">
    <Head>Delete for good</Head>
    <Muted>For a removed person or an archived team. It happens after {data.waitDays} days, and can be undone until then. What stays:</Muted>
    <ul className="list-disc pl-5 text-sm text-muted-foreground">{data.stays.map((s) => <li key={s}>{s}</li>)}</ul>
    {items.length ? <div className="flex gap-2"><Whose label="Removed person or archived team" value={whose} onChange={setWhose} items={items}/>
      <Button variant="destructive" disabled={!whose} onClick={ask}>Delete</Button></div> : <Muted>Nobody is removed and no team is archived.</Muted>}
    <Problem>{error}</Problem>
    {data.deletions.map((d) => <Row key={d.id}>
      <div className="min-w-0 flex-1"><div className="truncate">{about(d)}</div>
        <div className="text-xs text-muted-foreground">{d.done ? `Deleted ${day(d.done)}` : `Will be deleted ${day(d.due)}`}</div>
        {d.problem && <div className="text-xs text-destructive">Not finished, tried again within the hour: {d.problem}</div>}</div>
      {!d.done && <Button size="sm" variant="ghost" aria-label={`Undo deleting ${about(d)}`} onClick={() => act('deletions/cancel', { id: d.id })}>Undo</Button>}
    </Row>)}
  </section>;
}

// a day count per kind, as typed; empty means until somebody deletes it
const typed = (days) => Object.fromEntries(Object.entries(days).map(([k, v]) => [k, v === null ? '' : String(v)]));
const numbers = (form) => Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v === '' ? null : Number(v)]));

function Kept() {
  const [data, setData] = useState();
  const [form, setForm] = useState(null); // { days, on }
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const d = await agentApi('retention');
      setData(d); setForm({ days: typed(d.days), on: d.on }); setPreview(d.preview);
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!form) return error ? <Problem>{error}</Problem> : <Rows/>;
  // a change hides the counts, so nobody turns clearing on by numbers of other days
  const change = (next) => { setForm(next); setPreview(null); setError(''); };
  const show = async () => {
    setError('');
    try { setPreview((await agentApi(`retention?preview=${encodeURIComponent(JSON.stringify(numbers(form.days)))}`)).preview); } catch (e) { setError(e.message); }
  };
  const save = async (e) => {
    e.preventDefault();
    setError('');
    try { await agentApi('retention', { on: form.on, days: numbers(form.days) }); await load(); } catch (x) { setError(x.message); }
  };
  const gone = Object.entries(preview || {}).filter(([, n]) => n);
  return <form onSubmit={save} className="data-retention flex flex-col gap-2">
    <Head>How long things are kept</Head>
    <div className="rounded-xl border bg-card p-4 shadow-xs">
      <FieldGroup className="gap-3">
        {Object.entries(data.kinds).map(([kind, k]) => <Field key={kind}><FieldLabel htmlFor={`keep-${kind}`}>{k.label}, days</FieldLabel>
          <Input id={`keep-${kind}`} type="number" min={k.min} max={k.max} required={kind === 'exports'} placeholder="Until deleted" value={form.days[kind]} onChange={(e) => change({ ...form, days: { ...form.days, [kind]: e.target.value } })}/></Field>)}
        <FieldDescription>Empty means until somebody deletes it. Exports always run out.</FieldDescription>
        <label className="flex items-center gap-3 text-sm"><Switch checked={form.on} onCheckedChange={(on) => setForm({ ...form, on })} aria-label="Clear old data every day"/>Clear old data every day</label>
        {preview && <Muted>{gone.length ? `Clearing now would remove: ${gone.map(([k, n]) => `${data.kinds[k].label.toLowerCase()} ${n}`).join(', ')}.` : 'Clearing now would remove nothing.'}</Muted>}
        <Problem>{error}</Problem>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={show}>Show what would be removed</Button>
          <Button type="submit" disabled={form.on && !preview}>Save</Button>
        </div>
      </FieldGroup>
    </div>
  </form>;
}

export default function Data({ onAsk }) {
  const admin = !useWhy('data');
  return <div className="data flex flex-col gap-2">
    <Exports admin={admin}/>
    {admin && <><Deletions onAsk={onAsk}/><Kept/></>}
  </div>;
}
