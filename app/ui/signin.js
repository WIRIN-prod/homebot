'use client';

// Signing in to a provider with an account: choose how, fill what it asks, open the link, then wait or paste.
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Problem } from './forms';
import { agentApi } from '../../lib/chat';

const valueOf = (f, answers) => answers[f.key] ?? f.default;
const visible = (fields, answers) => fields.filter((f) => (f.when || []).every((w) => (valueOf(fields.find((x) => x.key === w.key) || { key: w.key }, answers) === w.value) === (w.op === 'eq')));

function Question({ field: f, value, onChange }) {
  const id = `signin-${f.key}`;
  if (f.type === 'external') return <p className="text-sm">{f.url && <a className="underline" href={f.url} target="_blank" rel="noreferrer">{f.title}</a>}</p>;
  const items = f.options?.map((o) => ({ value: o.value, label: o.label }));
  let control;
  if (f.type === 'boolean') control = <Switch id={id} checked={!!value} onCheckedChange={onChange}/>;
  else if (f.type === 'multiselect') control = <ToggleGroup multiple variant="outline" className="flex-wrap" value={value || []} onValueChange={onChange} aria-label={f.title}>
    {f.options.map((o) => <ToggleGroupItem key={o.value} value={o.value} className="aria-pressed:border-sidebar-primary">{o.label}</ToggleGroupItem>)}
  </ToggleGroup>;
  else if (items?.length && !f.custom) control = <Select value={value ?? null} onValueChange={onChange} items={items}>
    <SelectTrigger id={id} className="w-full"><SelectValue placeholder="Choose one"/></SelectTrigger>
    <SelectContent><SelectGroup>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
  else control = <>
    <Input id={id} type={f.type === 'string' ? 'text' : 'number'} list={items?.length ? `${id}-options` : undefined} value={value ?? ''} onChange={(e) => onChange(e.target.value)} placeholder={f.placeholder} required={f.required && f.default === undefined} autoComplete="off" spellCheck={false}/>
    {items?.length > 0 && <datalist id={`${id}-options`}>{items.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}</datalist>}
  </>;
  return <Field><FieldLabel htmlFor={id}>{f.title}</FieldLabel>{control}{f.description && <FieldDescription>{f.description}</FieldDescription>}</Field>;
}

// directory: the project whose MCP server this is; a model provider has none
export default function SignIn({ provider, directory, methods, onDone, onCancel }) {
  const [id, setId] = useState(methods[0].id);
  const [answers, setAnswers] = useState({});
  const [label, setLabel] = useState('');
  const [attempt, setAttempt] = useState(null);
  const [state, setState] = useState({ status: 'pending' });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(null); // cancelled if the form goes away, so it does not hold its port
  const method = methods.find((m) => m.id === id) || methods[0];
  const at = attempt && { provider, attemptID: attempt.attemptID, type: attempt.type, directory };
  const stop = () => { if (running.current) agentApi('opencode/providers/signin/cancel', running.current).catch(() => {}); running.current = null; };
  useEffect(() => stop, []);

  useEffect(() => {
    if (!attempt) return;
    let timer, over = false;
    async function look() {
      let next;
      try { next = await agentApi('opencode/providers/signin/status', running.current); }
      catch (e) { if (!over) { setError(e.message); timer = setTimeout(look, 4000); } return; }
      if (over) return;
      setError(''); setState(next);
      if (next.status === 'pending') timer = setTimeout(look, 2000);
      else { running.current = null; if (next.status === 'complete') onDone(); }
    }
    timer = setTimeout(look, 1000);
    return () => { over = true; clearTimeout(timer); };
  }, [attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const a = await agentApi('opencode/providers/signin/start', { provider, directory, method: method.id, answers, label, ...(method.command ? { command: method.command } : {}) });
      if (a.done) return onDone();
      running.current = { provider, directory, attemptID: a.attemptID, type: a.type };
      setState({ status: 'pending' }); setCode(''); setAttempt(a);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function paste(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try { await agentApi('opencode/providers/signin/complete', { ...at, code }); setCode(''); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  const back = () => { stop(); setAttempt(null); setError(''); };
  const close = () => { stop(); onCancel(); };
  const over = attempt && state.status !== 'pending' && state.status !== 'complete';
  const asksPaste = attempt && (attempt.paste || attempt.mode === 'code');

  if (!attempt) return <form onSubmit={start} className="signin">
    <FieldGroup className="gap-3">
      {methods.length > 1 && <ToggleGroup variant="outline" className="flex-wrap" value={[method.id]} onValueChange={([v]) => { if (v) { setId(v); setAnswers({}); setError(''); } }} aria-label="How to sign in">
        {methods.map((m) => <ToggleGroupItem key={m.id} value={m.id} className="aria-pressed:border-sidebar-primary">{m.label}</ToggleGroupItem>)}
      </ToggleGroup>}
      {visible(method.fields, answers).map((f) => <Question key={f.key} field={f} value={valueOf(f, answers)} onChange={(v) => setAnswers((a) => ({ ...a, [f.key]: v }))}/>)}
      <Field><FieldLabel htmlFor="signin-label">Account name (optional)</FieldLabel><Input id="signin-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Work"/></Field>
      {method.command && <Field><FieldLabel>This runs on the server, with your user’s rights</FieldLabel><pre className="overflow-auto rounded-lg border p-2 font-mono text-xs">{method.command.join(' ')}</pre></Field>}
      <Problem>{error}</Problem>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
        <Button type="submit" disabled={busy}>{busy && <Spinner data-icon="inline-start"/>}{method.command ? 'Run this command' : method.type === 'external' ? 'Connect' : 'Sign in'}</Button>
      </div>
    </FieldGroup>
  </form>;

  return <form onSubmit={paste} className="signin">
    <FieldGroup className="gap-3">
      {!over && <>
        {attempt.notice && <p className="text-sm break-words">{attempt.notice}</p>}
        {attempt.serverOnly && <p className="text-sm text-destructive">This way needs a browser on the server itself: the provider sends it back to 127.0.0.1 there. From another computer it will not finish.</p>}
        {attempt.url && <a className="text-sm underline break-all" href={attempt.url} target="_blank" rel="noreferrer">Open the sign-in page</a>}
        {attempt.instructions && <p className="signin-instructions font-mono text-sm break-words">{attempt.instructions}</p>}
        {asksPaste && <Field><FieldLabel htmlFor="signin-code">{attempt.mode === 'code' ? 'Code from the page' : 'Address the browser ended on'}</FieldLabel>
          <Input id="signin-code" type="password" className="font-mono" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false}/>
          {attempt.mode !== 'code' && <FieldDescription>On another computer than the server, the page you are sent to after agreeing will not load (its address starts with 127.0.0.1 or localhost). That is expected: copy the whole address from the address bar and paste it here.</FieldDescription>}</Field>}
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner/>{state.message || 'Waiting for the sign-in…'}</p>
      </>}
      {over && <p role="status" className="signin-result text-sm text-destructive break-words">{state.message || 'The sign-in did not finish.'}</p>}
      <Problem>{error}</Problem>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" className="mr-auto" onClick={back}>{over ? 'Start again' : 'Back'}</Button>
        <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
        {asksPaste && !over && <Button type="submit" disabled={busy || !code.trim()}>{busy && <Spinner data-icon="inline-start"/>}Finish</Button>}
      </div>
    </FieldGroup>
  </form>;
}
