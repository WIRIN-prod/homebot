'use client';

// Stored secrets: yours, and those of the teams, projects, apps and organisation you look after. Names, who can use
// each and when it was last used; a value is set or replaced, never shown.
import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Muted, Problem, Rows } from './forms';
import { agentApi, ago } from '../../lib/chat';

const key = (s) => `${s.kind} ${s.owner}`;
// a password field has one line, and some secrets (a private key) have more
const Value = (props) => <Textarea rows={2} className="font-mono [-webkit-text-security:disc]" autoComplete="off" spellCheck={false} required {...props}/>;

function Secret({ secret, busy, onSave, onRemove }) {
  const [value, setValue] = useState(null); // null: not being replaced
  const id = `${key(secret)} ${secret.name}`;
  return <li className="secret-row rounded-xl border bg-card px-4 py-2 text-sm shadow-xs">
    <div className="flex min-h-9 items-center gap-2">
      <span className="min-w-0 flex-1 font-mono wrap-anywhere">{secret.name}</span>
      <Button size="sm" variant="outline" disabled={busy} aria-expanded={value !== null} onClick={() => setValue(value === null ? '' : null)}>Replace</Button>
      <Button size="icon-sm" variant="ghost" disabled={busy} aria-label={`Remove ${secret.name}`} title="Remove" onClick={onRemove}><Trash2/></Button>
    </div>
    <p className="text-xs text-muted-foreground">{secret.who} {secret.used ? `Last used ${ago(Date.parse(secret.used), Date.now()).replace(/^now$/, 'just now').replace(/(\d.*)$/, '$1 ago')}.` : 'Never used.'}</p>
    {value !== null && <form className="mt-2 flex items-end gap-2" onSubmit={async (e) => { e.preventDefault(); if (await onSave(value)) setValue(null); }}>
      <Value aria-label={`New value of ${secret.name}`} id={id} value={value} onChange={(e) => setValue(e.target.value)}/>
      <Button type="submit" size="sm" disabled={busy}>Save</Button>
    </form>}
  </li>;
}

// `team`: only its own and its projects', as the Teams screen shows them
export default function Secrets({ onAsk, team }) {
  const [data, setData] = useState();
  const [form, setForm] = useState({ place: '', name: '', value: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => agentApi('secrets').then(setData, (e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const send = async (path, body, done) => {
    setBusy(true); setError('');
    try { await agentApi(path, body); toast(done); await load(); return true; }
    catch (e) { setError(e.message); return false; }
    finally { setBusy(false); }
  };

  if (!data) return error ? <Problem>{error}</Problem> : <Rows/>;
  const theirs = (s) => !team || (s.kind === 'team' && s.owner === team.id) || (s.kind === 'project' && team.projects.some((p) => p.id === s.owner));
  const places = data.places.filter(theirs), secrets = data.secrets.filter(theirs);
  const items = places.map((p) => ({ value: key(p), label: p.label }));
  const place = places.find((p) => key(p) === form.place) || places[0];
  const groups = new Map();
  for (const s of secrets) groups.set(key(s), [...groups.get(key(s)) || [], s]);
  const add = async (e) => {
    e.preventDefault();
    if (await send('secrets', { kind: place.kind, owner: place.owner, name: form.name.trim(), value: form.value }, 'Secret saved')) setForm((f) => ({ ...f, name: '', value: '' }));
  };
  return <div className="flex flex-col gap-3">
    <Muted>A value cannot be shown again. An agent or program that is given a secret can read it, and could send it elsewhere: give each only what it needs.</Muted>
    <Problem>{error}</Problem>
    {!secrets.length && <Muted>Nothing stored yet.</Muted>}
    {[...groups].map(([group, list]) => <section key={group} aria-label={list[0].label} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold wrap-anywhere">{list[0].label}</h3>
      <ul className="flex flex-col gap-2">{list.map((s) => <Secret key={s.name} secret={s} busy={busy}
        onSave={(value) => send('secrets', { kind: s.kind, owner: s.owner, name: s.name, value }, 'Secret replaced')}
        onRemove={() => onAsk({ title: `Remove ${s.name}?`, text: 'What uses it stops working until it is set again.', action: 'Remove', run: () => send('secrets/remove', { kind: s.kind, owner: s.owner, name: s.name }, 'Secret removed') })}/>)}</ul>
    </section>)}
    {place && <form onSubmit={add} aria-label="Add a secret" className="rounded-xl border bg-card p-4 shadow-xs">
      <FieldGroup className="gap-3">
        <Field><FieldLabel htmlFor="secret-place">For</FieldLabel>
          <Select value={key(place)} onValueChange={(v) => setForm((f) => ({ ...f, place: v }))} items={items}>
            <SelectTrigger id="secret-place" className="w-full"><SelectValue/></SelectTrigger>
            <SelectContent><SelectGroup>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
          </Select>
          <FieldDescription>{place.who}</FieldDescription></Field>
        <Field><FieldLabel htmlFor="secret-name">Name</FieldLabel><Input id="secret-name" className="font-mono" required maxLength={100} autoComplete="off" autoCapitalize="none" spellCheck={false} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder={place.kind === 'app' ? 'weather-key' : 'GH_TOKEN'}/></Field>
        <Field><FieldLabel htmlFor="secret-value">Value</FieldLabel><Value id="secret-value" value={form.value} onChange={(e) => setForm((f) => ({ ...f, value: e.target.value }))}/>
          <FieldDescription>A name already in use there is replaced.</FieldDescription></Field>
        <Button type="submit" className="self-end" disabled={busy}>{busy && <Spinner data-icon="inline-start"/>}Save secret</Button>
      </FieldGroup>
    </form>}
  </div>;
}
