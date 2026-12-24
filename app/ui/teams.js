'use client';

// Teams and their members: your own, or all of them for an organisation administrator. The full admin screens come later.
import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Muted, Problem, Row, Rows } from './forms';
import { agentApi } from '../../lib/chat';

const ROLES = [{ value: 'member', label: 'Member' }, { value: 'viewer', label: 'Viewer' }, { value: 'admin', label: 'Team admin' }];
const roleName = (role) => ROLES.find((r) => r.value === role)?.label || role;

function Pick({ label, value, onChange, items, className }) {
  return <Select value={value} onValueChange={onChange} items={items}>
    <SelectTrigger aria-label={label} className={className}><SelectValue/></SelectTrigger>
    <SelectContent><SelectGroup>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}

// a name and a button: for a new team, and for renaming one
function NameForm({ label, action, initial = '', busy, onSubmit }) {
  const [name, setName] = useState(initial);
  const submit = async (e) => { e.preventDefault(); if (await onSubmit(name)) setName(''); };
  return <form onSubmit={submit} className="flex gap-2">
    <Input aria-label={label} placeholder={label} maxLength={100} required value={name} onChange={(e) => setName(e.target.value)}/>
    <Button type="submit" variant="outline" disabled={busy}>{action}</Button>
  </form>;
}

function Team({ team, data, busy, act, onAsk }) {
  const [renaming, setRenaming] = useState(false);
  const [adding, setAdding] = useState({ person: '', role: 'member' });
  const others = data.people.filter((p) => !team.members.some((m) => m.id === p.id)).map((p) => ({ value: p.id, label: p.name || p.email }));
  const add = async (e) => {
    e.preventDefault();
    if (await act('teams/members', { team: team.id, ...adding })) setAdding({ person: '', role: 'member' });
  };
  const archive = () => onAsk({
    title: `Archive ${team.name}?`,
    text: 'Its members can still read what it has, but not change it, until you restore it.',
    action: 'Archive',
    run: () => act('teams/archive', { id: team.id }),
  });
  return <section aria-label={team.name} className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-xs">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="min-w-0 flex-1 basis-32 truncate font-medium">{team.name}</h3>
      {team.archived && <Badge variant="outline">Archived</Badge>}
      {data.admin && <>
        <Button size="sm" variant="ghost" disabled={busy} aria-label={`Rename ${team.name}`} onClick={() => setRenaming((r) => !r)}>Rename</Button>
        {team.archived ? <Button size="sm" variant="ghost" disabled={busy} aria-label={`Restore ${team.name}`} onClick={() => act('teams/archive', { id: team.id, archived: false })}>Restore</Button>
          : <Button size="sm" variant="ghost" disabled={busy} aria-label={`Archive ${team.name}`} onClick={archive}>Archive</Button>}
      </>}
    </div>
    {renaming && <NameForm label="New name" action="Save" initial={team.name} busy={busy} onSubmit={async (name) => { if (await act('teams/rename', { id: team.id, name })) setRenaming(false); }}/>}
    {!team.members.length && <Muted>Nobody is in it yet.</Muted>}
    {team.members.map((m) => <Row key={m.id} className="flex-wrap">
      <div className="min-w-0 flex-1 basis-28"><div className="truncate">{m.name || m.email}</div>{m.name && <div className="truncate text-xs text-muted-foreground">{m.email}</div>}</div>
      {team.manage && !team.archived
        ? <Pick label={`Role of ${m.email} in ${team.name}`} value={m.role} items={ROLES} onChange={(role) => act('teams/members', { team: team.id, person: m.id, role })}/>
        : <Badge variant="outline">{roleName(m.role)}</Badge>}
      {team.manage && <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={`Remove ${m.email} from ${team.name}`} title="Remove from team" onClick={() => act('teams/members/remove', { team: team.id, person: m.id })}><Trash2/></Button>}
    </Row>)}
    {team.manage && !team.archived && others.length > 0 && <form onSubmit={add} className="flex flex-wrap gap-2">
      <Pick label={`Person to add to ${team.name}`} className="min-w-40 flex-1" value={adding.person} items={others} onChange={(person) => setAdding((a) => ({ ...a, person }))}/>
      <Pick label={`Their role in ${team.name}`} value={adding.role} items={ROLES} onChange={(role) => setAdding((a) => ({ ...a, role }))}/>
      <Button type="submit" variant="outline" disabled={busy || !adding.person}>Add</Button>
    </form>}
  </section>;
}

export default function Teams({ onAsk }) {
  const [data, setData] = useState();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setData(await agentApi('teams')); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const act = async (path, body) => {
    setBusy(true); setError('');
    try { await agentApi(path, body); await load(); return true; }
    catch (e) { setError(e.message); return false; }
    finally { setBusy(false); }
  };

  if (!data) return error ? <Problem>{error}</Problem> : <Rows/>;
  return <div className="flex flex-col gap-2">
    {data.admin && <NameForm label="New team" action="Create" busy={busy} onSubmit={(name) => act('teams', { name })}/>}
    <Problem>{error}</Problem>
    {!data.teams.length && <Muted>{data.admin ? 'No teams yet.' : 'You are not in a team.'}</Muted>}
    {data.teams.map((team) => <Team key={team.id} team={team} data={data} busy={busy} act={act} onAsk={onAsk}/>)}
  </div>;
}
