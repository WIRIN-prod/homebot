'use client';

// Connectors: MCP servers, skills and plugins, changed through `claude`, `codex` and OpenCode's config.
import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted, Problem, Row, Rows } from './forms';
import SignIn from './signin';
import SpaceSwitch, { useSpace } from './space-switch';
import { Confirm } from './confirm';
import { Refused, useSpaces, useWhy } from './me';
import { agentApi, pairs, PROVIDERS, shortened, splitCommand } from '../../lib/chat';
import { connection, matches } from '../../lib/connectors';
import { mayLeave, unsaved } from '../../lib/unsaved';
import { chooseSpace } from '../../lib/space';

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
  return { data, error, busy, act, load };
}

// a form under a row or above the list: what is typed in it is lost by leaving
function Typed({ children }) {
  useEffect(() => () => unsaved(false), []);
  return <div onInput={() => unsaved(true)}>{children}</div>;
}

const AGENTS = [['', 'All'], ['claude', 'Claude'], ['codex', 'Codex'], ['opencode', 'OpenCode']];

// the search box, the filter by agent (where rows have one) and how many match
function Finder({ what, q, onQ, agent = '', onAgent, shown, total }) {
  const narrowed = !!(q || agent);
  return <>
    <Input type="search" value={q} onChange={(e) => onQ(e.target.value)} placeholder={`Search ${what}…`} aria-label={`Search ${what}`}/>
    {onAgent && <ToggleGroup variant="outline" className="flex-wrap" value={[agent || 'all']} onValueChange={([v]) => v && onAgent(v === 'all' ? '' : v)} aria-label="Agent">
      {AGENTS.map(([value, label]) => <ToggleGroupItem key={label} value={value || 'all'}>{label}</ToggleGroupItem>)}
    </ToggleGroup>}
    {narrowed && total !== undefined && <div className="flex items-center gap-2" role="status">
      <Muted>{shown ? `${shown} of ${total} match` : 'Nothing matches.'}</Muted>
      {!shown && <Button size="sm" variant="outline" onClick={() => { onQ(''); onAgent?.(''); }}>Clear</Button>}
    </div>}
  </>;
}

// How the servers are doing, asked once in a browser session and again on Check connections; the list never waits for it.
// Kept in sessionStorage by workspace (logout removes it): health is the home folder's answer, at the other folders', live OpenCode's.
const KEPT = 'homebot-connections';
const running = new Set(), listeners = new Set();
const tell = () => listeners.forEach((f) => f());
const subscribe = (f) => { listeners.add(f); return () => listeners.delete(f); };
const kept = () => sessionStorage.getItem(KEPT) || '{}';
const keep = (space, change) => { const all = JSON.parse(kept()); all[space] = change(all[space] || {}); sessionStorage.setItem(KEPT, JSON.stringify(all)); tell(); };
const keyOf = (s) => `${s.cwd}:${s.name}`;

// the check starts the servers' commands, so a folder's own servers are asked for only on the button (deep)
async function check(space, servers, deep) {
  if (running.has(space)) return;
  running.add(space); tell();
  const folders = (list) => [...new Set(list.map((s) => s.cwd))];
  const own = servers.filter((s) => s.agent === 'claude' && s.cwd);
  const health = {}, at = {}, live = {};
  let error = '';
  const claude = (cwd, take) => agentApi('config/mcp/check', cwd ? { cwd } : {}).then((r) => r.servers.forEach(take), (e) => { error = e.message; });
  await Promise.all([
    claude('', (s) => { health[s.name] = s.status; }),
    ...(deep ? folders(own) : []).map((cwd) => claude(cwd, (s) => { at[`${cwd}:${s.name}`] = s.status; })),
    ...folders(servers.filter((s) => s.agent === 'opencode')).map((cwd) => agentApi(`config/opencode/loaded?project=${encodeURIComponent(cwd)}`)
      .then((r) => r.mcp.forEach((m) => { live[`${cwd}:${m.name}`] = m; }), () => {})),
  ]);
  running.delete(space);
  keep(space, (old) => ({ health, at: { ...old.at, ...at }, live, error }));
}
// a changed server's state is no longer known
const forget = (space, s) => keep(space, (old) => {
  for (const [part, key] of [['health', s.cwd ? null : s.name], ['at', keyOf(s)], ['live', keyOf(s)]]) if (key && s.agent !== 'codex') delete old[part]?.[key];
  return old;
});

