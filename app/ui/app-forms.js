'use client';

// The forms of one app (schedule, webhook, settings, secrets), used by its Settings tab and by the canvas's panel.
// act(name, fn) runs a change, then reloads and shows what went wrong.
import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { agentApi } from '../../lib/chat';
import { sayCron } from '../../lib/canvas';

// the app's own addresses, on the host name Homebot is open at: a port of its own, and <app>.<name> where there is a name
export function addresses(app) {
  const { hostname, host } = window.location;
  return { port: `https://${hostname}:${app.port}/`, name: /^[\d.]+$|^\[/.test(hostname) ? '' : `https://${app.id}.${host}/` };
}

const PRESETS = [['', 'Manual only'], ['0 * * * *', 'Every hour'], ['*/15 * * * *', 'Every 15 minutes'], ['0 9 * * *', 'Daily at 09:00'], ['0 9 * * 1-5', 'Weekdays at 09:00']];

// one flow's schedule
export function Schedule({ app, flow, title, busy, act }) {
  const saved = app.schedules?.[flow];
  const [cron, setCron] = useState(saved?.cron || '');
  const zone = saved?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  return <section className="app-schedule flex flex-col gap-2" aria-label={title}><h3 className="text-sm font-medium">{title}</h3>
    <p className="text-sm text-muted-foreground">{sayCron(cron)}{cron ? `, ${zone}` : ''}</p>
    <ToggleGroup variant="outline" size="sm" className="flex-wrap" value={[cron]} onValueChange={([v]) => v !== undefined && setCron(v)} aria-label="Schedule presets">{PRESETS.map(([c, l]) => <ToggleGroupItem key={l} value={c}>{l}</ToggleGroupItem>)}</ToggleGroup>
    <div className="flex gap-2"><Input aria-label="Cron" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 9 * * *  (empty for manual only)"/>
      <Button variant="outline" disabled={busy === 'sched' || cron === (saved?.cron || '')} onClick={() => act('sched', () => agentApi(`apps/${app.id}/schedule`, { flow, cron, timezone: zone }))}>Save schedule</Button></div></section>;
}

export function Webhook({ app, busy, act }) {
  const [copied, setCopied] = useState(false);
  const url = app.hook ? `${window.location.origin}/hooks/${app.id}/${app.hook}` : '';
  return <section className="app-hook flex flex-col gap-2" aria-label="Webhook">
    <label className="flex w-fit items-center gap-2 text-sm font-medium">Webhook<Switch checked={!!app.hook} disabled={busy === 'hook'} onCheckedChange={(on) => act('hook', () => agentApi(`apps/${app.id}/hook`, { on }))} aria-label="Webhook"/></label>
    <p className="text-sm text-muted-foreground">Another program or device can start this app by sending a POST to its address. Anyone who has the address can start it, so keep it private.</p>
    {app.hook && <div className="flex flex-wrap gap-2"><Input readOnly aria-label="Webhook address" className="min-w-48 flex-1 font-mono text-xs" value={url} onFocus={(e) => e.target.select()}/>
      <Button variant="outline" onClick={() => navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}>{copied ? 'Copied' : 'Copy'}</Button>
      <Button variant="outline" disabled={busy === 'hook'} onClick={() => { if (confirm('Make a new address? The old one stops working at once.')) act('hook', () => agentApi(`apps/${app.id}/hook`, { on: true })); }}>New address</Button></div>}</section>;
}

// the type of a saved value, where the code's own is not at hand
export const specOf = (v) => ({ type: typeof v === 'object' ? 'object' : typeof v });
const isText = (type) => type === 'string' || type === 'number';
// what was typed, as the type the code wants; what does not read as it is sent as it is, so Homebot says why not
function coerce(type, v) {
  if (type === 'string' || type === 'boolean') return v;
  if (type === 'number') return v.trim() && Number.isFinite(Number(v)) ? Number(v) : v;
  try { return JSON.parse(v); } catch { return v; }
}

function Field({ id, label, type, value, onChange }) {
  if (type === 'boolean') return <div className="flex items-center justify-between gap-3"><label htmlFor={id} className="text-sm">{label}</label><Switch id={id} checked={!!value} onCheckedChange={onChange}/></div>;
  return <div className="flex flex-col gap-1.5"><label htmlFor={id} className="text-sm">{label}</label>
    {isText(type) ? <Input id={id} inputMode={type === 'number' ? 'decimal' : undefined} value={value ?? ''} onChange={(e) => onChange(e.target.value)}/>
      : <Textarea id={id} className="font-mono text-xs" rows={3} value={typeof value === 'string' ? value : JSON.stringify(value ?? null)} onChange={(e) => onChange(e.target.value)}/>}</div>;
}

// items: [{ group, name, spec: { type, default }, label }]. Only what was changed here is written over the saved settings.
export function SettingsForm({ app, items, busy, act }) {
  const [edits, setEdits] = useState({});
  const key = (i) => `${i.group}.${i.name}`;
  // what was typed stays until the saved settings have changed, so a save never shows the old value for a moment
  const saved = JSON.stringify(app.settings);
  useEffect(() => setEdits({}), [saved]);
  const save = (e) => {
    e.preventDefault();
    act('settings', async () => {
      const out = structuredClone(app.settings || {});
      for (const i of items) if (Object.hasOwn(edits, key(i))) (out[i.group] ||= {})[i.name] = coerce(i.spec.type, edits[key(i)]);
      await agentApi(`apps/${app.id}/settings`, { settings: out });
    });
  };
  return <form className="app-settings flex flex-col gap-3" aria-label="Settings" onSubmit={save}><h3 className="text-sm font-medium">Settings</h3>
    {items.map((i) => {
      const kept = app.settings?.[i.group] || {};
      return <Field key={key(i)} id={`app-setting-${i.group}-${i.name}`} label={i.label || i.name.replace(/_/g, ' ')} type={i.spec.type}
        value={Object.hasOwn(edits, key(i)) ? edits[key(i)] : Object.hasOwn(kept, i.name) ? kept[i.name] : i.spec.default} onChange={(v) => setEdits({ ...edits, [key(i)]: v })}/>;
    })}
    <Button type="submit" className="w-fit" variant="outline" disabled={busy === 'settings'}>Save settings</Button></form>;
}

function SecretValue({ app, name, busy, act }) {
  const [value, setValue] = useState('');
  const set = app.secretsSet.includes(name);
  return <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); act('sec', async () => { await agentApi(`apps/${app.id}/secrets`, { name, value }); setValue(''); }); }}>
    <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm"><span className="truncate">{name}</span><Badge variant={set ? 'secondary' : 'destructive'}>{set ? 'set' : 'missing'}</Badge></span>
    <Input className="w-32" aria-label={`Value for ${name}`} type="password" autoComplete="off" placeholder={set ? 'new value' : 'value'} value={value} onChange={(e) => setValue(e.target.value)}/>
    <Button type="submit" variant="outline" disabled={!value || busy === 'sec'}>Save</Button></form>;
}
// the secrets one step or trigger reads, by name: never their values
export function UsedSecrets({ app, names, busy, act }) {
  return <section className="panel-secrets flex flex-col gap-2" aria-label="Secrets"><h3 className="text-sm font-medium">Secrets</h3>
    {names.map((name) => <SecretValue key={name} app={app} name={name} busy={busy} act={act}/>)}</section>;
}

