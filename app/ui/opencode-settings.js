'use client';

// OpenCode's common settings as forms, or the whole file as text, for all projects or one. Each change is saved into its own config or Markdown files;
// a saved secret never comes back.
import { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted, Problem, Row, Rows } from './forms';
import ModelPicker from './model-picker';
import OpencodeEditor from './opencode-editor';
import { agentApi, shortened } from '../../lib/chat';
import { mayLeave } from '../../lib/unsaved';

const ACTIONS = ['*', 'shell', 'edit', 'read', 'glob', 'grep', 'webfetch', 'websearch', 'external_directory', 'subagent', 'skill', 'question', 'homebot_*'];
const TEMPLATES = {
  agents: '---\ndescription: \nmode: subagent\n---\n\nWhat this agent does.\n',
  commands: '---\ndescription: \n---\n\nThe prompt. $ARGUMENTS is what follows the command.\n',
  skills: '---\nname: \ndescription: \n---\n\nWhen and how to use this skill.\n',
};
const Heading = ({ children, note }) => <div className="mt-4"><h2 className="text-sm font-semibold">{children}</h2>{note && <p className="text-xs text-muted-foreground">{note}</p>}</div>;
const Choice = ({ label, value, options, onChange }) => <ToggleGroup variant="outline" value={[value]} onValueChange={([v]) => v !== undefined && onChange(v)} aria-label={label} className="flex-wrap">
  {options.map(([v, shown]) => <ToggleGroupItem key={v} value={v} className="aria-pressed:border-sidebar-primary">{shown}</ToggleGroupItem>)}
</ToggleGroup>;
const Form = ({ onSubmit, onCancel, busy, save = 'Save', children }) => <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }} className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs">
  {children}
  <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" disabled={busy}>{save}</Button></div>
</form>;
const Add = ({ children, onClick }) => <Button size="sm" variant="outline" className="self-start" onClick={onClick}><Plus data-icon="inline-start"/>{children}</Button>;
const Icon = ({ label, onClick, disabled, children }) => <Button variant="ghost" size="icon-sm" onClick={onClick} disabled={disabled} aria-label={label} title={label}>{children}</Button>;
const Text = ({ id, label, value, onChange, ...rest }) => <Field><FieldLabel htmlFor={id}>{label}</FieldLabel><Input id={id} value={value} onChange={(e) => onChange(e.target.value)} {...rest}/></Field>;
const Area = ({ id, label, value, onChange, ...rest }) => <Field><FieldLabel htmlFor={id}>{label}</FieldLabel><Textarea id={id} className="max-h-72 min-h-32 font-mono text-xs" value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} {...rest}/></Field>;

function Models({ data, save, busy }) {
  const [providers, setProviders] = useState([]);
  useEffect(() => { agentApi('opencode/providers').then((d) => setProviders(d.providers), () => {}); }, []);
  const models = [{ value: '', label: 'Not set' }, ...providers.flatMap((p) => p.models.map((m) => ({ value: `${p.id}/${m.id}`, label: m.name, group: p.name })))];
  const row = (field, title) => {
    const value = data[field];
    const all = !value || models.some((m) => m.value === value) ? models : [...models, { value, label: value }];
    return <Row className="justify-between"><span>{title}</span><ModelPicker name={title} models={all} model={value} label={all.find((m) => m.value === value)?.label || value} onEffort={() => {}}
      onPick={(model) => !busy && save({ section: 'models', [field]: model })}/></Row>;
  };
  return <><Heading note="The small model writes chat titles.">Models</Heading>{row('model', 'Default model')}{row('smallModel', 'Small model')}</>;
}

