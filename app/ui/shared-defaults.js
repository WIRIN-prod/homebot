'use client';

// What the organisation and your teams give every agent: rules and MCP servers. You see them here; only who
// administers the organisation or team changes them.
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { agentApi } from '../../lib/chat';
import { Muted, Problem, Rows } from './forms';

const shown = (mcp) => (Object.keys(mcp || {}).length ? JSON.stringify(mcp, null, 2) : '');

function Editor({ item, onSaved }) {
  const [rules, setRules] = useState(item.rules);
  const [mcp, setMcp] = useState(shown(item.mcp));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = `shared-${item.team || 'all'}`;
  async function save(e) {
    e.preventDefault();
    let servers;
    try { servers = mcp.trim() ? JSON.parse(mcp) : {}; } catch { return setError('The MCP servers are not valid JSON.'); }
    setBusy(true); setError('');
    try { await agentApi('defaults', { team: item.team, rules, mcp: servers }); await onSaved(); }
    catch (x) { setError(x.message); }
    setBusy(false);
  }
  return <form onSubmit={save}>
    <FieldGroup className="gap-3">
      <Field><FieldLabel htmlFor={`${id}-rules`}>Rules</FieldLabel><Textarea id={`${id}-rules`} value={rules} onChange={(e) => setRules(e.target.value)} placeholder="What every agent should follow"/></Field>
      <Field><FieldLabel htmlFor={`${id}-mcp`}>MCP servers</FieldLabel><Textarea id={`${id}-mcp`} className="font-mono" value={mcp} onChange={(e) => setMcp(e.target.value)} spellCheck={false} autoComplete="off" placeholder={'{ "wiki": { "url": "https://…" }, "tool": { "command": "npx", "args": ["…"] } }'}/>
        <FieldDescription>Values of env and headers are stored as secrets and not shown again: leave one empty to keep it. Everyone these apply to can read them from a workspace, so put no personal key here.</FieldDescription></Field>
    </FieldGroup>
    <Problem>{error}</Problem>
    <Button type="submit" size="sm" className="mt-2" disabled={busy}>{busy && <Spinner data-icon="inline-start"/>}Save</Button>
  </form>;
}

export default function SharedDefaults() {
  const [data, setData] = useState();
  const [error, setError] = useState('');
  const load = useCallback(() => agentApi('defaults').then((d) => { setData(d); setError(''); }, (e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  return <div className="flex flex-col gap-3">
    <Problem>{error}</Problem>
    {!data && !error && <Rows/>}
    {data && !data.on && <Muted>These reach agents once they run in workspaces.</Muted>}
    {data?.defaults.map((d) => <section key={d.team} className="shared-defaults rounded-xl border bg-card p-4 shadow-xs" aria-label={d.name}>
      <h3 className="mb-2 text-sm font-semibold">{d.name}</h3>
      {d.write ? <Editor item={d} onSaved={load}/> : <>
        {d.rules ? <p className="whitespace-pre-wrap text-sm wrap-anywhere">{d.rules}</p> : <Muted>No shared rules.</Muted>}
        {d.servers.map((s) => <p key={s.name} className="mt-2 text-sm wrap-anywhere"><span className="font-medium">{s.name}</span> <span className="font-mono text-xs text-muted-foreground">{s.target}</span></p>)}
      </>}
    </section>)}
    <Muted>Chats already open take a change when they are restarted.</Muted>
  </div>;
}
