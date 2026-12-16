'use client';

// The board: tickets (epics, features, stories, bugs, tasks) in columns. A ticket with a workflow runs it when it moves into a
// working column, and its card follows the step that is running. The ticket holds the plan, the steps' reports and what is inside it.
// Columns, ticket types, points and workflows are all settings. Phone and desktop are one design: on a phone one column shows at a time.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Background, Controls, Handle, Position, ReactFlow, ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ArrowDown, ArrowUp, Bot, ChevronLeft, Hand, Plus, Settings2, SquareKanban, Trash2, Workflow } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Problem } from './forms';
import StatusDot from './status-dot';
import { when } from './apps';
import { Preview } from './files';
import { agentApi, modesFor } from '../../lib/chat';

const DOT = { needs: 'asking', gated: 'asking', running: 'running', done: 'finished', failed: 'failed', stopped: 'failed', waiting: '', idle: '' };
const AGENTS = [['claude', 'Claude'], ['codex', 'Codex']];
const ROLES = [['backlog', 'Backlog (new tickets land here)'], ['todo', 'To-do (waiting to start)'], ['work', 'Working (dropping a card here starts it)'], ['needs', 'Needs you'], ['done', 'Done']];
const COLORS = ['gray', 'blue', 'green', 'amber', 'red', 'violet', 'teal'];
const EDGE = { gray: 'border-l-zinc-500', blue: 'border-l-blue-500', green: 'border-l-emerald-500', amber: 'border-l-amber-500', red: 'border-l-red-500', violet: 'border-l-violet-500', teal: 'border-l-teal-500' };
const TINT = { gray: 'text-zinc-500', blue: 'text-blue-500', green: 'text-emerald-500', amber: 'text-amber-500', red: 'text-red-500', violet: 'text-violet-500', teal: 'text-teal-500' };
const PRIORITIES = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['urgent', 'Urgent']];
const NONE = '-';
const slug = (name, taken) => { const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^(?![a-z])/, 'x').slice(0, 24) || 'x'; let id = base, i = 2; while (taken.includes(id)) id = `${base}-${i++}`; return id; };
const prLink = (notes = '') => notes.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/)?.[0] || '';
const themeNow = () => (document.documentElement.classList.contains('dark') ? 'dark' : 'light');

function useNarrow() {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => { const m = matchMedia('(max-width: 999px)'); const on = () => setNarrow(m.matches); on(); m.addEventListener('change', on); return () => m.removeEventListener('change', on); }, []);
  return narrow;
}

function useBoard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => agentApi('tasks').then((d) => { setData(d); setError(''); }, (e) => setError(e.message)), []);
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);
  return { data, error, load, setData };
}