function Permissions({ data, save, busy, onAsk }) {
  const [edit, setEdit] = useState(null); // { index, action, resource, effect }; index -1 is a new one
  const set = (k) => (v) => setEdit((e) => ({ ...e, [k]: v }));
  const rules = data.permissions;
  const submit = async () => {
    const { index, ...rule } = edit;
    if (await save({ section: 'permissions', ...(index < 0 ? { op: 'add' } : { op: 'edit', index }), rule })) setEdit(null);
  };
  return <>
    <Heading note="Read from top to bottom: the last rule that matches wins, so put general rules first. A chat’s own permission setting comes before them (in Read only and Auto, only your deny rules apply).">Permissions</Heading>
    {rules.map((r, i) => <Row key={i} className="config-rule flex-wrap justify-end py-2 sm:flex-nowrap">
      <Badge variant={r.effect === 'deny' ? 'destructive' : 'outline'}>{r.effect}</Badge>
      <div className="min-w-0 flex-1 basis-2/3 break-all font-mono text-xs sm:basis-0">{r.action} · {r.resource}</div>
      <Icon label="Move up" disabled={busy || !i} onClick={() => save({ section: 'permissions', op: 'move', index: i, to: i - 1 })}><ArrowUp/></Icon>
      <Icon label="Move down" disabled={busy || i === rules.length - 1} onClick={() => save({ section: 'permissions', op: 'move', index: i, to: i + 1 })}><ArrowDown/></Icon>
      <Icon label="Edit rule" disabled={busy} onClick={() => setEdit({ index: i, ...r })}><Pencil/></Icon>
      <Icon label="Remove rule" disabled={busy} onClick={() => onAsk({ title: 'Remove this rule?', text: `${r.effect} ${r.action} · ${r.resource}`, action: 'Remove', run: () => save({ section: 'permissions', op: 'remove', index: i }) })}><Trash2/></Icon>
    </Row>)}
    {edit ? <Form onSubmit={submit} onCancel={() => setEdit(null)} busy={busy}>
      <Text id="rule-action" label="Action" value={edit.action} onChange={set('action')} list="rule-actions" required/>
      <datalist id="rule-actions">{ACTIONS.map((a) => <option key={a} value={a}/>)}</datalist>
      <Text id="rule-resource" label="What it applies to" value={edit.resource} onChange={set('resource')} placeholder="git push *" className="font-mono" required/>
      <Choice label="Effect" value={edit.effect} onChange={set('effect')} options={[['allow', 'Allow'], ['ask', 'Ask'], ['deny', 'Deny']]}/>
    </Form> : <Add onClick={() => setEdit({ index: -1, action: 'shell', resource: '*', effect: 'ask' })}>Add rule</Add>}
  </>;
}

function Strings({ title, note, section, items, save, busy, onAsk, placeholder }) {
  const [edit, setEdit] = useState(null); // { index, value }
  return <>
    <Heading note={note}>{title}</Heading>
    {items.map((item, i) => <Row key={i} className={`config-${section}`}>
      <div className="min-w-0 flex-1 truncate font-mono text-xs" title={item}>{item}</div>
      <Icon label={`Edit ${item}`} disabled={busy} onClick={() => setEdit({ index: i, value: item })}><Pencil/></Icon>
      <Icon label={`Remove ${item}`} disabled={busy} onClick={() => onAsk({ title: 'Remove this entry?', text: item, action: 'Remove', run: () => save({ section, op: 'remove', index: i }) })}><Trash2/></Icon>
    </Row>)}
    {edit ? <Form busy={busy} onCancel={() => setEdit(null)} onSubmit={async () => { if (await save({ section, ...(edit.index < 0 ? { op: 'add' } : { op: 'edit', index: edit.index }), value: edit.value })) setEdit(null); }}>
      <Text id={`${section}-value`} label={title} value={edit.value} onChange={(value) => setEdit({ ...edit, value })} placeholder={placeholder} className="font-mono" required/>
    </Form> : <Add onClick={() => setEdit({ index: -1, value: '' })}>Add to {title.toLowerCase()}</Add>}
  </>;
}

const EMPTY = { agents: { description: '', mode: '', model: '', system: '', steps: '', disabled: false }, commands: { template: '', description: '', agent: '', model: '' } };

