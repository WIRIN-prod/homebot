'use client';

// What the agents are set up with: MCP servers, skills and plugins, changed through `claude` and `codex`, and OpenCode's providers.
import { useCallback, useEffect, useState } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Problem, Rows, useLast } from './forms';
import Providers from './providers';
import { agentApi, pairs, PROVIDERS, shortened, splitCommand } from '../../lib/chat';

// loads when shown, and again after a change; one thing at a time
function useSettings(path) {
  const [data, setData] = useState();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    try { setData(await agentApi(path)); setError(''); } catch (e) { setError(e.message); }
  }, [path]);
  useEffect(() => { load(); }, [load]);
  const act = async (what, to, body) => {
    setBusy(what); setError('');
    try { const result = await agentApi(to, body); await load(); return result || true; }
    catch (e) { setError(e.message); return false; }
    finally { setBusy(''); }
  };
  return { data, error, busy, act };
}

// ask: { title, text, action, run } or null
function Confirm({ ask, onClose }) {
  const shown = useLast(ask);
  return <AlertDialog open={!!ask} onOpenChange={(next) => !next && onClose()}>
    <AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>{shown?.title}</AlertDialogTitle><AlertDialogDescription>{shown?.text}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => { shown.run(); onClose(); }}>{shown?.action}</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

const Row = ({ className = '', children }) => <div className={`flex min-h-11 items-center gap-3 rounded-xl border bg-card px-4 py-2 text-sm shadow-xs ${className}`}>{children}</div>;
const Muted = ({ children }) => <p className="text-sm text-muted-foreground">{children}</p>;
const where = (server) => (server.scope === 'user' ? 'all projects' : `${shortened(server.cwd, '')}${server.scope === 'project' ? ' · .mcp.json' : ''}`);

