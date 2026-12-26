'use client';

// What the agents are set up with: MCP servers, skills and plugins, changed through `claude` and `codex`, and OpenCode's providers and settings.
import { useCallback, useEffect, useState } from 'react';
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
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
import { Muted, Problem, Row, Rows, useLast } from './forms';
import OpencodeSettings from './opencode-settings';
import People from './people';
import Teams from './teams';
import Secrets from './secrets';
import Account from './account';
import Data from './data';
import { Audit, MemberChats } from './audit';
import Status from './status';
import Organisation from './organisation';
import Workspaces from './workspaces';
import Costs from './costs';
import SharedDefaults from './shared-defaults';
import SpaceSwitch, { useSpace } from './space-switch';
import { mayLeave } from '../../lib/unsaved';
import Providers from './providers';
import SignIn from './signin';
import { agentApi, pairs, PROVIDERS, shortened, splitCommand } from '../../lib/chat';
import { Refused, useMe, useSpaces, useWhy } from './me';
import { areas } from '../../lib/admin';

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

const where = (server) => (server.scope === 'user' ? 'all projects' : `${shortened(server.cwd, '')}${server.scope === 'project' ? ' · .mcp.json' : ''}`);

function AddServer({ folders, busy, onAdd, onCancel }) {
  const [form, setForm] = useState({ name: '', type: 'stdio', line: '', url: '', env: '', headers: '', claude: true, codex: false, opencode: false, cwd: 'all' });
  const set = (key) => (value) => setForm((old) => ({ ...old, [key]: value?.target ? value.target.value : value }));
  const places = [{ value: 'all', label: 'All projects' }, ...folders.map((f) => ({ value: f, label: shortened(f, '') }))];
  async function submit(e) {
    e.preventDefault();
    const [command = '', ...args] = splitCommand(form.line);
    const local = (form.claude || form.opencode) && form.cwd !== 'all';
    await onAdd({ name: form.name.trim(), type: form.type, ...(form.type === 'stdio' ? { command, args, env: pairs(form.env, '=') } : { url: form.url.trim(), headers: pairs(form.headers, ':') }),
      agents: ['claude', 'codex', 'opencode'].filter((a) => form[a]), scope: local ? 'local' : 'user', cwd: local ? form.cwd : '' });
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
        <Field><FieldLabel htmlFor="mcp-headers">Headers</FieldLabel><Textarea id="mcp-headers" className="font-mono" value={form.headers} onChange={set('headers')} placeholder="Authorization: Bearer … (one per line, Claude and OpenCode)" autoComplete="off" spellCheck={false}/></Field>
      </>}
      <div className="flex flex-wrap items-center gap-4">
        {['claude', 'codex', 'opencode'].map((a) => <label key={a} className="flex items-center gap-2 text-sm"><Switch checked={form[a]} onCheckedChange={set(a)} aria-label={`Add for ${PROVIDERS[a]}`}/>{PROVIDERS[a]}</label>)}
      </div>
      {(form.claude || form.opencode) && <Field><FieldLabel htmlFor="mcp-where">{['claude', 'opencode'].filter((a) => form[a]).map((a) => PROVIDERS[a]).join(' and ')} {form.claude && form.opencode ? 'use' : 'uses'} it in</FieldLabel>
        <Select value={form.cwd} onValueChange={set('cwd')} items={places}><SelectTrigger id="mcp-where" className="w-full"><SelectValue/></SelectTrigger><SelectContent><SelectGroup>{places.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectGroup></SelectContent></Select>
        <FieldDescription>Codex always uses its servers everywhere.{form.opencode && form.cwd !== 'all' && ' For OpenCode it is written into the project’s config, variables and headers included, which may be committed.'}</FieldDescription></Field>}
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" disabled={!!busy || !(form.claude || form.codex || form.opencode)}>{busy === 'add' && <Spinner data-icon="inline-start"/>}Add</Button></div>
    </FieldGroup>
  </form>;
}

// an OpenCode server can be changed in place; a saved variable or header has no value here and is kept
function EditServer({ server, busy, onSave, onCancel }) {
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    agentApi(`config/opencode/settings?project=${encodeURIComponent(server.cwd)}`).then((d) => {
      const s = d.mcp.find((m) => m.name === server.name);
      if (!s) return setError('It is no longer there.');
      const local = s.type === 'local';
      setForm({ type: s.type, disabled: s.disabled, line: local ? s.command.map((a) => (/[\s"']/.test(a) || !a ? (a.includes('"') ? `'${a}'` : `"${a}"`) : a)).join(' ') : '', url: s.url || '',
        vars: Object.entries((local ? s.environment : s.headers) || {}).map(([k, v]) => `${k}${local ? '=' : ': '}${v}`).join('\n'), command: s.command });
    }, (e) => setError(e.message));
  }, [server]);
  if (!form) return error ? <Problem>{error}</Problem> : <Rows n={1}/>;
  const local = form.type === 'local';
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value, ...(key === 'line' ? { command: null } : {}) }));
  return <form onSubmit={(e) => { e.preventDefault(); onSave({ type: form.type, disabled: form.disabled, ...(local ? { command: form.command || splitCommand(form.line), environment: pairs(form.vars, '=') } : { url: form.url.trim(), headers: pairs(form.vars, ':') }) }); }} className="rounded-xl border bg-card p-4 shadow-xs">
    <FieldGroup className="gap-3">
      <b className="font-medium">{server.name}</b>
      {local ? <Field><FieldLabel htmlFor="edit-command">Command</FieldLabel><Input id="edit-command" className="font-mono" value={form.line} onChange={set('line')} required/></Field>
        : <Field><FieldLabel htmlFor="edit-url">Address</FieldLabel><Input id="edit-url" className="font-mono" value={form.url} onChange={set('url')} required/></Field>}
      <Field><FieldLabel htmlFor="edit-vars">{local ? 'Variables' : 'Headers'}</FieldLabel><Textarea id="edit-vars" className="font-mono" value={form.vars} onChange={set('vars')} autoComplete="off" spellCheck={false}/>
        <FieldDescription>A name without a value keeps the saved one.</FieldDescription></Field>
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" disabled={busy}>Save</Button></div>
    </FieldGroup>
  </form>;
}

