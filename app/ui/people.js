'use client';

// Who has an account, their teams and sessions, and who is invited. For an organisation administrator; anyone else is told so.
import { Fragment, useCallback, useEffect, useState } from 'react';
import { Ban, CircleAlert, Copy, Download, Link2, MoreHorizontal, ShieldOff, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Muted, Problem, Row, Rows } from './forms';
import { agentApi, ago } from '../../lib/chat';
import { device } from '../../lib/device';
import { ends } from '../../lib/admin';

const ROLES = [{ value: 'member', label: 'Member' }, { value: 'viewer', label: 'Viewer' }, { value: 'admin', label: 'Administrator' }];
const roleName = (role) => ROLES.find((r) => r.value === role)?.label || role;

// one person's teams, and where they are signed in
function Person({ person, me, onAsk }) {
  const [data, setData] = useState();
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const [about, teams] = await Promise.all([agentApi(`people/one?id=${person.id}`), agentApi('teams')]);
      setData({ sessions: about.sessions, teams: teams.teams.filter((t) => !t.archived) });
      setError('');
    } catch (e) { setError(e.message); }
  }, [person.id]);
  useEffect(() => { load(); }, [load]);
  const act = async (path, body) => {
    setError('');
    try { await agentApi(path, body); await load(); } catch (e) { setError(e.message); }
  };
  if (!data) return error ? <Problem onRetry={load}>{error}</Problem> : <Rows n={2}/>;
  const mine = data.teams.filter((t) => t.members.some((m) => m.id === person.id));
  const others = data.teams.filter((t) => !mine.includes(t)).map((t) => ({ value: t.id, label: t.name }));
  const own = person.id === me;
  return <div className="person flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-xs">
    <Problem>{error}</Problem>
    <h4 className="text-sm font-semibold">Teams</h4>
    {!mine.length && <Muted>{data.teams.length ? 'In no team.' : 'There are no teams yet. Make one under Teams.'}</Muted>}
    {mine.map((t) => <Row key={t.id}><span className="min-w-0 flex-1 truncate">{t.name}</span><Badge variant="outline">{t.members.find((m) => m.id === person.id).role === 'admin' ? 'Team admin' : roleName(t.members.find((m) => m.id === person.id).role)}</Badge>
      <Button variant="ghost" size="icon-sm" aria-label={`Remove ${person.email} from ${t.name}`} title="Remove from team" onClick={() => act('teams/members/remove', { team: t.id, person: person.id })}><Trash2/></Button></Row>)}
    {others.length > 0 && <Select value="" onValueChange={(team) => team && act('teams/members', { team, person: person.id, role: 'member' })} items={others}>
      <SelectTrigger aria-label={`Add ${person.email} to a team`} className="w-full"><SelectValue placeholder="Add to a team…"/></SelectTrigger>
      <SelectContent><SelectGroup>{others.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectGroup></SelectContent>
    </Select>}
    <h4 className="text-sm font-semibold">Sessions</h4>
    {!data.sessions.length && <Muted>Not signed in anywhere.</Muted>}
    {data.sessions.map((s) => <Row key={s.id}>
      <div className="min-w-0 flex-1"><div className="truncate">{device(s.agent)}</div>
        <div className="truncate text-xs text-muted-foreground">{s.address} · {s.current ? 'in use now' : `last used ${ago(Date.parse(s.seen), Date.now())} ago`.replace('now ago', 'just now')}</div></div>
      {!own && <Button size="sm" variant="ghost" aria-label={`End ${person.email}’s session on ${device(s.agent)}`} onClick={() => act('people/sessions/end', { id: person.id, session: s.id })}>End</Button>}
    </Row>)}
    {!own && data.sessions.length > 1 && <Button variant="outline" size="sm" className="self-start" onClick={() => onAsk({ title: `End all of ${person.email}’s sessions?`, text: `This ends ${data.sessions.length} sessions. They have to sign in again.`, action: 'End them', run: () => act('people/sessions/end', { id: person.id }) })}>End all sessions</Button>}
    {own && <Muted>End your own under Account.</Muted>}
  </div>;
}