function AddServer({ folders, busy, onAdd, onCancel }) {
  const [form, setForm] = useState({ name: '', type: 'stdio', line: '', url: '', env: '', headers: '', claude: true, codex: false, cwd: 'all' });
  const set = (key) => (value) => setForm((old) => ({ ...old, [key]: value?.target ? value.target.value : value }));
  const places = [{ value: 'all', label: 'All projects' }, ...folders.map((f) => ({ value: f, label: shortened(f, '') }))];
  async function submit(e) {
    e.preventDefault();
    const [command = '', ...args] = splitCommand(form.line);
    const local = form.claude && form.cwd !== 'all';
    await onAdd({ name: form.name.trim(), type: form.type, ...(form.type === 'stdio' ? { command, args, env: pairs(form.env, '=') } : { url: form.url.trim(), headers: pairs(form.headers, ':') }),
      agents: ['claude', 'codex'].filter((a) => form[a]), scope: local ? 'local' : 'user', cwd: local ? form.cwd : '' });
  }
  return <form onSubmit={submit} className="add-server rounded-xl border bg-card p-4 shadow-xs">
    <FieldGroup className="gap-3">
      <Field><FieldLabel htmlFor="mcp-name">Name</FieldLabel><Input id="mcp-name" value={form.name} onChange={set('name')} placeholder="github" required/></Field>
      <ToggleGroup variant="outline" value={[form.type]} onValueChange={(v) => v[0] && set('type')(v[0])} aria-label="Kind of server">
        <ToggleGroupItem value="stdio">Command</ToggleGroupItem><ToggleGroupItem value="http">Web address</ToggleGroupItem>
      </ToggleGroup>
      {form.type === 'stdio' ? <>
        <Field><FieldLabel htmlFor="mcp-command">Command</FieldLabel><Input id="mcp-command" className="font-mono" value={form.line} onChange={set('line')} placeholder="npx -y @modelcontextprotocol/server-github" required/></Field>
        <Field><FieldLabel htmlFor="mcp-env">Variables</FieldLabel><Textarea id="mcp-env" className="font-mono" value={form.env} onChange={set('env')} placeholder="API_KEY=value (one per line)" autoComplete="off" spellCheck={false}/></Field>
      </> : <>
        <Field><FieldLabel htmlFor="mcp-url">Address</FieldLabel><Input id="mcp-url" type="url" className="font-mono" value={form.url} onChange={set('url')} placeholder="https://example.com/mcp" required/></Field>
        <Field><FieldLabel htmlFor="mcp-headers">Headers</FieldLabel><Textarea id="mcp-headers" className="font-mono" value={form.headers} onChange={set('headers')} placeholder="Authorization: Bearer … (one per line, Claude only)" autoComplete="off" spellCheck={false}/></Field>
      </>}
      <div className="flex flex-wrap items-center gap-4">
        {['claude', 'codex'].map((a) => <label key={a} className="flex items-center gap-2 text-sm"><Switch checked={form[a]} onCheckedChange={set(a)} aria-label={`Add for ${PROVIDERS[a]}`}/>{PROVIDERS[a]}</label>)}
      </div>
      {form.claude && <Field><FieldLabel htmlFor="mcp-where">Claude uses it in</FieldLabel>
        <Select value={form.cwd} onValueChange={set('cwd')} items={places}><SelectTrigger id="mcp-where" className="w-full"><SelectValue/></SelectTrigger><SelectContent><SelectGroup>{places.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectGroup></SelectContent></Select>
        <FieldDescription>Codex always uses its servers everywhere.</FieldDescription></Field>}
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" disabled={!!busy || !(form.claude || form.codex)}>{busy === 'add' && <Spinner data-icon="inline-start"/>}Add</Button></div>
    </FieldGroup>
  </form>;
}

function Servers({ onAsk }) {
  const { data, error, busy, act } = useSettings('config/mcp');
  const [adding, setAdding] = useState(false);
  const [health, setHealth] = useState(null);
  const check = async () => { const result = await act('check', 'config/mcp/check', {}); if (result) setHealth(Object.fromEntries(result.servers.map((s) => [s.name, s.status]))); };
  const known = new Set((data?.servers || []).map((s) => s.name));
  const others = Object.entries(health || {}).filter(([name]) => !known.has(name));
  return <div className="flex flex-col gap-2">
    <div className="flex flex-wrap gap-2">
      {!adding && <Button size="sm" onClick={() => setAdding(true)}><Plus data-icon="inline-start"/>Add server</Button>}
      <Button size="sm" variant="outline" onClick={check} disabled={!!busy}>{busy === 'check' ? <Spinner data-icon="inline-start"/> : <RefreshCw data-icon="inline-start"/>}Check connections</Button>
    </div>
    <Problem>{error || data?.error}</Problem>
    {adding && <AddServer folders={data?.folders || []} busy={busy} onCancel={() => setAdding(false)} onAdd={async (body) => { if (await act('add', 'config/mcp', body)) setAdding(false); }}/>}
    {!data && !error && <Rows/>}
    {data?.servers.length === 0 && <Muted>No servers added yet.</Muted>}
    {data?.servers.map((s) => <Row key={`${s.agent}:${s.scope}:${s.cwd}:${s.name}`} className="config-server">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5"><b className="truncate font-medium">{s.name}</b><Badge variant="outline">{PROVIDERS[s.agent]}</Badge>
          {health && s.agent === 'claude' && health[s.name] && <Badge variant={/connected/i.test(health[s.name]) ? 'secondary' : 'destructive'}>{health[s.name]}</Badge>}</div>
        <div className="truncate font-mono text-xs text-muted-foreground" title={s.target}>{s.target}</div>
        <div className="truncate text-xs text-muted-foreground">{where(s)}{s.vars.length > 0 && ` · ${s.vars.join(', ')} set`}</div>
      </div>
      <Button variant="ghost" size="icon-sm" disabled={!!busy} aria-label={`Remove ${s.name}`} title="Remove" onClick={() => onAsk({ title: `Remove ${s.name}?`, text: `${PROVIDERS[s.agent]} will no longer have this server (${where(s)}).`, action: 'Remove', run: () => act('remove', 'config/mcp/remove', s) })}><Trash2/></Button>
    </Row>)}
    {others.length > 0 && <><Muted>From plugins and claude.ai:</Muted>{others.map(([name, status]) => <Row key={name}><span className="min-w-0 flex-1 truncate">{name}</span><Badge variant={/connected/i.test(status) ? 'secondary' : 'outline'}>{status}</Badge></Row>)}</>}
    <Muted>Open chats pick up changes at your next message. A server that needs a browser sign-in has to be signed in from a terminal (<code className="font-mono">claude mcp login</code>).</Muted>
  </div>;
}

function Skills() {
  const { data, error, busy, act } = useSettings('config/skills');
  const [reloaded, setReloaded] = useState(null);
  return <div className="flex flex-col gap-2">
    <Button size="sm" variant="outline" className="self-start" disabled={!!busy} onClick={async () => { const r = await act('reload', 'config/reload', {}); if (r) setReloaded(r.chats); }}>{busy ? <Spinner data-icon="inline-start"/> : <RefreshCw data-icon="inline-start"/>}Reload in open chats</Button>
    <Problem>{error}</Problem>
    {reloaded !== null && <Muted>{reloaded ? `Reloaded in ${reloaded} running ${reloaded === 1 ? 'chat' : 'chats'}.` : 'No chat is running; the next one reads them fresh.'}</Muted>}
    {!data && !error && <Rows/>}
    {data?.skills.length === 0 && <Muted>No skills of your own yet.</Muted>}
    {data?.skills.map((s) => <Row key={`${s.agent}:${s.where}:${s.name}`} className="config-skill">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5"><b className="truncate font-medium">{s.name}</b><Badge variant="outline">{PROVIDERS[s.agent]}</Badge></div>
        <div className="line-clamp-2 text-xs text-muted-foreground">{s.description}</div>
        {s.where && <div className="truncate text-xs text-muted-foreground">{shortened(s.where, '')}</div>}
      </div>
    </Row>)}
    <Muted>A skill is a folder with a SKILL.md in ~/.claude/skills, or in a project’s .claude/skills. Plugins bring their own.</Muted>
  </div>;
}

function Plugins({ onAsk }) {
  const { data, error, busy, act } = useSettings('config/plugins');
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const [source, setSource] = useState('');
  const [searching, setSearching] = useState(false);
  const [trouble, setTrouble] = useState('');
  const run = (body) => act(`${body.action}:${body.id || ''}`, 'config/plugins', body);
  async function search(e) {
    e.preventDefault();
    setSearching(true); setTrouble('');
    try { setFound((await agentApi(`config/plugins/search?q=${encodeURIComponent(q)}`)).plugins); } catch (x) { setTrouble(x.message); }
    setSearching(false);
  }
  const have = new Set((data?.installed || []).map((p) => p.id));
  return <div className="flex flex-col gap-2">
    <Problem>{error || trouble}</Problem>
    {!data && !error && <Rows/>}
    {data?.installed.map((p) => <Row key={`${p.id}:${p.scope}`} className="config-plugin">
      <div className="min-w-0 flex-1"><div className="truncate font-medium">{p.id}</div><div className="truncate text-xs text-muted-foreground">{p.version}{p.scope !== 'user' && ` · ${p.scope}: change it with claude plugin in that folder`}</div></div>
      {busy.endsWith(`:${p.id}`) && <Spinner/>}
      {p.scope === 'user' && <>
        <Button variant="ghost" size="icon-sm" disabled={!!busy} onClick={() => run({ action: 'update', id: p.id })} aria-label={`Update ${p.id}`} title="Update"><RefreshCw/></Button>
        <Button variant="ghost" size="icon-sm" disabled={!!busy} aria-label={`Remove ${p.id}`} title="Remove" onClick={() => onAsk({ title: `Remove ${p.id}?`, text: 'Its skills, commands and servers go with it.', action: 'Remove', run: () => run({ action: 'uninstall', id: p.id }) })}><Trash2/></Button>
        <Switch checked={p.enabled} disabled={!!busy} onCheckedChange={(on) => run({ action: on ? 'enable' : 'disable', id: p.id })} aria-label={`Use ${p.id}`}/>
      </>}
    </Row>)}
    <form onSubmit={search} className="mt-2 flex gap-2"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a plugin…" aria-label="Find a plugin"/><Button type="submit" variant="outline" disabled={searching}>{searching && <Spinner data-icon="inline-start"/>}Search</Button></form>
    {found?.length === 0 && <Muted>Nothing matches.</Muted>}
    {found?.map((p) => <Row key={p.id} className="config-found">
      <div className="min-w-0 flex-1"><div className="truncate font-medium">{p.id}</div><div className="line-clamp-2 text-xs text-muted-foreground">{p.description}</div></div>
      {have.has(p.id) ? <Badge variant="secondary">installed</Badge> : <Button size="sm" variant="outline" disabled={!!busy} onClick={() => onAsk({ title: `Install ${p.id}?`, text: 'A plugin can run its own code on this server. Install only what you trust.', action: 'Install', run: () => run({ action: 'install', id: p.id }) })}>{busy === `install:${p.id}` && <Spinner data-icon="inline-start"/>}Install</Button>}
    </Row>)}
    {data && <>
      <p className="mt-4 text-sm font-semibold">Marketplaces</p>
      {data.marketplaces.map((m) => <Row key={m.name}>
        <div className="min-w-0 flex-1"><div className="truncate">{m.name}</div><div className="truncate text-xs text-muted-foreground">{m.source}</div></div>
        <Button variant="ghost" size="icon-sm" disabled={!!busy} aria-label={`Remove marketplace ${m.name}`} title="Remove" onClick={() => onAsk({ title: `Remove ${m.name}?`, text: 'Plugins installed from it are removed too.', action: 'Remove', run: () => run({ action: 'marketplaceRemove', id: m.name }) })}><Trash2/></Button>
      </Row>)}
      <form onSubmit={async (e) => { e.preventDefault(); if (await run({ action: 'marketplaceAdd', source: source.trim() })) setSource(''); }} className="flex gap-2">
        <Input value={source} onChange={(e) => setSource(e.target.value)} placeholder="owner/repo or git address" aria-label="Marketplace to add" required/><Button type="submit" variant="outline" disabled={!!busy}>{busy === 'marketplaceAdd:' && <Spinner data-icon="inline-start"/>}Add marketplace</Button>
      </form>
    </>}
    <Muted>Claude plugins only. Open chats pick up changes at your next message.</Muted>
  </div>;
}

const PANES = { mcp: ['MCP servers', Servers], skills: ['Skills', Skills], plugins: ['Plugins', Plugins], providers: ['Providers', Providers] };

// the tabs without the dialog, for a phone's Settings screens; one tab shows without the tab list
export function CustomizeTabs({ tab = 'mcp', only = Object.keys(PANES) }) {
  const [ask, setAsk] = useState(null);
  return <>
    <Tabs defaultValue={only.includes(tab) ? tab : only[0]} className="min-h-0 flex-1">
      {only.length > 1 && <TabsList>{only.map((key) => <TabsTrigger key={key} value={key}>{PANES[key][0]}</TabsTrigger>)}</TabsList>}
      {only.map((key) => { const Pane = PANES[key][1]; return <TabsContent key={key} value={key} className="min-h-0 overflow-auto"><Pane onAsk={setAsk}/></TabsContent>; })}
    </Tabs>
    <Confirm ask={ask} onClose={() => setAsk(null)}/>
  </>;
}

export default function Customize({ open, onClose, tab = 'mcp' }) {
  return <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
    <DialogContent className="customize flex max-h-[85dvh] min-h-80 flex-col sm:max-w-2xl">
      <DialogHeader><DialogTitle>Customize</DialogTitle><DialogDescription>What the agents on this server can use.</DialogDescription></DialogHeader>
      <CustomizeTabs tab={tab}/>
    </DialogContent>
  </Dialog>;
}
