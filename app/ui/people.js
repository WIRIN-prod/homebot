'use client';

// Who has an account, and who is invited. For an organisation administrator; anyone else is told so.
import { Fragment, useCallback, useEffect, useState } from 'react';
import { CircleAlert, Copy, Download, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Muted, Problem, Row, Rows } from './forms';
import { agentApi } from '../../lib/chat';

const ROLES = [{ value: 'member', label: 'Member' }, { value: 'viewer', label: 'Viewer' }, { value: 'admin', label: 'Administrator' }];
const roleName = (role) => ROLES.find((r) => r.value === role)?.label || role;

export default function People({ onAsk }) {
  const [data, setData] = useState();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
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
  const resetTwoStep = (person) => onAsk({
    title: `Reset two-step sign-in for ${person.email}?`,
    text: 'For someone who lost their phone. It is turned off for them and they are signed out everywhere.',
    action: 'Reset',
    run: () => act('people/reset-two-step', { id: person.id }),
  });
  // the form under a person's row: { id, what: 'remove' | 'data', data: 'keep' | 'hand' | 'delete', to }
  const [leaving, setLeaving] = useState(null);
  const leave = async (e) => {
    e.preventDefault();
    const { id, what, data: choice, to } = leaving;
    if (await act(`people/${what}`, { id, data: choice, to })) setLeaving(null);
  };
  const suspend = (person) => onAsk({
    title: `Suspend ${person.email}?`,
    text: 'They are signed out, and what they have running stops, until you restore them.',
    action: 'Suspend',
    run: () => act('people/suspend', { id: person.id }),
  });
  const open = (id, what) => setLeaving({ id, what, data: what === 'data' ? 'hand' : 'keep', to: data.me });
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
        <Muted>{leaving.what === 'remove' && 'They are signed out, and what they have running stops. '}{leaving.data === 'delete' && 'All their data is deleted for good after 7 days. Until then it can be undone under Data.'}</Muted>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setLeaving(null)}>Cancel</Button>
          <Button type="submit" variant={leaving.what === 'remove' || leaving.data === 'delete' ? 'destructive' : 'default'} disabled={busy}>{busy && <Spinner data-icon="inline-start"/>}{leaving.what === 'remove' ? 'Remove' : 'Do it'}</Button>
        </div>
      </FieldGroup>
    </form>;
  };
  const copy = () =>navigator.clipboard.writeText(sent.link).then(() => toast('Link copied'), () => toast('Select the link and copy it'));

  if (!data) return error ? <Problem>{error}</Problem> : <Rows/>;
  return <div className="flex flex-col gap-2">
    <div><Button variant="outline" size="sm" nativeButton={false} render={<a href="/agents/api/people/access" download/>}><Download data-icon="inline-start"/>Access list (CSV)</Button></div>
    {data.hostWorkspace ? <Alert><CircleAlert/><AlertTitle>Invitations are off</AlertTitle><AlertDescription>{data.hostWorkspace}</AlertDescription></Alert> : <form onSubmit={invite} className="rounded-xl border bg-card p-4 shadow-xs">
      <FieldGroup className="gap-3">
        <Field><FieldLabel htmlFor="invite-email">Invite by email</FieldLabel><Input id="invite-email" type="email" autoComplete="off" required value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}/></Field>
        <Field><FieldLabel htmlFor="invite-role">Role</FieldLabel>
          <Select value={form.role} onValueChange={(role) => setForm((f) => ({ ...f, role }))} items={ROLES}><SelectTrigger id="invite-role" className="w-full"><SelectValue/></SelectTrigger><SelectContent><SelectGroup>{ROLES.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectGroup></SelectContent></Select></Field>
        <Button type="submit" className="self-end" disabled={busy}>{busy && <Spinner data-icon="inline-start"/>}Invite</Button>
      </FieldGroup>
    </form>}
    <Problem>{error || sent?.problem}</Problem>
    {sent && (sent.mailed ? <Muted>Link mailed to {sent.to}.</Muted> : <div className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-xs">
      <Muted>Pass this link to {sent.to}. It works once.</Muted>
      <div className="flex gap-2"><Input readOnly className="font-mono" aria-label={`Link for ${sent.to}`} value={sent.link} onFocus={(e) => e.target.select()}/><Button variant="outline" onClick={copy}><Copy data-icon="inline-start"/>Copy</Button></div>
    </div>)}
    {data.people.map((p) => <Fragment key={p.id}><Row className="flex-wrap">
      <div className="min-w-0 flex-1 basis-40"><div className="truncate font-medium">{p.name || p.email}</div>{p.name && <div className="truncate text-xs text-muted-foreground">{p.email}</div>}</div>
      {p.suspended && <Badge variant="destructive">Suspended</Badge>}
      {p.id === data.me || p.suspended ? <Badge variant="outline">{roleName(p.role)}</Badge>
        : <Select value={p.role} onValueChange={(role) => act('people/role', { id: p.id, role })} items={ROLES}><SelectTrigger size="sm" disabled={busy} aria-label={`Role of ${p.email}`}><SelectValue/></SelectTrigger><SelectContent><SelectGroup>{ROLES.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectGroup></SelectContent></Select>}
      {p.twoStep && !p.suspended && p.id !== data.me && <Button size="sm" variant="ghost" disabled={busy} aria-label={`Reset two-step sign-in for ${p.email}`} onClick={() => resetTwoStep(p)}>Reset two-step</Button>}
      {!p.suspended && <Button size="sm" variant="ghost" disabled={busy} aria-label={`Password reset link for ${p.email}`} onClick={() => reset(p)}>Reset link</Button>}
      {p.id !== data.me && <>
        {p.suspended ? <Button size="sm" variant="ghost" disabled={busy} aria-label={`Restore ${p.email}`} onClick={() => act('people/restore', { id: p.id })}>Restore</Button>
          : <Button size="sm" variant="ghost" disabled={busy} aria-label={`Suspend ${p.email}`} onClick={() => suspend(p)}>Suspend</Button>}
        <Button size="sm" variant="ghost" disabled={busy} aria-label={`Remove ${p.email}`} onClick={() => open(p.id, 'remove')}>Remove</Button>
      </>}
    </Row>{leaveForm(p)}</Fragment>)}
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
