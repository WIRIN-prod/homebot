'use client';

// OpenCode's model providers: add a known one (key or account sign-in) or your own address and key, test it, choose the default model.
// A saved key never comes back, so its field is empty when editing.
import { useCallback, useEffect, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Problem, Rows } from './forms';
import ModelPicker from './model-picker';
import OpencodeSetup from './opencode-setup';
import SignIn from './signin';
import { agentApi, pairs } from '../../lib/chat';

const COSTS = 'A test sends one short request, which can cost a very small amount.';
const Result = ({ result }) => result && <p role="status" className={`provider-result text-sm break-words ${result.ok ? '' : 'text-destructive'}`}>{result.message}</p>;
const Box = ({ className = '', children }) => <div className={`rounded-xl border bg-card p-4 text-sm shadow-xs ${className}`}>{children}</div>;
const modelLines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
  const at = l.indexOf('=');
  return at < 0 ? { id: l, name: '' } : { id: l.slice(0, at).trim(), name: l.slice(at + 1).trim() };
});

// old: the provider being edited, or null for a new one
function ProviderForm({ old, onDone, onCancel }) {
  const [custom, setCustom] = useState(old ? old.custom : false);
  const [known, setKnown] = useState();
  const [chosen, setChosen] = useState(old && !old.custom ? { id: old.id, name: old.name } : null);
  const [form, setForm] = useState({ name: old?.name || '', kind: old?.kind || 'openai', address: old?.address || '', key: '',
    headers: (old?.headers || []).map((h) => `${h}: `).join('\n'), models: old?.custom ? old.models.map((m) => (m.name && m.name !== m.id ? `${m.id} = ${m.name}` : m.id)).join('\n') : '', fields: {} });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [account, setAccount] = useState(true); // where there is both: sign in, or a key
  const set = (key) => (value) => { setResult(null); setForm((f) => ({ ...f, [key]: value?.target ? value.target.value : value })); };
  useEffect(() => { if (!custom) agentApi('opencode/providers/known').then((r) => setKnown(r.providers), (e) => setError(e.message)); }, [custom]);
  const found = known?.find((p) => p.id === chosen?.id);
  const fields = found?.fields || [];
  const signins = (!custom && found?.signins) || [];
  const signing = signins.length > 0 && (account || !found.key);
  const moved = old?.custom && form.address.trim().replace(/\/+$/, '') !== old.address;

  const body = () => ({ ...(old ? { id: old.id } : {}), key: form.key.trim(), headers: pairs(form.headers, ':'),
    ...(custom ? { custom: true, name: form.name.trim(), kind: form.kind, address: form.address.trim(), models: modelLines(form.models) } : { provider: chosen?.id, fields: form.fields }) });
  async function run(what, to) {
    setBusy(what); setError(''); setResult(null);
    try { return await agentApi(`opencode/providers/${to}`, body()); }
    catch (e) { setError(e.message); }
    finally { setBusy(''); }
  }
  const submit = async (e) => { e.preventDefault(); if (await run('save', 'save')) onDone(); };
  const test = async () => { const r = await run('test', 'test'); if (r) setResult(r); };
  async function readModels() {
    const r = await run('models', 'models');
    if (!r) return;
    const have = new Set(modelLines(form.models).map((m) => m.id));
    const more = r.models.filter((m) => !have.has(m.id)).map((m) => (m.name && m.name !== m.id ? `${m.id} = ${m.name}` : m.id));
    setForm((f) => ({ ...f, models: [f.models.trim(), ...more].filter(Boolean).join('\n') }));
  }
  const ready = custom || (chosen && known);
  const how = signins.length > 0 && found.key && <ToggleGroup variant="outline" value={[signing ? 'account' : 'key']} onValueChange={([v]) => v && setAccount(v === 'account')} aria-label="Sign in or key">
    <ToggleGroupItem value="account" className="aria-pressed:border-sidebar-primary">Sign in</ToggleGroupItem><ToggleGroupItem value="key" className="aria-pressed:border-sidebar-primary">API key</ToggleGroupItem>
  </ToggleGroup>;
  const name = !custom && chosen && <div className="flex items-center gap-2"><b className="min-w-0 flex-1 truncate font-medium">{chosen.name}</b>{!old && <Button type="button" size="sm" variant="ghost" onClick={() => setChosen(null)}>Change</Button>}</div>;

  if (signing) return <div className="add-provider flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs">
    {name}{how}
    <SignIn key={chosen.id} provider={chosen.id} methods={signins} onDone={onDone} onCancel={onCancel}/>
  </div>;

  return <form onSubmit={submit} className="add-provider rounded-xl border bg-card p-4 shadow-xs">
    <FieldGroup className="gap-3">
      {!old && <ToggleGroup variant="outline" value={[custom ? 'custom' : 'known']} onValueChange={([v]) => { if (v) { setCustom(v === 'custom'); setError(''); setResult(null); } }} aria-label="Kind of provider">
        <ToggleGroupItem value="known" className="aria-pressed:border-sidebar-primary">Known provider</ToggleGroupItem><ToggleGroupItem value="custom" className="aria-pressed:border-sidebar-primary">Own address</ToggleGroupItem>
      </ToggleGroup>}
      {!custom && chosen && !known && !error && <Rows/>}
      {!custom && !chosen && (known ? <Command label="Search providers" className="rounded-lg border">
        <CommandInput placeholder={`Search ${known.length} providers…`}/>
        <CommandList className="max-h-56"><CommandEmpty>No provider matches. Use “Own address”.</CommandEmpty>
          {known.map((p) => <CommandItem key={p.id} value={p.id} keywords={[p.name]} onSelect={() => setChosen(p)}>{p.name}</CommandItem>)}
        </CommandList>
      </Command> : !error && <Rows/>)}
      {name}{how}
      {custom && <>
        <Field><FieldLabel htmlFor="provider-name">Name</FieldLabel><Input id="provider-name" value={form.name} onChange={set('name')} placeholder="Company gateway" required/></Field>
        <ToggleGroup variant="outline" value={[form.kind]} onValueChange={([v]) => v && set('kind')(v)} aria-label="Kind of API">
          <ToggleGroupItem value="openai" className="aria-pressed:border-sidebar-primary">OpenAI-compatible</ToggleGroupItem><ToggleGroupItem value="anthropic" className="aria-pressed:border-sidebar-primary">Anthropic-compatible</ToggleGroupItem>
        </ToggleGroup>
        <Field><FieldLabel htmlFor="provider-address">API address</FieldLabel><Input id="provider-address" type="url" className="font-mono" value={form.address} onChange={set('address')} placeholder="https://example.com/v1" required/></Field>
      </>}
      {ready && <>
        <Field><FieldLabel htmlFor="provider-key">Key</FieldLabel><Input id="provider-key" type="password" className="font-mono" value={form.key} onChange={set('key')} autoComplete="new-password" spellCheck={false}
          required={!custom && !old?.hasKey} placeholder={old?.hasKey && !moved ? 'Leave empty to keep the saved one' : ''}/>
          {moved && old.hasKey && <FieldDescription>The address changed, so type the key again.</FieldDescription>}</Field>
        {!custom && fields.map((f) => <Field key={f.key}><FieldLabel htmlFor={`provider-${f.key}`}>{f.title}</FieldLabel>
          <Input id={`provider-${f.key}`} value={form.fields[f.key] || ''} onChange={(e) => set('fields')({ ...form.fields, [f.key]: e.target.value })} placeholder={old ? 'Leave empty to keep it' : f.placeholder} required={!old && f.required}/></Field>)}
        <Field><FieldLabel htmlFor="provider-headers">Extra headers (optional)</FieldLabel><Textarea id="provider-headers" className="font-mono" value={form.headers} onChange={set('headers')} placeholder="X-Team: value (one per line)" autoComplete="off" spellCheck={false}/>
          {old?.headers.length > 0 && <FieldDescription>A header without a value keeps the saved one.</FieldDescription>}</Field>
      </>}
      {custom && <Field><FieldLabel htmlFor="provider-models">Models</FieldLabel><Textarea id="provider-models" className="max-h-40 font-mono" value={form.models} onChange={set('models')} placeholder="model-id (one per line, or model-id = Shown name)" spellCheck={false} required/>
        <Button busy={busy === 'models'} type="button" size="sm" variant="outline" className="self-start" disabled={!!busy} onClick={readModels}>Read from the address</Button></Field>}
      <Problem>{error}</Problem>
      <Result result={result}/>
      <div className="flex flex-wrap justify-end gap-2">
        {ready && <Button busy={busy === 'test'} type="button" variant="outline" className="mr-auto" disabled={!!busy} onClick={test}>Test</Button>}
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button busy={busy === 'save'} type="submit" disabled={!!busy || !ready}>Save</Button>
      </div>
      {ready && <FieldDescription>{COSTS}</FieldDescription>}
    </FieldGroup>
  </form>;
}