function State({ agent, found, checking }) {
  if (agent === 'codex') return <Badge variant="outline">No check for Codex</Badge>;
  const { state } = connection(found?.status, found?.error);
  if (state === 'Not checked' && checking) return <Badge variant="outline">Checking…</Badge>;
  return <Badge variant={state === 'Failed' ? 'destructive' : state === 'Connected' ? 'secondary' : 'outline'}>{state}</Badge>;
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
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button busy={busy === 'add'} type="submit" disabled={!!busy || !(form.claude || form.codex || form.opencode)}>Add</Button></div>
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
  }, [server.cwd, server.name]); // eslint-disable-line react-hooks/exhaustive-deps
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
  const { data, error, busy, act, load } = useSettings('config/mcp');
  const space = useSpace();
  const seen = JSON.parse(useSyncExternalStore(subscribe, kept, () => '{}'))[space];
  const checking = useSyncExternalStore(subscribe, () => running.has(space), () => false);
  const [open, setOpen] = useState(''); // the one form that is open: add, edit:<row> or signin:<row>
  const [q, setQ] = useState('');
  const [agent, setAgent] = useState('');
  const root = useRef(null), from = useRef('');
  useEffect(() => { if (data && !seen) check(space, data.servers, false); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { // back to the button the form was opened from
    if (open || !from.current) return;
    root.current?.querySelector(`[data-open="${CSS.escape(from.current)}"]`)?.focus();
    from.current = '';
  }, [open]);
  const show = (next) => mayLeave(() => setOpen(next));
  const close = () => { from.current = open; setOpen(''); };
  const found = (s) => {
    if (s.agent === 'opencode') return seen?.live?.[keyOf(s)];
    const status = s.cwd ? seen?.at?.[keyOf(s)] : seen?.health?.[s.name];
    return status && { status };
  };
  const toggle = async (s, on) => { if (await act('toggle', 'config/opencode/settings', { project: s.cwd, section: 'mcp', op: 'toggle', name: s.name, disabled: !on })) forget(space, s); };
  const remove = async (s) => { if (await act('remove', 'config/mcp/remove', s)) forget(space, s); };
  const rows = (data?.servers || []).map((s) => ({ ...s, key: `${s.agent}:${s.scope}:${keyOf(s)}` }));
  // a row with an open form stays, or searching would lose what was typed
  const shown = rows.filter((s) => open.endsWith(`:${s.key}`) || matches(s, q, agent));
  // the names Claude gives what it has from elsewhere
  const others = Object.entries(seen?.health || {}).filter(([name]) => /^(plugin:|claude\.ai )/.test(name));
  const elsewhere = others.filter(([name]) => matches({ agent: 'claude', name }, q, agent));
  return <div ref={root} className="flex flex-col gap-2">
    <div className="flex flex-wrap gap-2">
      {open !== 'add' && (data || !error) && <Button size="sm" data-open="add" onClick={() => show('add')}><Plus data-icon="inline-start"/>Add server</Button>}
      <Button busy={checking} size="sm" variant="outline" onClick={() => check(space, data.servers, true)} disabled={!data || checking}><RefreshCw data-icon="inline-start"/>Check connections</Button>
    </div>
    <Problem onRetry={error || data?.error ? load : undefined}>{error || data?.error || seen?.error}</Problem>
    {open === 'add' && <Typed><AddServer folders={data?.folders || []} busy={busy} onCancel={close} onAdd={async (body) => { if (await act('add', 'config/mcp', body)) close(); }}/></Typed>}
    {!data && !error && <Rows/>}
    {data && <Finder what="MCP servers" q={q} onQ={setQ} agent={agent} onAgent={setAgent} shown={shown.length + elsewhere.length} total={rows.length + others.length}/>}
    {data?.servers.length === 0 && <Muted>No servers added yet.</Muted>}
    {shown.map((s) => {
      const state = found(s), { reason } = connection(state?.status, state?.error);
      const edit = `edit:${s.key}`, signin = `signin:${s.key}`;
      return <Fragment key={s.key}>
        <Row className="config-server">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5"><b className="truncate font-medium">{s.name}</b><Badge variant="outline">{PROVIDERS[s.agent]}</Badge><State agent={s.agent} found={state} checking={checking}/></div>
            <div className="truncate font-mono text-xs text-muted-foreground" title={s.target}>{s.target}</div>
            <div className="truncate text-xs text-muted-foreground">{where(s)}{s.vars.length > 0 && ` · ${s.vars.join(', ')} set`}</div>
            {reason && <div className="text-xs break-words text-destructive">{reason}</div>}
          </div>
          {s.agent === 'opencode' && <>
            {state?.status === 'needs_auth' && state.methods.length > 0 && <Button size="sm" variant="outline" data-open={signin} onClick={() => show(signin)}>Sign in</Button>}
            <Button variant="ghost" size="icon-sm" disabled={!!busy} data-open={edit} aria-label={`Edit ${s.name}`} title="Edit" onClick={() => show(edit)}><Pencil/></Button>
            <Switch checked={!s.disabled} disabled={!!busy} onCheckedChange={(on) => toggle(s, on)} aria-label={`Use ${s.name}`}/>
          </>}
          <Button variant="ghost" size="icon-sm" disabled={!!busy} aria-label={`Remove ${s.name}`} title="Remove" onClick={() => onAsk({ title: `Remove ${s.name}?`, text: `${PROVIDERS[s.agent]} will no longer have this server (${where(s)}).`, action: 'Remove', run: () => remove(s) })}><Trash2/></Button>
        </Row>
        {open === edit && <Typed><EditServer server={s} busy={!!busy} onCancel={close}
          onSave={async (entry) => { if (await act('edit', 'config/opencode/settings', { project: s.cwd, section: 'mcp', op: 'edit', name: s.name, entry })) { forget(space, s); close(); } }}/></Typed>}
        {open === signin && state?.methods && <Typed><div className="rounded-xl border bg-card p-4 shadow-xs"><p className="mb-2 text-sm font-medium">Sign in to {s.name}</p>
          <SignIn provider={state.integrationID} directory={s.cwd || undefined} methods={state.methods} onCancel={close} onDone={() => { close(); check(space, data.servers, false); }}/></div></Typed>}
      </Fragment>;
    })}
    {elsewhere.length > 0 && <><Muted>From plugins and claude.ai:</Muted>{elsewhere.map(([name, status]) => <Row key={name}>
      <div className="min-w-0 flex-1"><div className="truncate">{name}</div>{connection(status).reason && <div className="text-xs break-words text-destructive">{connection(status).reason}</div>}</div>
      <State agent="claude" found={{ status }} checking={checking}/></Row>)}</>}
    <Muted>Open chats pick up changes at your next message. A server that needs a browser sign-in has to be signed in from a terminal (<code className="font-mono">claude mcp login</code>); an OpenCode one can be signed in here.</Muted>
  </div>;
}

