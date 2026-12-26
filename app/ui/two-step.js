'use client';

// Your two-step sign-in, and for an administrator whether everyone must have it.
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Muted, Problem, Row, Rows } from './forms';
import TwoStepSetup, { RecoveryCodes } from './two-step-setup';
import { agentApi } from '../../lib/chat';

const ASKS = { off: ['Turn off', 'destructive'], codes: ['Make new codes', 'default'] };

export default function TwoStep({ onAsk }) {
  const [data, setData] = useState();
  const [open, setOpen] = useState(''); // 'setup' | 'off' | 'codes'
  const [form, setForm] = useState({ password: '', code: '' });
  const [codes, setCodes] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setData(await agentApi('two-step')); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const show = (what) => { setOpen(what); setError(''); setCodes(null); setForm({ password: '', code: '' }); };
  const done = () => { show(''); load(); };
  const act = async (path, body) => {
    setBusy(true); setError('');
    try { return await agentApi(path, body); }
    catch (e) { setError(e.message); return null; }
    finally { setBusy(false); }
  };
  async function submit(e) {
    e.preventDefault();
    const result = await act(`two-step/${open}`, form);
    if (!result) return;
    if (result.codes) setCodes(result.codes); else done();
  }
  const require = (on) => onAsk({
    title: on ? 'Require two-step sign-in?' : 'Stop requiring two-step sign-in?',
    text: on ? 'Anyone without it has to set it up before they can do anything else, those signed in now too.' : 'People keep theirs on, and may turn it off.',
    action: on ? 'Require it' : 'Stop requiring it',
    run: async () => { if (await act('two-step/require', { on })) await load(); },
  });

  if (!data) return error ? <Problem>{error}</Problem> : <Rows n={2}/>;
  const field = (name) => ({ value: form[name], onChange: (e) => setForm((f) => ({ ...f, [name]: e.target.value })) });
  return <div className="flex flex-col gap-2">
    <Row><div className="min-w-0 flex-1"><div className="font-medium">Two-step sign-in is {data.on ? 'on' : 'off'}</div>
      <div className="text-xs text-muted-foreground">{data.on ? `${data.left} recovery codes left` : 'A code from your phone, as well as your password'}</div></div></Row>
    {!data.on && open !== 'setup' && <Button className="self-start" onClick={() => show('setup')}>Set it up</Button>}
    {open === 'setup' && <div className="rounded-xl border bg-card p-4 shadow-xs"><TwoStepSetup onDone={done}/></div>}
    {data.on && !open && <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => show('codes')}>New recovery codes</Button>
      <Button variant="outline" onClick={() => show('off')}>Turn off</Button>
    </div>}
    {codes && <div className="rounded-xl border bg-card p-4 shadow-xs"><RecoveryCodes codes={codes} onDone={done}/></div>}
    {ASKS[open] && !codes && <form onSubmit={submit} className="rounded-xl border bg-card p-4 shadow-xs">
      <FieldGroup className="gap-3">
        <Field><FieldLabel htmlFor="two-step-password">Password</FieldLabel><Input id="two-step-password" type="password" autoComplete="current-password" required {...field('password')}/></Field>
        <Field><FieldLabel htmlFor="two-step-proof">Code from the app, or a recovery code</FieldLabel><Input id="two-step-proof" autoComplete="one-time-code" required {...field('code')}/></Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => show('')}>Cancel</Button>
          <Button type="submit" variant={ASKS[open][1]} disabled={busy}>{busy && <Spinner data-icon="inline-start"/>}{ASKS[open][0]}</Button>
        </div>
      </FieldGroup>
    </form>}
    <Problem>{error}</Problem>
    {data.admin && <Row><div className="min-w-0 flex-1"><div className="font-medium">{data.required ? 'Everyone must use it' : 'It is each person’s choice'}</div></div>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => require(!data.required)}>{data.required ? 'Stop requiring it' : 'Require it for everyone'}</Button></Row>}
    {data.admin && !data.on && !data.required && <Muted>Turn on your own before requiring it of others.</Muted>}
  </div>;
}