// agents, commands and skills: entries in the config and Markdown files, each edited where it lives
function Entries({ kind, title, one, data, save, busy, onAsk }) {
  const [edit, setEdit] = useState(null); // { where: 'config' | 'file', fresh, name, id?, text? | ...fields }
  const set = (k) => (v) => setEdit((e) => ({ ...e, [k]: v }));
  const entries = data[kind === 'skills' ? 'none' : kind] || [];
  const files = data.files.filter((f) => f.kind === kind);
  const start = (where) => ({ where, fresh: true, name: edit?.name || '', ...(where === 'file' ? { text: TEMPLATES[kind] } : EMPTY[kind]) });
  async function submit() {
    const { where, fresh, name, id, ...fields } = edit;
    const body = where === 'file' ? { section: 'files', op: 'save', kind, ...(fresh ? { name: name.trim() } : { id }), text: fields.text }
      : { section: kind, op: fresh ? 'add' : 'edit', name: fresh ? name.trim() : name, entry: fields };
    if (await save(body)) setEdit(null);
  }
  const remove = (name, body) => onAsk({ title: `Remove ${name}?`, text: `The ${one} is deleted from where it is written.`, action: 'Remove', run: () => save(body) });
  const row = (key, name, note, where, onEdit, onRemove) => <Row key={key} className={`config-${kind}`}>
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-1.5"><b className="truncate font-medium">{name}</b><Badge variant="outline">{where}</Badge></div>
      <div className="truncate text-xs text-muted-foreground">{note}</div>
    </div>
    {onEdit && <Icon label={`Edit ${name}`} disabled={busy} onClick={onEdit}><Pencil/></Icon>}
    <Icon label={`Remove ${name}`} disabled={busy} onClick={onRemove}><Trash2/></Icon>
  </Row>;
  return <>
    <Heading note={kind === 'skills' ? 'OpenCode also reads Claude’s skills folders and .agents/skills.' : undefined}>{title}</Heading>
    {entries.map((e) => row(`config:${e.name}`, e.name, e.description, 'config',
      () => setEdit({ where: 'config', fresh: false, ...EMPTY[kind], ...e }), () => remove(e.name, { section: kind, op: 'remove', name: e.name })))}
    {files.map((f) => row(f.id, f.name, f.cut ? 'Too large or unreadable: edit it on the server.' : f.description || shortened(f.path, ''), 'file',
      f.cut ? null : () => setEdit({ where: 'file', fresh: false, name: f.name, id: f.id, text: f.text }), () => remove(f.name, { section: 'files', op: 'remove', kind, id: f.id })))}
    {edit ? <Form onSubmit={submit} onCancel={() => setEdit(null)} busy={busy}>
      {edit.fresh && kind !== 'skills' && <Choice label="Where it is written" value={edit.where} onChange={(where) => where !== edit.where && setEdit(start(where))} options={[['file', 'Markdown file'], ['config', 'In the config']]}/>}
      {edit.fresh ? <Text id={`${kind}-name`} label="Name" value={edit.name} onChange={set('name')} required/> : <b className="font-medium">{edit.name}</b>}
      {edit.where === 'file' ? <Area id={`${kind}-text`} label="File" value={edit.text} onChange={set('text')}/> : <>
        <Text id={`${kind}-description`} label="Description" value={edit.description} onChange={set('description')}/>
        <Text id={`${kind}-model`} label="Model (provider/model, optional)" value={edit.model} onChange={set('model')} className="font-mono"/>
        {kind === 'agents' ? <>
          <Area id="agents-system" label="System prompt" value={edit.system} onChange={set('system')}/>
          <Choice label="Mode" value={edit.mode} onChange={set('mode')} options={[['', 'Default'], ['primary', 'Primary'], ['subagent', 'Subagent'], ['all', 'Both']]}/>
          <Text id="agents-steps" label="Most steps (optional)" type="number" min="1" value={edit.steps} onChange={set('steps')}/>
          <label className="flex items-center gap-2 text-sm"><Switch checked={edit.disabled} onCheckedChange={set('disabled')}/>Switched off</label>
        </> : <>
          <Area id="commands-template" label="Prompt" value={edit.template} onChange={set('template')} required/>
          <Text id="commands-agent" label="Agent (optional)" value={edit.agent} onChange={set('agent')}/>
        </>}
      </>}
    </Form> : <Add onClick={() => setEdit(start('file'))}>Add {one}</Add>}
  </>;
}

function Plugins({ data, loaded, save, busy, onAsk }) {
  const [value, setValue] = useState('');
  // OpenCode may still list one that was just switched off
  const running = (loaded?.plugins || []).filter((l) => !data.plugins.some((p) => p.off && p.spec === l.id));
  const idOf = (p) => running.find((l) => l.spec === p.spec || (p.path && l.spec === p.path))?.id;
  const known = new Set(data.plugins.filter((p) => !p.off).map(idOf).filter(Boolean));
  const off = (id) => save({ section: 'plugins', op: 'off', id });
  const row = (key, name, note, toggle, remove) => <Row key={key} className="config-plugins">
    <div className="min-w-0 flex-1"><div className="truncate font-medium" title={name}>{name}</div>{note && <div className="truncate text-xs text-muted-foreground">{note}</div>}</div>
    {remove && <Icon label={`Remove ${name}`} disabled={busy} onClick={remove}><Trash2/></Icon>}
    {toggle}
  </Row>;
  const use = (name, on, change) => <Switch checked={on} disabled={busy} onCheckedChange={change} aria-label={`Use ${name}`}/>;
  return <>
    <Heading note="A plugin can be switched off once OpenCode has loaded it.">Plugins</Heading>
    {data.plugins.map((p, i) => {
      const id = !p.off && idOf(p);
      return row(i, p.spec, p.off ? 'Switched off' : [p.options && 'has options', !id && 'not loaded'].filter(Boolean).join(' · '),
        p.off ? use(p.spec, false, () => save({ section: 'plugins', op: 'remove', index: i })) : id ? use(p.spec, true, () => off(id)) : null,
        p.off ? null : () => onAsk({ title: `Remove ${p.spec}?`, text: 'It is taken out of the config.', action: 'Remove', run: () => save({ section: 'plugins', op: 'remove', index: i }) }));
    })}
    {running.filter((l) => !known.has(l.id)).map((l) => row(l.id, l.id, shortened(l.spec || '', ''), use(l.id, true, () => off(l.id))))}
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); onAsk({ title: `Add ${value.trim()}?`, text: 'A plugin can run its own code on this server. Add only what you trust.', action: 'Add', run: async () => { if (await save({ section: 'plugins', op: 'add', value: value.trim() })) setValue(''); } }); }}>
      <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder="package name or folder" aria-label="Plugin to add" className="font-mono" required/><Button type="submit" variant="outline" disabled={busy}>Add plugin</Button>
    </form>
  </>;
}