// all of this app's secrets
export function Secrets({ app, act }) {
  const [sec, setSec] = useState({});
  const send = (body) => agentApi(`apps/${app.id}/secrets`, body);
  return <section className="app-secrets flex flex-col gap-2" aria-label="Secrets"><h3 className="text-sm font-medium">Secrets</h3>
    <p className="text-xs text-muted-foreground">Keys and passwords of this app alone. Values are never shown again, and the agents never see them.</p>
    <ul>{app.secretsSet.map((s) => <li key={s} className="flex items-center gap-2 py-1 text-sm"><span className="flex-1">{s}</span>
      <Button variant="ghost" size="icon-sm" aria-label={`Remove ${s}`} onClick={() => act('sec', () => send({ remove: true, name: s }))}><Trash2/></Button></li>)}</ul>
    {!app.secretsSet.length && <p className="text-sm text-muted-foreground">None stored yet.</p>}
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); act('sec', async () => { await send({ name: sec.name, value: sec.value }); setSec({}); }); }}>
      <Input aria-label="Secret name" placeholder="name" value={sec.name || ''} onChange={(e) => setSec({ ...sec, name: e.target.value })}/>
      <Input aria-label="Secret value" type="password" autoComplete="off" placeholder="value" value={sec.value || ''} onChange={(e) => setSec({ ...sec, value: e.target.value })}/>
      <Button type="submit" variant="outline" disabled={!sec.name || !sec.value}><Plus data-icon="inline-start"/>Add</Button></form></section>;
}