function Servers({ onAsk }) {
  const { data, error, busy, act } = useSettings('config/mcp');
  const [adding, setAdding] = useState(false);
  const [health, setHealth] = useState(null);
  const [editing, setEditing] = useState(null);
  const [signing, setSigning] = useState(null);
  const [live, setLive] = useState({}); // how OpenCode's servers are doing, by folder and name
  const check = async () => {
    const places = [...new Set((data?.servers || []).filter((s) => s.agent === 'opencode').map((s) => s.cwd))];
    const found = Promise.all(places.map((cwd) => agentApi(`config/opencode/loaded?project=${encodeURIComponent(cwd)}`)
      .then((r) => r.mcp.map((m) => [`${cwd}:${m.name}`, m]), () => []))).then((all) => setLive(Object.fromEntries(all.flat())));
    const result = await act('check', 'config/mcp/check', {});
    if (result) setHealth(Object.fromEntries(result.servers.map((s) => [s.name, s.status])));
    await found;
  };
  const toggle = (s, on) => act('toggle', 'config/opencode/settings', { project: s.cwd, section: 'mcp', op: 'toggle', name: s.name, disabled: !on });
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
    {editing && <EditServer key={`${editing.cwd}:${editing.name}`} server={editing} busy={!!busy} onCancel={() => setEditing(null)}
      onSave={async (entry) => { if (await act('edit', 'config/opencode/settings', { project: editing.cwd, section: 'mcp', op: 'edit', name: editing.name, entry })) setEditing(null); }}/>}
    {signing && <div className="rounded-xl border bg-card p-4 shadow-xs"><p className="mb-2 text-sm font-medium">Sign in to {signing.name}</p>
      <SignIn key={signing.integrationID} provider={signing.integrationID} directory={signing.cwd || undefined} methods={signing.methods} onCancel={() => setSigning(null)} onDone={() => { setSigning(null); check(); }}/></div>}
    {data?.servers.map((s) => <Row key={`${s.agent}:${s.scope}:${s.cwd}:${s.name}`} className="config-server">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5"><b className="truncate font-medium">{s.name}</b><Badge variant="outline">{PROVIDERS[s.agent]}</Badge>
          {health && s.agent === 'claude' && health[s.name] && <Badge variant={/connected/i.test(health[s.name]) ? 'secondary' : 'destructive'}>{health[s.name]}</Badge>}
          {s.agent === 'opencode' && live[`${s.cwd}:${s.name}`] && <Badge variant={live[`${s.cwd}:${s.name}`].status === 'failed' ? 'destructive' : 'secondary'} title={live[`${s.cwd}:${s.name}`].error}>{live[`${s.cwd}:${s.name}`].status === 'needs_auth' ? 'sign-in needed' : live[`${s.cwd}:${s.name}`].status}</Badge>}</div>
        <div className="truncate font-mono text-xs text-muted-foreground" title={s.target}>{s.target}</div>
        <div className="truncate text-xs text-muted-foreground">{where(s)}{s.vars.length > 0 && ` · ${s.vars.join(', ')} set`}</div>
      </div>
      {s.agent === 'opencode' && <>
        {live[`${s.cwd}:${s.name}`]?.status === 'needs_auth' && live[`${s.cwd}:${s.name}`].methods.length > 0 && <Button size="sm" variant="outline" onClick={() => setSigning({ ...live[`${s.cwd}:${s.name}`], cwd: s.cwd })}>Sign in</Button>}
        <Button variant="ghost" size="icon-sm" disabled={!!busy} aria-label={`Edit ${s.name}`} title="Edit" onClick={() => setEditing(s)}><Pencil/></Button>
        <Switch checked={!s.disabled} disabled={!!busy} onCheckedChange={(on) => toggle(s, on)} aria-label={`Use ${s.name}`}/>
      </>}
      <Button variant="ghost" size="icon-sm" disabled={!!busy} aria-label={`Remove ${s.name}`} title="Remove" onClick={() => onAsk({ title: `Remove ${s.name}?`, text: `${PROVIDERS[s.agent]} will no longer have this server (${where(s)}).`, action: 'Remove', run: () => act('remove', 'config/mcp/remove', s) })}><Trash2/></Button>
    </Row>)}
    {others.length > 0 && <><Muted>From plugins and claude.ai:</Muted>{others.map(([name, status]) => <Row key={name}><span className="min-w-0 flex-1 truncate">{name}</span><Badge variant={/connected/i.test(status) ? 'secondary' : 'outline'}>{status}</Badge></Row>)}</>}
    <Muted>Open chats pick up changes at your next message. A server that needs a browser sign-in has to be signed in from a terminal (<code className="font-mono">claude mcp login</code>); an OpenCode one can be signed in here, after Check connections.</Muted>
  </div>;
}