export default function OpencodeSettings({ onAsk }) {
  const [project, setProject] = useState('');
  const [view, setView] = useState('forms');
  const [data, setData] = useState();
  const [folders, setFolders] = useState([]);
  const [loaded, setLoaded] = useState();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const at = encodeURIComponent(project);
  const load = useCallback(async () => {
    try { const d = await agentApi(`config/opencode/settings?project=${at}`); setData(d); setFolders(d.folders); setError(''); } catch (e) { setError(e.message); }
    agentApi(`config/opencode/loaded?project=${at}`).then(setLoaded, () => {}); // only with OpenCode installed and running
  }, [at]);
  useEffect(() => { setData(undefined); setLoaded(undefined); load(); }, [load]);
  const show = (next) => { if (next !== view) mayLeave(() => { if (next === 'forms') load(); setView(next); }); };
  async function save(change) {
    setBusy(true); setError('');
    try {
      await agentApi('config/opencode/settings', { project, revision: data.revision, ...change });
      await load();
      setTimeout(load, 1500); // OpenCode reads its files a moment later
      return true;
    }
    catch (e) { await load(); setError(e.message); return false; }
    finally { setBusy(false); }
  }
  const places = [{ value: 'all', label: 'All projects' }, ...folders.map((f) => ({ value: f, label: shortened(f, '') }))];
  const props = { data, save, busy, onAsk };
  return <div className="opencode-settings flex flex-col gap-2">
    <Select value={project || 'all'} onValueChange={(v) => mayLeave(() => setProject(v === 'all' ? '' : v))} items={places}><SelectTrigger aria-label="Settings for" className="w-full"><SelectValue/></SelectTrigger><SelectContent><SelectGroup>{places.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectGroup></SelectContent></Select>
    <Choice label="How to edit" value={view} onChange={show} options={[['forms', 'Forms'], ['file', 'Config file']]}/>
    {view === 'file' ? <OpencodeEditor key={project} project={project} onAsk={onAsk}/> : <>
    <Problem onRetry={data ? undefined : load}>{error}</Problem>
    {!data && !error && <Rows/>}
    {data && <div key={project} className="flex flex-col gap-2">
      <Muted>Written to <code className="font-mono break-all">{shortened(data.file, '')}</code>{project ? ', which may be committed with the project.' : '.'} Open chats pick up changes at your next message.</Muted>
      {data.untrusted?.length > 0 && <div className="flex flex-col items-start gap-2">
        <Problem>{`${data.untrusted.join(', ')} has its own agent settings, plugins or commands. Until you trust it, OpenCode is off here and Claude leaves them out.`}</Problem>
        <Button variant="outline" disabled={busy} onClick={() => onAsk({ title: 'Trust this folder?', text: 'Its plugins and servers run code on this server, and its settings can send your provider keys elsewhere. Read them first.', action: 'Trust', run: async () => {
          try { await agentApi('config/opencode/trust', { project }); await load(); } catch (e) { setError(e.message); }
        } })}>Trust this folder</Button>
      </div>}
      {data.problem ? <Problem>{`The config file has a mistake, so the forms are off. Fix it in the config editor, or in the file. ${data.problem}`}</Problem> : <>
        {data.old.length > 0 && <Muted>Written in an older way, so not shown here: {data.old.join(', ')}. Change these in the config editor, or in the file.</Muted>}
        <Models {...props}/>
        <Permissions {...props}/>
      </>}
      <Entries kind="agents" title="Agents" one="agent" {...props}/>
      <Entries kind="commands" title="Commands" one="command" {...props}/>
      <Entries kind="skills" title="Skills" one="skill" {...props}/>
      {!data.problem && <>
        {!data.old.includes('skills') && <Strings title="Skill folders" section="skills" items={data.skills} placeholder="folder or https address" {...props}/>}
        <Strings title="Instructions" note="Files and addresses read into every chat. Your AGENTS.md is under Memory and rules." section="instructions" items={data.instructions} placeholder="docs/*.md or https address" {...props}/>
        <Plugins loaded={loaded} {...props}/>
      </>}
    </div>}
    </>}
  </div>;
}