export default function People({ onAsk }) {
  const [data, setData] = useState();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [searchPeople, setSearchPeople] = useState('');
  const [shown, setShown] = useState(''); // whose teams and sessions are open
  const [form, setForm] = useState({ email: '', role: 'member' });
  const [sent, setSent] = useState(null); // { to, mailed, link, problem }
  const load = useCallback(async () => {
    try { setData(await agentApi('people')); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const act = async (path, body) => {
    setBusy(true); setError(''); setSent(null);
    try { const result = await agentApi(path, body); await load(); return result; }
    catch (e) { setError(e.message); return null; }
    finally { setBusy(false); }
  };
  async function invite(e) {
    e.preventDefault();
    const result = await act('invitations', form);
    if (result) { setSent({ ...result, to: form.email }); setForm((f) => ({ ...f, email: '' })); }
  }
  async function reset(person) {
    const result = await act('people/reset-link', { id: person.id });
    if (result) setSent({ ...result, to: person.email });
  }
  // what an action on them would end, counted when it is asked for
  const about = async (person) => {
    try { return await agentApi(`people/one?id=${person.id}`); } catch (e) { setError(e.message); return null; }
  };
  const ask = async (person, what) => { const found = await about(person); if (found) onAsk(what(ends(found))); };
  const resetTwoStep = (person) => ask(person, (ending) => ({
    title: `Reset two-step sign-in for ${person.email}?`,
    text: `For someone who lost their phone. It is turned off for them and they are signed out everywhere. ${ending}`,
    action: 'Reset',
    run: () => act('people/reset-two-step', { id: person.id }),
  }));
  const setRole = (person, role) => (role !== 'viewer' ? act('people/role', { id: person.id, role })
    : ask(person, (ending) => ({ title: `Make ${person.email} a viewer?`, text: `They may then only look, and what they have running stops. ${ending.replace(/session(s?)/, 'open connection$1')}`, action: 'Make viewer', run: () => act('people/role', { id: person.id, role }) })));
  // the form under a person's row: { id, what: 'remove' | 'data', data: 'keep' | 'hand' | 'delete', to }
  const [leaving, setLeaving] = useState(null);
  const leave = async (e) => {
    e.preventDefault();
    const { id, what, data: choice, to } = leaving;
    if (await act(`people/${what}`, { id, data: choice, to })) setLeaving(null);
  };
  const suspend = (person) => ask(person, (ending) => ({
    title: `Suspend ${person.email}?`,
    text: `They are signed out, and what they have running stops, until you restore them. ${ending}`,
    action: 'Suspend',
    run: () => act('people/suspend', { id: person.id }),
  }));
  const open = async (id, what) => {
    const found = what === 'remove' ? await about({ id }) : null;
    setLeaving({ id, what, data: what === 'data' ? 'hand' : 'keep', to: data.me, ending: found ? ends(found) : '' });
  };
  const leaveForm = (person) => {
    if (leaving?.id !== person.id) return null;
    const choices = [...(leaving.what === 'remove' ? [{ value: 'keep', label: 'Keep it with the organisation' }] : []), { value: 'hand', label: 'Hand it over' }, { value: 'delete', label: 'Delete it' }];
    const others = data.people.filter((p) => p.id !== person.id && !p.suspended).map((p) => ({ value: p.id, label: p.name || p.email }));
    const pick = (label, key, items) => <Field><FieldLabel htmlFor={`leave-${key}`}>{label}</FieldLabel>
      <Select value={leaving[key]} onValueChange={(v) => setLeaving((l) => ({ ...l, [key]: v }))} items={items}><SelectTrigger id={`leave-${key}`} className="w-full"><SelectValue/></SelectTrigger><SelectContent><SelectGroup>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent></Select></Field>;
    return <form onSubmit={leave} aria-label={`What ${person.email} owned`} className="rounded-xl border bg-card p-4 shadow-xs">
      <FieldGroup className="gap-3">
        {pick('Their chats, schedules and tickets', 'data', choices)}
        {leaving.data === 'hand' && pick('To', 'to', others)}
        <Muted>{leaving.what === 'remove' && `They are signed out, and what they have running stops. ${leaving.ending} `}{leaving.data === 'delete' && 'All their data is deleted for good after 7 days. Until then it can be undone under Data.'}</Muted>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setLeaving(null)}>Cancel</Button>
          <Button busy={busy} type="submit" variant={leaving.what === 'remove' || leaving.data === 'delete' ? 'destructive' : 'default'} disabled={busy}>{leaving.what === 'remove' ? 'Remove' : 'Do it'}</Button>
        </div>
      </FieldGroup>
    </form>;
  };
  const copy = () =>navigator.clipboard.writeText(sent.link).then(() => toast('Link copied'), () => toast('Select the link and copy it'));

  if (!data) return error ? <Problem onRetry={() => { setError(''); load(); }}>{error}</Problem> : <Rows/>;
  return <div className="flex flex-col gap-2">
    <div><Button variant="outline" size="sm" nativeButton={false} render={<a href="/agents/api/people/access" download/>}><Download data-icon="inline-start"/>Access list (CSV)</Button></div>
    {data.hostWorkspace ? <Alert><CircleAlert/><AlertTitle>Invitations are off</AlertTitle><AlertDescription>{data.hostWorkspace}</AlertDescription></Alert> : <form onSubmit={invite} className="rounded-xl border bg-card p-4 shadow-xs">
      <FieldGroup className="gap-3">
        <Field><FieldLabel htmlFor="invite-email">Invite by email</FieldLabel><Input id="invite-email" type="email" autoComplete="off" required value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}/></Field>
        <Field><FieldLabel htmlFor="invite-role">Role</FieldLabel>
          <Select value={form.role} onValueChange={(role) => setForm((f) => ({ ...f, role }))} items={ROLES}><SelectTrigger id="invite-role" className="w-full"><SelectValue/></SelectTrigger><SelectContent><SelectGroup>{ROLES.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectGroup></SelectContent></Select></Field>
        <Button busy={busy} type="submit" className="self-end" disabled={busy}>Invite</Button>
      </FieldGroup>
    </form>}
    <Problem>{error || sent?.problem}</Problem>
    {sent && (sent.mailed ? <Muted>Link mailed to {sent.to}.</Muted> : <div className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-xs">
      <Muted>Pass this link to {sent.to}. It works once.</Muted>
      <div className="flex gap-2"><Input readOnly className="font-mono" aria-label={`Link for ${sent.to}`} value={sent.link} onFocus={(e) => e.target.select()}/><Button variant="outline" onClick={copy}><Copy data-icon="inline-start"/>Copy</Button></div>
    </div>)}
    <input type="search" className="workspace-search" aria-label="Find people" placeholder="Find a person by name or email" value={searchPeople} onChange={e => setSearchPeople(e.target.value)}/>
    {data.people.filter(p => [p.name,p.email].join(' ').toLowerCase().includes(searchPeople.trim().toLowerCase())).map((p) => <Fragment key={p.id}><Row className="flex-wrap">
      <div className="min-w-0 flex-1 basis-40"><div className="truncate font-medium">{p.name || p.email}</div>{p.name && <div className="truncate text-xs text-muted-foreground">{p.email}</div>}</div>
      {p.suspended && <Badge variant="destructive">Suspended</Badge>}
      {p.id === data.me || p.suspended ? <Badge variant="outline">{roleName(p.role)}</Badge>
        : <Select value={p.role} onValueChange={(role) => setRole(p, role)} items={ROLES}><SelectTrigger size="sm" disabled={busy} aria-label={`Role of ${p.email}`}><SelectValue/></SelectTrigger><SelectContent><SelectGroup>{ROLES.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectGroup></SelectContent></Select>}
      {!p.suspended && <Button size="sm" variant="ghost" aria-expanded={shown === p.id} aria-label={`Teams and sessions of ${p.email}`} onClick={() => setShown(shown === p.id ? '' : p.id)}>Teams and sessions</Button>}
      {p.suspended && p.id !== data.me && <Button size="sm" variant="ghost" disabled={busy} aria-label={`Restore ${p.email}`} onClick={() => act('people/restore', { id: p.id })}>Restore</Button>}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" disabled={busy}/>} aria-label={`More for ${p.email}`}><MoreHorizontal/></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60"><DropdownMenuGroup>
          {!p.suspended && <DropdownMenuItem onClick={() => reset(p)}><Link2/>Make a password link</DropdownMenuItem>}
          {p.twoStep && !p.suspended && p.id !== data.me && <DropdownMenuItem onClick={() => resetTwoStep(p)}><ShieldOff/>Reset two-step sign-in</DropdownMenuItem>}
          {p.id !== data.me && <>
            {!p.suspended && <DropdownMenuItem onClick={() => suspend(p)}><Ban/>Suspend</DropdownMenuItem>}
            <DropdownMenuItem variant="destructive" onClick={() => open(p.id, 'remove')}><Trash2/>Remove…</DropdownMenuItem>
          </>}
        </DropdownMenuGroup></DropdownMenuContent>
      </DropdownMenu>
    </Row>{shown === p.id && <Person person={p} me={data.me} onAsk={onAsk}/>}{leaveForm(p)}</Fragment>)}
    {data.left.map((p) => <Fragment key={p.id}><Row>
      <div className="min-w-0 flex-1"><div className="truncate">{p.name || p.email}</div><div className="text-xs text-muted-foreground">Removed, still owns {p.owns} {p.owns === 1 ? 'thing' : 'things'}</div></div>
      <Button size="sm" variant="ghost" disabled={busy} aria-label={`Hand over or delete what ${p.email} owned`} onClick={() => open(p.id, 'data')}>Hand over or delete</Button>
    </Row>{leaveForm(p)}</Fragment>)}
    {data.invitations.map((i) => <Row key={i.id}>
      <div className="min-w-0 flex-1"><div className="truncate">{i.email}</div><div className="text-xs text-muted-foreground">Invited, until {new Date(i.expires).toLocaleDateString()}</div></div>
      <Badge variant="outline">{roleName(i.role)}</Badge>
      <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={`Cancel the invitation for ${i.email}`} title="Cancel invitation" onClick={() => act('invitations/cancel', { id: i.id })}><Trash2/></Button>
    </Row>)}
  </div>;
}
