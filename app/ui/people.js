'use client';

// Who has an account, and who is invited. For an organisation administrator; anyone else is told so.
import { useCallback, useEffect, useState } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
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
  const copy = () => navigator.clipboard.writeText(sent.link).then(() => toast('Link copied'), () => toast('Select the link and copy it'));

  if (!data) return error ? <Problem>{error}</Problem> : <Rows/>;
  return <div className="flex flex-col gap-2">
    <form onSubmit={invite} className="rounded-xl border bg-card p-4 shadow-xs">
      <FieldGroup className="gap-3">
        <Field><FieldLabel htmlFor="invite-email">Invite by email</FieldLabel><Input id="invite-email" type="email" autoComplete="off" required value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}/></Field>
        <Field><FieldLabel htmlFor="invite-role">Role</FieldLabel>
          <Select value={form.role} onValueChange={(role) => setForm((f) => ({ ...f, role }))} items={ROLES}><SelectTrigger id="invite-role" className="w-full"><SelectValue/></SelectTrigger><SelectContent><SelectGroup>{ROLES.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectGroup></SelectContent></Select></Field>
        <Button type="submit" className="self-end" disabled={busy}>{busy && <Spinner data-icon="inline-start"/>}Invite</Button>
      </FieldGroup>
    </form>
    <Problem>{error || sent?.problem}</Problem>
    {sent && (sent.mailed ? <Muted>Link mailed to {sent.to}.</Muted> : <div className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-xs">
      <Muted>Pass this link to {sent.to}. It works once.</Muted>
      <div className="flex gap-2"><Input readOnly className="font-mono" aria-label={`Link for ${sent.to}`} value={sent.link} onFocus={(e) => e.target.select()}/><Button variant="outline" onClick={copy}><Copy data-icon="inline-start"/>Copy</Button></div>
    </div>)}
    {data.people.map((p) => <Row key={p.id} className="flex-wrap">
      <div className="min-w-0 flex-1 basis-40"><div className="truncate font-medium">{p.name || p.email}</div>{p.name && <div className="truncate text-xs text-muted-foreground">{p.email}</div>}</div>
      <Badge variant="outline">{roleName(p.role)}</Badge>
      {p.twoStep && p.id !== data.me && <Button size="sm" variant="ghost" disabled={busy} aria-label={`Reset two-step sign-in for ${p.email}`} onClick={() => resetTwoStep(p)}>Reset two-step</Button>}
      <Button size="sm" variant="ghost" disabled={busy} aria-label={`Password reset link for ${p.email}`} onClick={() => reset(p)}>Reset link</Button>
    </Row>)}
    {data.invitations.map((i) => <Row key={i.id}>
      <div className="min-w-0 flex-1"><div className="truncate">{i.email}</div><div className="text-xs text-muted-foreground">Invited, until {new Date(i.expires).toLocaleDateString()}</div></div>
      <Badge variant="outline">{roleName(i.role)}</Badge>
      <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={`Cancel the invitation for ${i.email}`} title="Cancel invitation" onClick={() => act('invitations/cancel', { id: i.id })}><Trash2/></Button>
    </Row>)}
  </div>;
}