function Skills() {
  const why = useWhy('providers'); // it restarts every running chat
  const { data, error, busy, act, load } = useSettings('config/skills');
  const [reloaded, setReloaded] = useState(null);
  const [q, setQ] = useState('');
  const [agent, setAgent] = useState('');
  const shown = (data?.skills || []).filter((s) => matches(s, q, agent));
  return <div className="flex flex-col gap-2">
    <Button busy={!!busy} size="sm" variant="outline" className="self-start" disabled={!!busy || !!why} title={why || undefined} onClick={async () => { const r = await act('reload', 'config/reload', {}); if (r) setReloaded(r.chats); }}><RefreshCw data-icon="inline-start"/>Reload in open chats</Button>
    <Problem onRetry={load}>{error}</Problem>
    {reloaded !== null && <Muted>{reloaded ? `Reloaded in ${reloaded} running ${reloaded === 1 ? 'chat' : 'chats'}.` : 'No chat is running; the next one reads them fresh.'}</Muted>}
    {!data && !error && <Rows/>}
    {data && <Finder what="skills" q={q} onQ={setQ} agent={agent} onAgent={setAgent} shown={shown.length} total={data.skills.length}/>}
    {data?.skills.length === 0 && <Muted>No skills of your own yet.</Muted>}
    {shown.map((s) => <Row key={`${s.agent}:${s.where}:${s.name}`} className="config-skill">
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
  const { data, error, busy, act, load } = useSettings('config/plugins');
  const [q, setQ] = useState('');
  const [mine, setMine] = useState('');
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
  const shown = (data?.installed || []).filter((p) => matches({ name: p.id }, mine, ''));
  return <div className="flex flex-col gap-2">
    <Problem onRetry={error ? load : undefined}>{error || trouble}</Problem>
    {why && <Muted>Plugins are for everyone here. {why}</Muted>}
    {!data && !error && <Rows/>}
    {data && <Finder what="installed plugins" q={mine} onQ={setMine} shown={shown.length} total={data.installed.length}/>}
    {shown.map((p) => <Row key={`${p.id}:${p.scope}`} className="config-plugin">
      <div className="min-w-0 flex-1"><div className="truncate font-medium">{p.id}</div><div className="truncate text-xs text-muted-foreground">{p.version}{p.scope !== 'user' && ` · ${p.scope}: change it with claude plugin in that folder`}</div></div>
      {busy.endsWith(`:${p.id}`) && <Spinner/>}
      {p.scope === 'user' && <>
        <Button variant="ghost" size="icon-sm" disabled={off} onClick={() => run({ action: 'update', id: p.id })} aria-label={`Update ${p.id}`} title="Update"><RefreshCw/></Button>
        <Button variant="ghost" size="icon-sm" disabled={off} aria-label={`Remove ${p.id}`} title="Remove" onClick={() => onAsk({ title: `Remove ${p.id}?`, text: 'Its skills, commands and servers go with it.', action: 'Remove', run: () => run({ action: 'uninstall', id: p.id }) })}><Trash2/></Button>
        <Switch checked={p.enabled} disabled={off} onCheckedChange={(on) => run({ action: on ? 'enable' : 'disable', id: p.id })} aria-label={`Use ${p.id}`}/>
      </>}
    </Row>)}
    <form onSubmit={search} className="mt-2 flex gap-2"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a plugin…" aria-label="Find a plugin"/><Button busy={searching} type="submit" variant="outline" disabled={searching}>Search</Button></form>
    {found?.length === 0 && <Muted>Nothing matches.</Muted>}
    {found?.map((p) => <Row key={p.id} className="config-found">
      <div className="min-w-0 flex-1"><div className="truncate font-medium">{p.id}</div><div className="line-clamp-2 text-xs text-muted-foreground">{p.description}</div></div>
      {have.has(p.id) ? <Badge variant="secondary">installed</Badge> : <Button busy={busy === `install:${p.id}`} size="sm" variant="outline" disabled={off} onClick={() => onAsk({ title: `Install ${p.id}?`, text: 'A plugin can run its own code on this server. Install only what you trust.', action: 'Install', run: () => run({ action: 'install', id: p.id }) })}>Install</Button>}
    </Row>)}
    {data && <>
      <p className="mt-4 text-sm font-semibold">Marketplaces</p>
      {data.marketplaces.map((m) => <Row key={m.name}>
        <div className="min-w-0 flex-1"><div className="truncate">{m.name}</div><div className="truncate text-xs text-muted-foreground">{m.source}</div></div>
        <Button variant="ghost" size="icon-sm" disabled={off} aria-label={`Remove marketplace ${m.name}`} title="Remove" onClick={() => onAsk({ title: `Remove ${m.name}?`, text: 'Plugins installed from it are removed too.', action: 'Remove', run: () => run({ action: 'marketplaceRemove', id: m.name }) })}><Trash2/></Button>
      </Row>)}
      <form onSubmit={async (e) => { e.preventDefault(); if (await run({ action: 'marketplaceAdd', source: source.trim() })) setSource(''); }} className="flex gap-2">
        <Input value={source} onChange={(e) => setSource(e.target.value)} placeholder="owner/repo or git address" aria-label="Marketplace to add" required/><Button busy={busy === 'marketplaceAdd:'} type="submit" variant="outline" disabled={off}>Add marketplace</Button>
      </form>
    </>}
    <Muted>Claude plugins only. Open chats pick up changes at your next message.</Muted>
  </div>;
}

const SCREENS = { connectors: Servers, skills: Skills, plugins: Plugins };

// part: connectors (the MCP servers), skills or plugins
export default function Connectors({ part }) {
  const [ask, setAsk] = useState(null);
  const own = !!useSpaces(), space = useSpace();
  const why = useWhy('tools'), shared = useWhy('providers');
  const Screen = SCREENS[part];
  return <div className="flex flex-col gap-2">
    <SpaceSwitch className="self-start" onChange={(next) => { mayLeave(() => chooseSpace(next)); return false; }}/>
    {why ? <Refused>{why}</Refused> : <>
      {part === 'connectors' && shared && !own && <Muted>What is set up for all projects can be changed by an administrator only.</Muted>}
      <Screen key={space} onAsk={setAsk}/>
    </>}
    <Confirm ask={ask} onClose={() => setAsk(null)}/>
  </div>;
}