const MISSING = 'OpenCode is not set up on this server, so it has no providers to show.'; // the agent service has no OpenCode
export default function Providers({ onAsk }) {
  const [data, setData] = useState();
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null); // 'new', a provider, or null
  const [busy, setBusy] = useState('');
  const [results, setResults] = useState({});
  const load = useCallback(() => agentApi('opencode/providers').then((d) => { setData(d); setError(''); }, (e) => setError(e.status === 404 ? MISSING : e.message)), []);
  useEffect(() => { load(); }, [load]);
  async function act(what, work) {
    setBusy(what); setError('');
    try { await work(); } catch (e) { setError(e.message); }
    setBusy('');
  }
  const test = (p) => act(`test:${p.id}`, async () => {
    const result = await agentApi('opencode/providers/test', { id: p.id });
    setResults((r) => ({ ...r, [p.id]: result }));
  });
  const remove = (p) => act(`remove:${p.id}`, async () => {
    const { uses } = await agentApi(`opencode/providers/uses?id=${encodeURIComponent(p.id)}`);
    const still = uses.length ? `Still using it: ${uses.slice(0, 8).join(', ')}${uses.length > 8 ? ` and ${uses.length - 8} more` : ''}. Choose another model for them.` : 'Nothing uses it now.';
    onAsk({ title: `Remove ${p.name}?`, text: `Its saved key and sign-ins are deleted. ${still}`, action: 'Remove', run: () => act(`remove:${p.id}`, async () => { await agentApi('opencode/providers/remove', { id: p.id }); await load(); }) });
  });
  const account = (what, c) => act(`account:${c.id}`, async () => { await agentApi(`opencode/providers/accounts/${what}`, { id: c.id }); setResults({}); await load(); });
  const signOut = (p, c) => onAsk({ title: `Remove the account “${c.label}”?`, text: `${p.name} is signed out of it here.`, action: 'Remove', run: () => account('remove', c) });
  const models = [{ value: '', label: 'Not set (OpenCode picks)' }, ...(data?.providers || []).flatMap((p) => p.models.map((m) => ({ value: `${p.id}/${m.id}`, label: m.name, group: p.name })))];
  const usual = data && (models.find((m) => m.value === data.model)?.label || data.model);

  return <div className="providers flex flex-col gap-2">
    <OpencodeSetup provider="opencode" onReady={load}/>
    <Problem onRetry={data ? undefined : load} action={error === MISSING && <Button size="xs" variant="outline" busy={busy === 'install'} disabled={!!busy} onClick={() => act('install', async () => { await agentApi('opencode/install', {}); await load(); })}>Set up OpenCode</Button>}>{error}</Problem>
    {!data && !error && <Rows/>}
    {data && !data.installed && <Button size="sm" variant="outline" className="self-start" onClick={load}>Show providers</Button>}
    {data?.installed && <>
      {!editing && <Button size="sm" className="self-start" onClick={() => setEditing('new')}><Plus data-icon="inline-start"/>Add provider</Button>}
      {editing && <ProviderForm key={editing.id || 'new'} old={editing === 'new' ? null : editing} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); setResults({}); load(); }}/>}
      {data.providers.length === 0 && !editing && <p className="text-muted-foreground text-sm">No provider yet. OpenCode needs one, and its key, before it can answer.</p>}
      {data.providers.length > 0 && <Box className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">Default model</span>
        <ModelPicker name="Default model" models={models} model={data.model} label={usual || 'Not set'} onEffort={() => {}}
          onPick={(model) => act('default', async () => { await agentApi('opencode/providers/default', { model }); await load(); })}/>
      </Box>}
      {data.providers.map((p) => <Box key={p.id} className="config-provider flex flex-col gap-2 py-2">
        <div className="flex min-h-11 items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5"><b className="truncate font-medium">{p.name}</b>{p.custom && <Badge variant="outline">Own address</Badge>}{p.hasKey && <Badge variant="secondary">Key saved</Badge>}{p.credentials.some((c) => c.type !== 'key') && <Badge variant="secondary">Signed in</Badge>}</div>
            {p.address && <div className="truncate font-mono text-xs text-muted-foreground" title={p.address}>{p.address}</div>}
          </div>
          {!p.credentials.some((c) => c.active && c.type !== 'key') && <Button busy={busy === `test:${p.id}`} size="sm" variant="outline" disabled={!!busy} onClick={() => test(p)} title={COSTS}>Test</Button>}
          {p.editable && <Button variant="ghost" size="icon-sm" disabled={!!busy} onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`} title="Edit"><Pencil/></Button>}
          <Button variant="ghost" size="icon-sm" disabled={!!busy} onClick={() => remove(p)} aria-label={`Remove ${p.name}`} title="Remove"><Trash2/></Button>
        </div>
        {(p.credentials.length > 1 || p.credentials.some((c) => c.type !== 'key')) && <ul className="accounts flex flex-col gap-1" aria-label={`Accounts of ${p.name}`}>
          {p.credentials.map((c) => <li key={c.id} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate">{c.label} <span className="text-xs text-muted-foreground">{c.type === 'key' ? 'key' : 'account'}</span></span>
            {c.active ? <Badge variant="outline">In use</Badge> : <Button size="sm" variant="outline" disabled={!!busy} onClick={() => account('activate', c)}>Use</Button>}
            <Button variant="ghost" size="icon-sm" disabled={!!busy} onClick={() => signOut(p, c)} aria-label={`Remove account ${c.label}`} title="Remove account"><Trash2/></Button>
          </li>)}
        </ul>}
        <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">{p.models.length} {p.models.length === 1 ? 'model' : 'models'}</summary>
          <ul className="mt-1 max-h-40 overflow-auto">{p.models.map((m) => <li key={m.id} className="truncate">{m.name}</li>)}</ul></details>
        <Result result={results[p.id]}/>
      </Box>)}
      <p className="text-xs text-muted-foreground">Keys stay on the server, in OpenCode’s own store, and are never shown again. OpenCode in a terminal here uses the same ones.</p>
    </>}
  </div>;
}