function Skills() {
  const why = useWhy('providers'); // it restarts every running chat
  const { data, error, busy, act } = useSettings('config/skills');
  const [reloaded, setReloaded] = useState(null);
  return <div className="flex flex-col gap-2">
    <Button size="sm" variant="outline" className="self-start" disabled={!!busy || !!why} title={why || undefined} onClick={async () => { const r = await act('reload', 'config/reload', {}); if (r) setReloaded(r.chats); }}>{busy ? <Spinner data-icon="inline-start"/> : <RefreshCw data-icon="inline-start"/>}Reload in open chats</Button>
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
  const everyone = useWhy('providers'), tools = useWhy('tools'), why = useSpaces() ? tools : everyone, off = !!busy || !!why;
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
    {why && <Muted>Plugins are for everyone here. {why}</Muted>}
    {!data && !error && <Rows/>}
    {data?.installed.map((p) => <Row key={`${p.id}:${p.scope}`} className="config-plugin">
      <div className="min-w-0 flex-1"><div className="truncate font-medium">{p.id}</div><div className="truncate text-xs text-muted-foreground">{p.version}{p.scope !== 'user' && ` · ${p.scope}: change it with claude plugin in that folder`}</div></div>
      {busy.endsWith(`:${p.id}`) && <Spinner/>}
      {p.scope === 'user' && <>
        <Button variant="ghost" size="icon-sm" disabled={off} onClick={() => run({ action: 'update', id: p.id })} aria-label={`Update ${p.id}`} title="Update"><RefreshCw/></Button>
        <Button variant="ghost" size="icon-sm" disabled={off} aria-label={`Remove ${p.id}`} title="Remove" onClick={() => onAsk({ title: `Remove ${p.id}?`, text: 'Its skills, commands and servers go with it.', action: 'Remove', run: () => run({ action: 'uninstall', id: p.id }) })}><Trash2/></Button>
        <Switch checked={p.enabled} disabled={off} onCheckedChange={(on) => run({ action: on ? 'enable' : 'disable', id: p.id })} aria-label={`Use ${p.id}`}/>
      </>}
    </Row>)}
    <form onSubmit={search} className="mt-2 flex gap-2"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a plugin…" aria-label="Find a plugin"/><Button type="submit" variant="outline" disabled={searching}>{searching && <Spinner data-icon="inline-start"/>}Search</Button></form>
    {found?.length === 0 && <Muted>Nothing matches.</Muted>}
    {found?.map((p) => <Row key={p.id} className="config-found">
      <div className="min-w-0 flex-1"><div className="truncate font-medium">{p.id}</div><div className="line-clamp-2 text-xs text-muted-foreground">{p.description}</div></div>
      {have.has(p.id) ? <Badge variant="secondary">installed</Badge> : <Button size="sm" variant="outline" disabled={off} onClick={() => onAsk({ title: `Install ${p.id}?`, text: 'A plugin can run its own code on this server. Install only what you trust.', action: 'Install', run: () => run({ action: 'install', id: p.id }) })}>{busy === `install:${p.id}` && <Spinner data-icon="inline-start"/>}Install</Button>}
    </Row>)}
    {data && <>
      <p className="mt-4 text-sm font-semibold">Marketplaces</p>
      {data.marketplaces.map((m) => <Row key={m.name}>
        <div className="min-w-0 flex-1"><div className="truncate">{m.name}</div><div className="truncate text-xs text-muted-foreground">{m.source}</div></div>
        <Button variant="ghost" size="icon-sm" disabled={off} aria-label={`Remove marketplace ${m.name}`} title="Remove" onClick={() => onAsk({ title: `Remove ${m.name}?`, text: 'Plugins installed from it are removed too.', action: 'Remove', run: () => run({ action: 'marketplaceRemove', id: m.name }) })}><Trash2/></Button>
      </Row>)}
      <form onSubmit={async (e) => { e.preventDefault(); if (await run({ action: 'marketplaceAdd', source: source.trim() })) setSource(''); }} className="flex gap-2">
        <Input value={source} onChange={(e) => setSource(e.target.value)} placeholder="owner/repo or git address" aria-label="Marketplace to add" required/><Button type="submit" variant="outline" disabled={off}>{busy === 'marketplaceAdd:' && <Spinner data-icon="inline-start"/>}Add marketplace</Button>
      </form>
    </>}
    <Muted>Claude plugins only. Open chats pick up changes at your next message.</Muted>
  </div>;
}

