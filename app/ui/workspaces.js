'use client';

// Workspaces: which are awake and what each uses, to stop or sleep them. An administrator sees all, a team's its own.
// SpaceRules is the form for their limits and network rules, on the Organisation and Teams screens.
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Muted, Problem, Row, Rows } from './forms';
import { agentApi } from '../../lib/chat';
import { rulesBody, rulesForm } from '../../lib/admin';

const size = (bytes) => (bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`);

export default function Workspaces({ onAsk }) {
  const [data, setData] = useState();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(() => agentApi('workspaces').then((d) => { setData(d); setError(''); }, (e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const act = async (action, id) => {
    setBusy(id); setError('');
    try {
      const done = await agentApi(`workspaces/${action}`, { id });
      if (done.slept === false) toast('Something is running in it, so it was left awake');
      await load();
    } catch (e) { setError(e.message); }
    setBusy('');
  };
  if (!data) return error ? <Problem onRetry={load}>{error}</Problem> : <Rows/>;
  if (!data.on) return <Muted>Agents and terminals run on this server itself, so there are no workspaces to look after.</Muted>;
  return <div className="workspaces flex flex-col gap-2">
    <Problem onRetry={load}>{error}</Problem>
    {data.workspaces.some((w) => w.runtime !== 'runsc') && <Muted>Some run without gVisor, which keeps them apart less well.</Muted>}
    {!data.workspaces.length && <Muted>No workspaces yet. One is made when somebody first chats or opens a terminal.</Muted>}
    {data.workspaces.map((w) => <Row key={w.id} className="workspace-row flex-wrap">
      <div className="min-w-0 flex-1 basis-40"><div className="truncate font-medium">{w.label}</div>
        <div className="text-xs text-muted-foreground tabular-nums">
          {w.state === 'running' && `Memory ${size(w.memoryBytes)} of ${size(w.limits.memoryMb * 2 ** 20)} · `}
          Disk {w.disk.used === null ? 'not measured yet' : size(w.disk.used)} of {w.limits.diskGb} GB · {w.limits.cpus} CPUs
        </div></div>
      {w.disk.over && <Badge variant="destructive">Over its disk limit</Badge>}
      <Badge variant={w.state === 'running' ? 'secondary' : 'outline'}>{w.state === 'running' ? 'Running' : 'Asleep'}</Badge>
      {w.state === 'running' && <>
        {busy === w.id && <Spinner/>}
        <Button size="sm" variant="ghost" disabled={!!busy} aria-label={`Sleep ${w.label}`} title="Stops it only if nothing runs in it" onClick={() => act('sleep', w.id)}>Sleep</Button>
        <Button size="sm" variant="ghost" disabled={!!busy} aria-label={`Stop ${w.label}`} onClick={() => onAsk({ title: `Stop ${w.label}?`, text: `Whatever runs in it ends at once: chats, terminals and commands, using ${size(w.memoryBytes)} of memory. Its files stay.`, action: 'Stop', run: () => act('stop', w.id) })}>Stop</Button>
      </>}
    </Row>)}
    <Button variant="ghost" size="sm" className="self-start" onClick={load}>Refresh</Button>
  </div>;
}

// team: '' for the organisation's. `admin`: may set limits (a team's administrator sets only the list of addresses)
export function SpaceRules({ team = '', admin, onAsk }) {
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const id = `rules-${team || 'org'}`;
  const load = useCallback(() => agentApi('space-rules').then((d) => { setForm(rulesForm(d.rules[team])); setError(''); }, (e) => setError(e.message)), [team]);
  useEffect(() => { load(); }, [load]);
  if (!form) return error ? <Problem onRetry={load}>{error}</Problem> : <Rows n={2}/>;
  const field = (key) => ({ id: `${id}-${key}`, value: form[key], onChange: (e) => setForm((f) => ({ ...f, [key]: e.target.value })) });
  const save = async () => {
    setBusy(true); setError('');
    try {
      const done = await agentApi('space-rules', { team, ...rulesBody(form) });
      setForm(rulesForm(done.rules[team]));
      if (done.failed.length) setError(`Saved, but not yet in: ${done.failed.join('; ')}`); else toast('Rules saved');
    } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const submit = async (e) => {
    e.preventDefault();
    // how many it restarts, or none when that cannot be told
    const found = await agentApi('workspaces').catch(() => ({ workspaces: [] }));
    const n = found.workspaces.filter((w) => w.state === 'running' && (!team || w.team === team)).length;
    if (!n) return save();
    onAsk({ title: 'Save these rules?', text: `${n} running ${n === 1 ? 'workspace is' : 'workspaces are'} restarted with them, which ends what runs there. Files stay.`, action: 'Save', run: save });
  };
  const number = (key, label, min) => <Field><FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel><Input type="number" min={min} step="any" placeholder="Default" disabled={!admin} {...field(key)}/></Field>;
  return <form onSubmit={submit} aria-label={team ? 'Team limits and network rules' : 'Workspace limits and network rules'} className="space-rules rounded-xl border bg-card p-4 shadow-xs">
    <FieldGroup className="gap-3">
      <div className="grid gap-3 sm:grid-cols-3">{number('cpus', 'CPUs', 0.25)}{number('memory', 'Memory, GB', 0.0625)}{number('disk', 'Disk, GB', 0.001)}</div>
      <FieldDescription>{team ? 'Empty takes the organisation’s.' : 'Empty takes 2 CPUs, 4 GB of memory and 10 GB of disk.'}{!admin && ' An administrator sets these.'}</FieldDescription>
      {team ? <Field><FieldLabel htmlFor={`${id}-only`}>Reach only these addresses</FieldLabel><Textarea className="font-mono" placeholder="Empty: the whole internet. One IPv4 address or range a line" spellCheck={false} {...field('only')}/></Field>
        : <Field><FieldLabel htmlFor={`${id}-allow`}>Home-network addresses to allow</FieldLabel><Textarea className="font-mono" placeholder="192.168.1.20:443, one a line" spellCheck={false} {...field('allow')}/></Field>}
      <Problem>{error}</Problem>
      <Button type="submit" size="sm" className="self-end" disabled={busy}>{busy && <Spinner data-icon="inline-start"/>}Save rules</Button>
    </FieldGroup>
  </form>;
}