function Pick({ id, value, onChange, items, label }) {
  return <Select value={value} onValueChange={onChange} items={items.map(([v, l]) => ({ value: v, label: l }))}>
    <SelectTrigger id={id} className="w-full" aria-label={label}><SelectValue/></SelectTrigger>
    <SelectContent><SelectGroup>{items.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}
const Field = ({ id, label, children, className = '' }) => <div className={`flex min-w-0 flex-col gap-1 ${className}`}><Label htmlFor={id} className="text-[11px] text-muted-foreground">{label}</Label>{children}</div>;
const Toggle = ({ id, label, checked, onChange }) => <label htmlFor={id} className="flex items-center gap-2 text-xs"><Switch id={id} size="sm" checked={checked} onCheckedChange={onChange}/>{label}</label>;
const Markdown = ({ text }) => <div className="text-sm"><Preview file={{ path: '', content: text }} onOpenFile={() => {}} theme={themeNow()}/></div>;

// ---------- workflow graph and editor ----------

function StepNode({ data }) {
  const { node, state, selected, columnName } = data;
  return <div className={`w-48 rounded border bg-card px-3 py-2 text-card-foreground ${selected ? 'ring-2 ring-ring' : ''}`}>
    <Handle type="target" position={Position.Left}/>
    <div className="flex items-center gap-2"><StatusDot state={DOT[state] || ''}/><span className="truncate text-sm font-medium">{node.name}</span>{node.gate && <Hand className="size-3 text-muted-foreground" aria-label="Waits for your OK"/>}</div>
    <div className="truncate text-xs text-muted-foreground">{node.provider}{node.model ? ` · ${node.model}` : ''} · {node.mode}{columnName ? ` · ${columnName}` : ''}</div>
    <Handle type="source" position={Position.Right}/>
  </div>;
}
const TYPES = { step: StepNode };

function Graph({ wf, board, states = null, selected = '', onSelect, onChange }) {
  const editable = !!onChange;
  const name = (c) => board?.columns.find((x) => x.id === c)?.name || '';
  const nodes = useMemo(() => wf.nodes.map((n) => ({ id: n.id, type: 'step', position: { x: n.x, y: n.y }, selected: n.id === selected,
    data: { node: n, columnName: name(n.column), state: states?.[n.id]?.live?.state === 'needs' ? 'needs' : states?.[n.id]?.state, selected: n.id === selected } })), [wf, states, selected, board]); // eslint-disable-line react-hooks/exhaustive-deps
  const edges = useMemo(() => wf.edges.map((e) => ({ id: `${e.from}>${e.to}`, source: e.from, target: e.to, animated: states?.[e.from]?.state === 'done' && states?.[e.to]?.state === 'running' })), [wf, states]);
  const onNodesChange = (changes) => {
    let next = wf;
    for (const c of changes) {
      if (c.type === 'position' && c.position) next = { ...next, nodes: next.nodes.map((n) => (n.id === c.id ? { ...n, x: c.position.x, y: c.position.y } : n)) };
      if (c.type === 'remove') next = { ...next, nodes: next.nodes.filter((n) => n.id !== c.id), edges: next.edges.filter((e) => e.from !== c.id && e.to !== c.id) };
    }
    if (next !== wf) onChange(next);
  };
  const onEdgesChange = (changes) => {
    const gone = new Set(changes.filter((c) => c.type === 'remove').map((c) => c.id));
    if (gone.size) onChange({ ...wf, edges: wf.edges.filter((e) => !gone.has(`${e.from}>${e.to}`)) });
  };
  return <div className="h-64 min-h-0 overflow-hidden rounded border md:h-80">
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={TYPES} colorMode={themeNow()} fitView proOptions={{ hideAttribution: true }}
      nodesDraggable={editable} nodesConnectable={editable} elementsSelectable deleteKeyCode={editable ? ['Backspace', 'Delete'] : null}
      onNodeClick={(_, n) => onSelect?.(n.id)} onPaneClick={() => onSelect?.('')}
      onNodesChange={editable ? onNodesChange : undefined} onEdgesChange={editable ? onEdgesChange : undefined}
      onConnect={editable ? ({ source, target }) => source !== target && !wf.edges.some((e) => e.from === source && e.to === target) && onChange({ ...wf, edges: [...wf.edges, { from: source, to: target }] }) : undefined}>
      <Background/><Controls showInteractive={false}/>
    </ReactFlow>
  </div>;
}

// a step's settings: who does it, how freely, with which skills, where its card sits, whether it waits for you, and what it is told
function StepForm({ node, board, onChange, onRemove }) {
  const set = (k) => (v) => onChange({ ...node, [k]: v, ...(k === 'provider' && v !== 'claude' && node.mode === 'auto' ? { mode: 'edits' } : {}) });
  return <div className="grid gap-3 rounded border p-3 sm:grid-cols-2">
    <Field id="step-name" label="Step name"><Input id="step-name" value={node.name} maxLength={40} onChange={(e) => set('name')(e.target.value)}/></Field>
    <Field id="step-agent" label="Agent"><Pick id="step-agent" value={node.provider} onChange={set('provider')} items={AGENTS}/></Field>
    <Field id="step-mode" label="Permissions"><Pick id="step-mode" value={node.mode} onChange={set('mode')} items={modesFor(node.provider)}/></Field>
    <Field id="step-column" label="Card sits in, while this step runs"><Pick id="step-column" value={node.column || NONE} onChange={(v) => set('column')(v === NONE ? '' : v)} items={[[NONE, 'Where it already is'], ...board.columns.filter((c) => c.role === 'work').map((c) => [c.id, c.name])]}/></Field>
    <Field id="step-model" label="Model (blank for the default)"><Input id="step-model" value={node.model} placeholder="e.g. opus" onChange={(e) => set('model')(e.target.value.trim())}/></Field>
    <Field id="step-effort" label="Effort (blank for the default)"><Input id="step-effort" value={node.effort} placeholder="e.g. high" onChange={(e) => set('effort')(e.target.value.trim().toLowerCase())}/></Field>
    <Field id="step-skills" label="Skills, separated by spaces" className="sm:col-span-2"><Input id="step-skills" value={node.skills.join(' ')} placeholder="e.g. superpowers:writing-plans" onChange={(e) => set('skills')(e.target.value.split(/\s+/).filter(Boolean))}/></Field>
    <div className="sm:col-span-2"><Toggle id="step-gate" label="Wait for my OK before this step starts" checked={!!node.gate} onChange={set('gate')}/></div>
    <Field id="step-prompt" label="What this step does" className="sm:col-span-2"><Textarea id="step-prompt" value={node.prompt} rows={4} onChange={(e) => set('prompt')(e.target.value)}/></Field>
    <div className="sm:col-span-2"><Button variant="outline" size="sm" onClick={onRemove}><Trash2/>Remove step</Button></div>
  </div>;
}

function Editor({ workflows, board, onSaved }) {
  const [wf, setWf] = useState(workflows[0]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const node = wf.nodes.find((n) => n.id === selected);
  const save = async () => {
    setSaving(true);
    try { onSaved(await agentApi('tasks/workflows', { workflow: wf })); setError(''); } catch (e) { setError(e.message); } finally { setSaving(false); }
  };
  const remove = async () => { try { onSaved(await agentApi('tasks/workflows', { remove: wf.id })); setWf(workflows.find((w) => w.id !== wf.id)); setError(''); } catch (e) { setError(e.message); } };
  const add = () => {
    let i = wf.nodes.length + 1; while (wf.nodes.some((n) => n.id === `step-${i}`)) i++;
    const last = wf.nodes.at(-1);
    const n = { id: `step-${i}`, name: `Step ${i}`, provider: 'claude', model: '', effort: '', mode: 'edits', skills: [], prompt: '', x: (last?.x ?? -260) + 260, y: last?.y ?? 0, column: last?.column || '', gate: false };
    setWf({ ...wf, nodes: [...wf.nodes, n], edges: last ? [...wf.edges, { from: last.id, to: n.id }] : wf.edges });
    setSelected(n.id);
  };
  const copy = () => { let i = 2; while (workflows.some((w) => w.id === `${wf.id.slice(0, 26)}-${i}`)) i++; setWf({ ...structuredClone(wf), id: `${wf.id.slice(0, 26)}-${i}`, name: `${wf.name} (copy)`.slice(0, 60) }); };
  return <div className="flex flex-col gap-3">
    <div className="flex flex-wrap items-end gap-2">
      <Field id="wf-pick" label="Workflow" className="min-w-40 flex-1"><Pick id="wf-pick" value={workflows.some((w) => w.id === wf.id) ? wf.id : ''} onChange={(id) => { setWf(workflows.find((w) => w.id === id)); setSelected(''); }} items={workflows.map((w) => [w.id, w.name])}/></Field>
      <Field id="wf-name" label="Name" className="min-w-40 flex-1"><Input id="wf-name" value={wf.name} maxLength={60} onChange={(e) => setWf({ ...wf, name: e.target.value })}/></Field>
      <Button variant="outline" onClick={copy}>Save as new…</Button>
    </div>
    <Toggle id="wf-worktree" label="Each ticket gets its own worktree and branch (turn off for read-only workflows, which then work in the project folder)" checked={wf.worktree !== false} onChange={(v) => setWf({ ...wf, worktree: v })}/>
    <Graph wf={wf} board={board} selected={selected} onSelect={setSelected} onChange={setWf}/>
    <p className="text-xs text-muted-foreground">Each step is its own chat with its own agent, permissions and skills. Drag from a step’s right edge to another step to make it wait for the first. Select a link or step and press Delete to remove it. Steps with nothing between them run at the same time.</p>
    {node && <StepForm key={node.id} node={node} board={board} onChange={(n) => setWf({ ...wf, nodes: wf.nodes.map((x) => (x.id === n.id ? n : x)) })}
      onRemove={() => { setWf({ ...wf, nodes: wf.nodes.filter((x) => x.id !== node.id), edges: wf.edges.filter((e) => e.from !== node.id && e.to !== node.id) }); setSelected(''); }}/>}
    <Problem>{error}</Problem>
    <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={add}><Plus/>Add step</Button><Button onClick={save} disabled={saving}>Save workflow</Button>
      {workflows.some((w) => w.id === wf.id) && <Button variant="ghost" onClick={remove}><Trash2/>Remove workflow</Button>}</div>
  </div>;
}

// ---------- board settings ----------

function Settings({ board, workflows, onSaved }) {
  const [b, setB] = useState(structuredClone(board));
  const [points, setPoints] = useState(board.points.join(', '));
  const [error, setError] = useState('');
  const setCol = (i, v) => setB({ ...b, columns: b.columns.map((c, j) => (j === i ? { ...c, ...v } : c)) });
  const setType = (i, v) => setB({ ...b, types: b.types.map((t, j) => (j === i ? { ...t, ...v } : t)) });
  const swap = (i, d) => { const c = [...b.columns]; [c[i], c[i + d]] = [c[i + d], c[i]]; setB({ ...b, columns: c }); };
  const save = async () => {
    try { onSaved(await agentApi('tasks/board', { board: { ...b, points: points.split(/[\s,]+/).filter(Boolean).map(Number) } })); setError(''); } catch (e) { setError(e.message); }
  };
  return <div className="flex flex-col gap-4">
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold">Columns</h3>
      <p className="text-xs text-muted-foreground">Cards move left to right. Dropping a card in a working column starts its workflow; each workflow step says which column its card sits in. A limit caps how many steps work in a column at once; the rest wait.</p>
      {b.columns.map((c, i) => <div key={c.id} className="grid grid-cols-[1fr_auto] gap-2 rounded border p-2 sm:grid-cols-[1.2fr_1.6fr_5rem_auto_auto]">
        <Input aria-label="Column name" value={c.name} maxLength={30} onChange={(e) => setCol(i, { name: e.target.value })}/>
        <div className="flex gap-1 sm:order-last">
          <Button size="icon-sm" variant="ghost" aria-label="Move earlier" disabled={!i} onClick={() => swap(i, -1)}><ArrowUp/></Button>
          <Button size="icon-sm" variant="ghost" aria-label="Move later" disabled={i === b.columns.length - 1} onClick={() => swap(i, 1)}><ArrowDown/></Button>
          <Button size="icon-sm" variant="ghost" aria-label="Remove column" onClick={() => setB({ ...b, columns: b.columns.filter((_, j) => j !== i) })}><Trash2/></Button>
        </div>
        <Pick label="Kind of column" value={c.role} onChange={(role) => setCol(i, { role })} items={ROLES}/>
        <Input aria-label="Limit (0 for none)" type="number" min={0} max={50} value={c.wip} onChange={(e) => setCol(i, { wip: Number(e.target.value) || 0 })} title="Limit (0 for none)"/>
        {c.role === 'todo' || c.role === 'backlog' ? <Toggle id={`col-start-${c.id}`} label="AI picks up what lands here" checked={c.start} onChange={(start) => setCol(i, { start })}/> : <span/>}
      </div>)}
      <div><Button size="sm" variant="outline" onClick={() => setB({ ...b, columns: [...b.columns, { id: slug('column', b.columns.map((c) => c.id)), name: 'New column', role: 'work', wip: 0, start: false }] })}><Plus/>Add column</Button></div>
    </section>
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold">Ticket types</h3>
      <p className="text-xs text-muted-foreground">A type with a workflow runs it (one worktree and one pull request per ticket). A type without one is worked inside its parent’s run, and shows inside its parent’s card.</p>
      {b.types.map((t, i) => <div key={t.id} className="flex flex-col gap-2 rounded border p-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_8rem_1fr_auto]">
          <Input aria-label="Type name" value={t.name} maxLength={30} onChange={(e) => setType(i, { name: e.target.value })}/>
          <Pick label="Colour" value={t.color} onChange={(color) => setType(i, { color })} items={COLORS.map((c) => [c, c])}/>
          <Pick label="Workflow" value={t.workflow || NONE} onChange={(w) => setType(i, { workflow: w === NONE ? '' : w })} items={[[NONE, 'Inside its parent'], ...workflows.map((w) => [w.id, w.name])]}/>
          <Button size="icon-sm" variant="ghost" aria-label="Remove type" onClick={() => setB({ ...b, types: b.types.filter((_, j) => j !== i).map((x) => ({ ...x, parents: x.parents.filter((p) => p !== t.id) })) })}><Trash2/></Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="text-muted-foreground">Goes inside:</span>
          {b.types.filter((p) => p.id !== t.id).map((p) => <label key={p.id} className="flex items-center gap-1"><input type="checkbox" checked={t.parents.includes(p.id)} onChange={(e) => setType(i, { parents: e.target.checked ? [...t.parents, p.id] : t.parents.filter((x) => x !== p.id) })}/>{p.name}</label>)}
          <Toggle id={`type-points-${t.id}`} label="Has story points" checked={t.points} onChange={(v) => setType(i, { points: v })}/>
        </div>
      </div>)}
      <div><Button size="sm" variant="outline" onClick={() => setB({ ...b, types: [...b.types, { id: slug('type', b.types.map((t) => t.id)), name: 'New type', color: 'blue', parents: [], workflow: '', points: false }] })}><Plus/>Add type</Button></div>
    </section>
    <Field id="board-points" label="Story point scale"><Input id="board-points" value={points} onChange={(e) => setPoints(e.target.value)} placeholder="1, 2, 3, 5, 8, 13"/></Field>
    <Problem>{error}</Problem>
    <div><Button onClick={save}>Save board</Button></div>
  </div>;
}

// ---------- tickets ----------

const typeOf = (board, t) => board.types.find((x) => x.id === t.type) || { name: t.type, color: 'gray', parents: [], workflow: '', points: false };
const nested = (board, t) => !!t.parent && !typeOf(board, t).workflow && !t.chosen; // worked inside its parent: shown in the parent's card

function TypeTag({ board, t }) {
  const ty = typeOf(board, t);
  return <span className={`text-[11px] font-semibold ${TINT[ty.color] || ''}`}>{ty.name} #{t.n}</span>;
}

function Card({ board, t, all, onOpen, onDrag }) {
  const parent = t.parent && all.find((x) => x.id === t.parent);
  const gated = t.steps && Object.values(t.steps).some((s) => s.state === 'gated');
  const live = t.steps && Object.values(t.steps).find((s) => s.state === 'running');
  return <button type="button" draggable={t.state !== 'running'} onDragStart={(e) => { e.dataTransfer.setData('text/plain', t.id); onDrag?.(t.id); }} onClick={() => onOpen(t.id)}
    className={`ticket-card flex w-full flex-col gap-1 rounded border border-l-2 bg-card px-2 py-1.5 text-left hover:bg-accent ${EDGE[typeOf(board, t).color] || ''}`}>
    <div className="flex items-center gap-1.5">
      <TypeTag board={board} t={t}/>
      {t.points != null && <span className="rounded bg-muted px-1 text-[11px] tabular-nums" title="Story points">{t.points}</span>}
      {t.priority === 'urgent' || t.priority === 'high' ? <span className="text-[11px] text-destructive" title={`${t.priority} priority`}>{t.priority === 'urgent' ? '!!' : '!'}</span> : null}
      <span className="flex-1"/>
      {t.author === 'ai' && <Bot className="size-3.5 text-muted-foreground" aria-label="Added by the AI"/>}
      {t.state !== 'idle' && <StatusDot state={DOT[t.needs ? 'needs' : t.state]}/>}
    </div>
    <span className="line-clamp-2 text-[13px]">{t.title}</span>
    {(parent || t.children > 0) && <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
      {parent && <span className="min-w-0 truncate">in {typeOf(board, parent).name} #{parent.n}</span>}
      <span className="flex-1"/>
      {t.children > 0 && <span className="tabular-nums" title="Done inside / inside">{t.closed}/{t.children}{t.childPoints ? ` · ${t.childPoints} pts` : ''}</span>}
    </div>}
    {(gated || live?.live?.line || t.state === 'failed') && <span className={`truncate text-[11px] ${t.needs || t.state === 'failed' ? 'text-warning' : 'text-muted-foreground'}`}>
      {gated ? 'Waiting for your OK' : t.state === 'failed' ? 'A step failed' : live.live.line}</span>}
  </button>;
}

function TicketForm({ board, workflows, projects, tickets, initial, onDone, onCancel }) {
  const usable = projects.filter((p) => p.cwd);
  const [f, setF] = useState({ project: usable[0]?.id || '', type: 'story', parent: '', title: '', text: '', points: '', priority: 'medium', labels: '', column: board.columns.find((c) => c.role === 'backlog' || c.role === 'todo')?.id, ...initial });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ty = typeOf(board, f);
  const parents = tickets.filter((t) => t.project === f.project && ty.parents.includes(t.type));
  const submit = async (e) => {
    e.preventDefault(); setBusy(true);
    try { onDone((await agentApi('tasks', { ...f, points: ty.points ? f.points : '', labels: f.labels.split(',').map((l) => l.trim()).filter(Boolean) })).task); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
    <Field id="tk-project" label="Project"><Pick id="tk-project" value={f.project} onChange={(project) => setF({ ...f, project, parent: '' })} items={usable.map((p) => [p.id, p.label])}/></Field>
    <Field id="tk-type" label="Type"><Pick id="tk-type" value={f.type} onChange={(type) => setF({ ...f, type, parent: '' })} items={board.types.map((t) => [t.id, t.name])}/></Field>
    <Field id="tk-title" label="Title" className="sm:col-span-2"><Input id="tk-title" value={f.title} maxLength={100} required onChange={(e) => setF({ ...f, title: e.target.value })}/></Field>
    <Field id="tk-text" label="What it is and what done looks like (Markdown)" className="sm:col-span-2"><Textarea id="tk-text" rows={6} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })}/></Field>
    {ty.parents.length > 0 && <Field id="tk-parent" label="Inside"><Pick id="tk-parent" value={f.parent || NONE} onChange={(p) => setF({ ...f, parent: p === NONE ? '' : p })} items={[[NONE, 'Nothing'], ...parents.map((t) => [t.id, `${typeOf(board, t).name} #${t.n} ${t.title}`])]}/></Field>}
    {ty.points && <Field id="tk-points" label="Story points"><Pick id="tk-points" value={String(f.points || NONE)} onChange={(p) => setF({ ...f, points: p === NONE ? '' : p })} items={[[NONE, 'Not sized'], ...board.points.map((p) => [String(p), String(p)])]}/></Field>}
    <Field id="tk-priority" label="Priority"><Pick id="tk-priority" value={f.priority} onChange={(priority) => setF({ ...f, priority })} items={PRIORITIES}/></Field>
    <Field id="tk-labels" label="Labels, separated by commas"><Input id="tk-labels" value={f.labels} onChange={(e) => setF({ ...f, labels: e.target.value })}/></Field>
    <Field id="tk-column" label="Put it in"><Pick id="tk-column" value={f.column} onChange={(column) => setF({ ...f, column })} items={board.columns.filter((c) => c.role !== 'done' && c.role !== 'needs').map((c) => [c.id, c.role === 'work' ? `${c.name} (starts now)` : c.name])}/></Field>
    <p className="text-xs text-muted-foreground sm:col-span-2">{ty.workflow ? `Runs “${workflows.find((w) => w.id === ty.workflow)?.name}” when it moves into a working column: its own worktree, branch and pull request.` : 'Worked inside its parent’s run.'}</p>
    <Problem>{error}</Problem>
    <div className="flex gap-2 sm:col-span-2"><Button type="submit" disabled={busy || !f.project || !f.title.trim()}>Add ticket</Button>{onCancel && <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>}</div>
  </form>;
}

function TicketDetail({ id, board, workflows, projects, tickets, onOpen, onSession, onChanged }) {
  const [t, setT] = useState(null);
  const [edit, setEdit] = useState(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => agentApi(`tasks/${id}`).then(setT, (e) => setError(e.message)), [id]);
  useEffect(() => { setT(null); setEdit(null); load(); const i = setInterval(load, 5000); return () => clearInterval(i); }, [load]);
  if (!t) return error ? <Problem>{error}</Problem> : <Skeleton className="h-40"/>;
  const ty = typeOf(board, t);
  const act = (what, body = {}) => agentApi(`tasks/${t.id}/${what}`, body).then(() => { setError(''); onChanged(what); load(); }, (e) => setError(e.message));
  const saveEdit = () => act('edit', { fields: { ...edit, ...('labels' in edit ? { labels: edit.labels.split(',').map((l) => l.trim()).filter(Boolean) } : {}) } }).then(() => setEdit(null));
  const firstWork = board.columns.find((c) => c.role === 'work');
  const runnable = !!(t.steps || t.workflowId);
  const pr = t.steps && Object.values(t.steps).map((s) => prLink(s.notes)).find(Boolean);
  const parent = t.parent && tickets.find((x) => x.id === t.parent);
  const childTypes = board.types.filter((x) => x.parents.includes(t.type));
  const set = (k) => (v) => setEdit({ ...edit, [k]: v });
  return <div className="flex flex-col gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <TypeTag board={board} t={t}/>
      {t.author === 'ai' && <Badge variant="outline"><Bot/>Added by the AI</Badge>}
      <Badge variant={t.state === 'failed' ? 'destructive' : 'secondary'}>{board.columns.find((c) => c.id === t.column)?.name}{t.state !== 'idle' ? ` · ${t.state}` : ''}</Badge>
      <span className="flex-1"/>
      {pr && <a className="text-xs text-primary underline" href={pr} target="_blank" rel="noreferrer noopener">Pull request</a>}
      {t.state === 'idle' && runnable && firstWork && <Button size="sm" onClick={() => act('move', { column: firstWork.id })}>Start</Button>}
      {t.state === 'running' ? <Button size="sm" variant="outline" onClick={() => act('stop')}>Stop</Button>
        : <Pick label="Move to" value={t.column} onChange={(column) => act('move', { column })} items={board.columns.map((c) => [c.id, `Move to ${c.name}`])}/>}
      {t.state !== 'running' && <Button size="sm" variant="ghost" onClick={() => act('remove').then(() => onOpen(''))}><Trash2/>Forget</Button>}
    </div>
    {edit ? <div className="grid gap-3 rounded border p-3 sm:grid-cols-2">
      <Field id="ed-title" label="Title" className="sm:col-span-2"><Input id="ed-title" value={edit.title} maxLength={100} onChange={(e) => set('title')(e.target.value)}/></Field>
      <Field id="ed-text" label="Description (Markdown)" className="sm:col-span-2"><Textarea id="ed-text" rows={8} value={edit.text} onChange={(e) => set('text')(e.target.value)}/></Field>
      <Field id="ed-type" label="Type"><Pick id="ed-type" value={edit.type} onChange={set('type')} items={board.types.map((x) => [x.id, x.name])}/></Field>
      <Field id="ed-parent" label="Inside"><Pick id="ed-parent" value={edit.parent || NONE} onChange={(p) => set('parent')(p === NONE ? '' : p)} items={[[NONE, 'Nothing'], ...tickets.filter((x) => x.project === t.project && x.id !== t.id && typeOf(board, edit).parents.includes(x.type)).map((x) => [x.id, `${typeOf(board, x).name} #${x.n} ${x.title}`])]}/></Field>
      {typeOf(board, edit).points && <Field id="ed-points" label="Story points"><Pick id="ed-points" value={edit.points == null || edit.points === '' ? NONE : String(edit.points)} onChange={(p) => set('points')(p === NONE ? '' : p)} items={[[NONE, 'Not sized'], ...board.points.map((p) => [String(p), String(p)])]}/></Field>}
      <Field id="ed-priority" label="Priority"><Pick id="ed-priority" value={edit.priority} onChange={set('priority')} items={PRIORITIES}/></Field>
      <Field id="ed-labels" label="Labels, separated by commas"><Input id="ed-labels" value={edit.labels} onChange={(e) => set('labels')(e.target.value)}/></Field>
      {!t.steps && <Field id="ed-workflow" label="Workflow"><Pick id="ed-workflow" value={edit.workflow || NONE} onChange={(w) => set('workflow')(w === NONE ? '' : w)} items={[[NONE, ty.workflow ? `The type’s (${workflows.find((w) => w.id === ty.workflow)?.name})` : 'None: worked inside its parent'], ...workflows.map((w) => [w.id, w.name])]}/></Field>}
      <div className="flex gap-2 sm:col-span-2"><Button size="sm" onClick={saveEdit}>Save</Button><Button size="sm" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button></div>
    </div> : <div className="flex flex-col gap-1">
      <div className="flex items-start gap-2"><h3 className="min-w-0 flex-1 text-base font-semibold">{t.title}</h3>
        <Button size="sm" variant="ghost" onClick={() => setEdit({ title: t.title, text: t.text, type: t.type, parent: t.parent, points: t.points, priority: t.priority, labels: (t.labels || []).join(', '), ...(!t.steps ? { workflow: t.chosen || '' } : {}) })}>Edit</Button></div>
      <p className="text-xs text-muted-foreground">
        {projects.find((p) => p.id === t.project)?.label || t.project}{parent && <> · in <button type="button" className="underline" onClick={() => onOpen(parent.id)}>{typeOf(board, parent).name} #{parent.n}</button></>}
        {t.points != null && ` · ${t.points} points`} · {t.priority} priority{t.labels?.length ? ` · ${t.labels.join(', ')}` : ''} · added {when(t.created)}
        {t.branch && <> · branch <code>{t.branch}</code></>}
      </p>
      {t.text ? <Markdown text={t.text}/> : <p className="text-sm text-muted-foreground">No description.</p>}
    </div>}
    <Problem>{error || t.error}</Problem>

    {(t.inside.length > 0 || childTypes.length > 0) && <section className="flex flex-col gap-1">
      <div className="flex items-center gap-2"><h4 className="flex-1 text-xs font-semibold text-muted-foreground">Inside ({t.closed}/{t.children} done{t.childPoints ? ` · ${t.childPoints} points` : ''})</h4>
        {childTypes.length > 0 && <Button size="sm" variant="ghost" onClick={() => setAdding(!adding)}><Plus/>Add inside</Button>}</div>
      {adding && <div className="rounded border p-3"><TicketForm board={board} workflows={workflows} projects={projects} tickets={tickets} initial={{ project: t.project, type: childTypes[0].id, parent: t.id }}
        onDone={() => { setAdding(false); load(); onChanged('add'); }} onCancel={() => setAdding(false)}/></div>}
      <ul className="flex flex-col divide-y rounded border">{t.inside.map((k) => <li key={k.id}><button type="button" className="flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-accent" onClick={() => onOpen(k.id)}>
        <StatusDot state={k.column === board.columns.find((c) => c.role === 'done')?.id ? 'finished' : DOT[k.state]}/><TypeTag board={board} t={k}/><span className="min-w-0 flex-1 truncate text-[13px]">{k.title}</span>
        <span className="text-[11px] text-muted-foreground">{board.columns.find((c) => c.id === k.column)?.name}</span></button></li>)}</ul>
    </section>}

    {t.steps && <section className="flex flex-col gap-2">
      <h4 className="text-xs font-semibold text-muted-foreground">Workflow · {t.workflow.name}</h4>
      <ReactFlowProvider><Graph wf={t.workflow} board={board} states={t.steps} onSelect={(sid) => t.steps[sid]?.session && onSession(t.steps[sid].session)}/></ReactFlowProvider>
      <ol className="flex flex-col divide-y rounded border">{t.workflow.nodes.map((n) => { const s = t.steps[n.id] || {}; return <li key={n.id} className="flex flex-col gap-1 px-3 py-2">
        <div className="flex items-center gap-2">
          <StatusDot state={DOT[s.live?.state === 'needs' ? 'needs' : s.state] || ''}/>
          <div className="min-w-0 flex-1"><div className="text-sm font-medium">{n.name}</div>
            <div className="truncate text-xs text-muted-foreground">{s.state === 'gated' ? 'Waiting for your OK to start' : s.live?.state === 'needs' ? `Needs you: ${s.live.line}` : s.live?.line || s.line || s.state}</div></div>
          {s.state === 'gated' && <Button size="sm" onClick={() => act('approve', { step: n.id })}>Approve</Button>}
          {s.session && <Button size="sm" variant="ghost" onClick={() => onSession(s.session)}>Open chat</Button>}
        </div>
        {s.notes && <details open={n.id === t.workflow.nodes[0].id} className="rounded bg-muted/40 px-2 py-1"><summary className="cursor-pointer text-xs">Report</summary><Markdown text={s.notes}/></details>}
      </li>; })}</ol>
    </section>}
    {!t.steps && runnable && <p className="text-xs text-muted-foreground">Not started. Move it into a working column, or press Start: it gets its own worktree and runs “{workflows.find((w) => w.id === t.workflowId)?.name}”.</p>}
  </div>;
}

// ---------- the board ----------

function Columns({ board, tickets, narrow, onOpen, onMove }) {
  const visible = tickets.filter((t) => !nested(board, t));
  const [col, setCol] = useState(board.columns[0]?.id);
  const [over, setOver] = useState('');
  const busy = (c) => tickets.filter((t) => t.steps && Object.entries(t.steps).some(([id, s]) => s.state === 'running' && t.workflow.nodes.find((n) => n.id === id)?.column === c.id)).length;
  const sort = (list) => [...list].sort((a, b) => ['urgent', 'high', 'medium', 'low'].indexOf(a.priority) - ['urgent', 'high', 'medium', 'low'].indexOf(b.priority) || b.updated - a.updated);
  const column = (c) => { const list = sort(visible.filter((t) => t.column === c.id)); return <section key={c.id} aria-label={c.name}
    className={`board-column flex min-h-0 flex-col gap-1.5 rounded bg-muted/40 p-1.5 ${narrow ? '' : 'w-64 shrink-0'} ${over === c.id ? 'ring-2 ring-ring' : ''}`}
    onDragOver={(e) => { e.preventDefault(); setOver(c.id); }} onDragLeave={() => setOver('')} onDrop={(e) => { e.preventDefault(); setOver(''); onMove(e.dataTransfer.getData('text/plain'), c.id); }}>
    {!narrow && <h3 className="flex items-center gap-1 px-1 text-[11px] font-semibold text-muted-foreground"><span className="flex-1">{c.name}</span>
      <span className="tabular-nums" title={c.wip ? 'Working here / limit' : 'Cards'}>{c.wip ? `${busy(c)}/${c.wip}` : list.length}</span></h3>}
    <div className="flex min-h-12 flex-col gap-1.5 overflow-y-auto">{list.map((t) => <Card key={t.id} board={board} t={t} all={tickets} onOpen={onOpen}/>)}</div>
  </section>; };
  if (narrow) {
    const c = board.columns.find((x) => x.id === col) || board.columns[0];
    return <div className="flex min-h-0 flex-col gap-2">
      <Pick label="Column" value={c.id} onChange={setCol} items={board.columns.map((x) => [x.id, `${x.name} (${visible.filter((t) => t.column === x.id).length})`])}/>
      {column(c)}
    </div>;
  }
  return <div className="flex h-full min-h-0 gap-2 overflow-x-auto pb-1">{board.columns.map(column)}</div>;
}

export function TasksPane({ nav, projects = [], onSession }) {
  const { data, error, load, setData } = useBoard();
  const narrow = useNarrow();
  const [view, setView] = useState('board'); // board | new | workflows | settings | a ticket id
  const [project, setProject] = useState('');
  const [query, setQuery] = useState('');
  const [problem, setProblem] = useState('');
  const tickets = useMemo(() => (data?.tasks || []).filter((t) => (!project || t.project === project) && (!query || `#${t.n} ${t.title} ${(t.labels || []).join(' ')}`.toLowerCase().includes(query.toLowerCase()))), [data, project, query]);
  const move = (id, column) => id && agentApi(`tasks/${id}/move`, { column }).then(() => { setProblem(''); load(); }, (e) => setProblem(e.message));
  const ticket = view.startsWith('t_');
  return <section className="tasks-pane flex h-full min-h-0 flex-col" aria-label="Board">
    <header className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
      {nav}
      {view !== 'board' ? <Button size="sm" variant="ghost" onClick={() => setView('board')} aria-label="Back to the board"><ChevronLeft/>Board</Button> : <><SquareKanban className="size-4 text-muted-foreground"/><h2 className="font-semibold">Board</h2></>}
      <span className="flex-1"/>
      {view === 'board' && <>
        <div className="w-40"><Pick label="Project" value={project || NONE} onChange={(p) => setProject(p === NONE ? '' : p)} items={[[NONE, 'All projects'], ...projects.filter((p) => p.cwd).map((p) => [p.id, p.label])]}/></div>
        <Input aria-label="Filter tickets" className="h-8 w-36" placeholder="Filter" value={query} onChange={(e) => setQuery(e.target.value)}/>
      </>}
      <Button size="sm" variant={view === 'workflows' ? 'secondary' : 'ghost'} onClick={() => setView(view === 'workflows' ? 'board' : 'workflows')}><Workflow/>Workflows</Button>
      <Button size="sm" variant={view === 'settings' ? 'secondary' : 'ghost'} onClick={() => setView(view === 'settings' ? 'board' : 'settings')} aria-label="Board settings"><Settings2/></Button>
      <Button size="sm" onClick={() => setView('new')}><Plus/>New ticket</Button>
    </header>
    <div className={`min-h-0 flex-1 p-3 ${view === 'board' && !narrow ? 'overflow-hidden' : 'overflow-auto'}`}>
      <Problem>{error || problem}</Problem>
      {data && !data.ready && <Problem>Workflows run on Prefect, which reaches Homebot through the ask endpoint. Set ASK_BIND and ASK_KEY for the agent service (see the guide). You can still plan on the board.</Problem>}
      {!data && !error && <Skeleton className="h-40"/>}
      {data && view === 'board' && (data.tasks.length ? <Columns board={data.board} tickets={tickets} narrow={narrow} onOpen={setView} onMove={move}/>
        : <p className="text-sm text-muted-foreground">No tickets yet. Plan the work with <b>New ticket</b>: epics for big goals, features and stories inside them, sized with story points. Move a ticket into a working column and the AI picks it up; its card moves along as the workflow runs, and the ticket keeps the plan and every step’s report. Agents can add tickets too: they land in the Backlog.</p>)}
      {data && view === 'new' && <TicketForm board={data.board} workflows={data.workflows} projects={projects} tickets={data.tasks} initial={project ? { project } : {}} onDone={(t) => { load(); setView(t.id); }} onCancel={() => setView('board')}/>}
      {data && view === 'workflows' && <ReactFlowProvider><Editor workflows={data.workflows} board={data.board} onSaved={(d) => setData(d)}/></ReactFlowProvider>}
      {data && view === 'settings' && <Settings board={data.board} workflows={data.workflows} onSaved={(d) => { setData(d); setView('board'); }}/>}
      {data && ticket && <TicketDetail key={view} id={view} board={data.board} workflows={data.workflows} projects={projects} tickets={data.tasks} onOpen={(id) => setView(id || 'board')} onSession={onSession} onChanged={() => load()}/>}
    </div>
  </section>;
}
