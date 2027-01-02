'use client';

// Your account: name, password, two-step sign-in, and where you are signed in.
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import AgentAccounts from './agent-accounts';
import { Problem, Row, Rows } from './forms';
import TwoStep from './two-step';
import { READS } from './reads-notice';
import { agentApi, ago } from '../../lib/chat';
import { device } from '../../lib/device';

const Heading = ({ children }) => <h2 className="mt-3 text-sm font-semibold">{children}</h2>;

export default function Account({ onAsk }) {
  const [data, setData] = useState();
  const [name, setName] = useState('');
  const [passwords, setPasswords] = useState({ password: '', next: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    try { const found = await agentApi('account'); setData(found); setName(found.name); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const act = async (path, body, done) => {
    setBusy(path); setError('');
    try { await agentApi(path, body); if (done) toast(done); await load(); return true; }
    catch (e) { setError(e.message); return false; }
    finally { setBusy(''); }
  };
  const submit = (e, run) => { e.preventDefault(); run(); };
  const password = (key) => ({ type: 'password', required: true, value: passwords[key], onChange: (e) => setPasswords((p) => ({ ...p, [key]: e.target.value })) });

  if (!data) return error ? <Problem onRetry={() => { setError(''); load(); }}>{error}</Problem> : <Rows/>;
  return <div className="flex flex-col gap-2">
    <Problem>{error}</Problem>
    <div className="flex items-center gap-3 rounded-xl border bg-card p-4">
      <span className="grid size-11 shrink-0 place-items-center rounded-full bg-sidebar-accent text-lg font-semibold uppercase text-sidebar-accent-foreground">{(data.name || data.email).slice(0,1)}</span>
      <div className="min-w-0"><h2 className="truncate font-semibold">{data.name || data.email}</h2><p className="text-xs text-muted-foreground">{data.sessions.length} active {data.sessions.length === 1 ? 'session' : 'sessions'}</p></div>
    </div>
    <form onSubmit={(e) => submit(e, () => act('account/name', { name }, 'Name saved'))} className="rounded-xl border bg-card p-4 shadow-xs">
      <FieldGroup className="gap-3">
        <Field><FieldLabel htmlFor="account-name">Name</FieldLabel><Input id="account-name" maxLength={100} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)}/></Field>
        <div className="flex items-center gap-3"><span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{data.email}</span><Button busy={busy === 'account/name'} type="submit" disabled={!!busy || name.trim() === data.name}>Save name</Button></div>
      </FieldGroup>
    </form>
    <Heading>Password</Heading>
    <form onSubmit={(e) => submit(e, async () => { if (await act('account/password', passwords, 'Password changed')) setPasswords({ password: '', next: '' }); })} className="rounded-xl border bg-card p-4 shadow-xs">
      <FieldGroup className="gap-3">
        <Field><FieldLabel htmlFor="account-password">Current password</FieldLabel><Input id="account-password" autoComplete="current-password" {...password('password')}/></Field>
        <Field><FieldLabel htmlFor="account-next">New password, at least 12 characters</FieldLabel><Input id="account-next" autoComplete="new-password" minLength={12} {...password('next')}/></Field>
        <Button busy={busy === 'account/password'} type="submit" className="self-end" disabled={!!busy}>Change password</Button>
      </FieldGroup>
    </form>
    <Heading>Two-step sign-in</Heading>
    <TwoStep onAsk={onAsk}/>
    <AgentAccounts heading={Heading}/>
    <Heading>Your chats</Heading>
    <p className="reads-note text-sm text-muted-foreground">{READS}</p>
    <Heading>Signed in</Heading>
    {data.sessions.map((s) => <Row key={s.id}>
      <div className="min-w-0 flex-1"><div className="truncate font-medium">{device(s.agent)}</div>
        <div className="truncate text-xs text-muted-foreground">{s.address} · {s.current ? 'in use now' : `last used ${ago(Date.parse(s.seen), Date.now())} ago`.replace('now ago', 'just now')}</div></div>
      {s.current ? <Badge variant="outline">This one</Badge>
        : <Button size="sm" variant="ghost" disabled={!!busy} aria-label={`End the session on ${device(s.agent)}`} onClick={() => act('account/sessions/end', { id: s.id })}>End</Button>}
    </Row>)}
    {data.sessions.length > 1 && <Button variant="outline" className="self-start" disabled={!!busy} onClick={() => onAsk({ title: 'End all other sessions?', text: 'Every other browser and phone is signed out. This one stays.', action: 'End them', run: () => act('account/sessions/end-others', {}) })}>End all others</Button>}
  </div>;
}