// each tab's name, screen, and the permission it takes to show it
const PANES = { mcp: ['MCP servers', Servers, 'tools'], skills: ['Skills', Skills, 'tools'], plugins: ['Plugins', Plugins, 'tools'], providers: ['Providers', Providers, 'providers'], opencode: ['OpenCode', OpencodeSettings, 'tools'], people: ['People', People, 'people'], teams: ['Teams', Teams, 'see'], organisation: ['Organisation', Organisation, 'people'], workspaces: ['Workspaces', Workspaces, 'team.members'], shared: ['Shared', SharedDefaults, 'tools'], secrets: ['Secrets', Secrets, 'secrets'], status: ['Status', Status, 'server'], members: ['Members’ chats', MemberChats, 'chats.others'], audit: ['Audit log', Audit, 'audit'], data: ['Data', Data, 'account'], security: ['Account', Account, 'account'] };
export const useAreas = () => areas(Object.keys(PANES), useMe());

// the tabs that show one workspace's own set-up
const PER_SPACE = ['mcp', 'skills', 'plugins', 'providers', 'opencode'];

// without workspaces what is set up is everyone's: MCP servers and OpenCode settings change for all only by an administrator
function Pane({ tab, onAsk }) {
  const [, Screen, permission] = PANES[tab];
  const own = !!useSpaces(), space = useSpace();
  const why = useWhy(permission === 'providers' && tab === 'plugins' && own ? 'tools' : permission), shared = useWhy('providers');
  if (why) return <Refused>{why}</Refused>;
  return <>{(tab === 'mcp' || tab === 'opencode') && shared && !own && <Muted>What is set up for all projects can be changed by an administrator only.</Muted>}<Screen key={space} onAsk={onAsk}/></>;
}

// the tabs without the dialog, for a phone's Settings screens; one tab shows without the tab list
export function CustomizeTabs({ tab = 'mcp', only: given }) {
  const { rest } = useAreas();
  const only = given || rest;
  const [ask, setAsk] = useState(null);
  const [open, setOpen] = useState(only.includes(tab) ? tab : only[0]);
  return <>
    {PER_SPACE.includes(open) && <SpaceSwitch className="mb-2 self-start" onChange={() => mayLeave()}/>}
    <Tabs value={open} onValueChange={(next) => mayLeave() && setOpen(next)} className="min-h-0 flex-1">
      {only.length > 1 && <TabsList className="max-w-full justify-start overflow-x-auto">{only.map((key) => <TabsTrigger key={key} value={key}>{PANES[key][0]}</TabsTrigger>)}</TabsList>}
      {only.map((key) => <TabsContent key={key} value={key} className="min-h-0 overflow-auto"><Pane tab={key} onAsk={setAsk}/></TabsContent>)}
    </Tabs>
    <Confirm ask={ask} onClose={() => setAsk(null)}/>
  </>;
}

// one dialog, two areas: Admin's screens when `tab` is one of them, or else Customize's
export default function Customize({ open, onClose, tab = 'mcp' }) {
  const { admin } = useAreas();
  const inAdmin = admin.includes(tab);
  return <Dialog open={open} onOpenChange={(next) => !next && mayLeave() && onClose()}>
    <DialogContent className="customize flex max-h-[85dvh] min-h-80 flex-col sm:max-w-3xl">
      <DialogHeader><DialogTitle>{inAdmin ? 'Admin' : 'Customize'}</DialogTitle><DialogDescription>{inAdmin ? 'People, teams and how this Homebot is run.' : 'What the agents on this server can use, and how people sign in.'}</DialogDescription></DialogHeader>
      {inAdmin && <Costs/>}
      <CustomizeTabs key={inAdmin ? 'admin' : 'rest'} tab={tab} only={inAdmin ? admin : undefined}/>
    </DialogContent>
  </Dialog>;
}
