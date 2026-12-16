'use client';

// Tasks: work on a project that goes through a workflow of agent steps (plan, implement, review, publish...).
// The workflow is a graph you can edit; a running task shows the same graph with each step's state.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Background, Controls, Handle, Position, ReactFlow, ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ListChecks, Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Problem, ProjectSelect } from './forms';
import StatusDot from './status-dot';
import { when } from './apps';
import { agentApi, modesFor } from '../../lib/chat';

const DOT = { needs: 'asking', running: 'running', done: 'finished', failed: 'failed', stopped: 'failed', waiting: '' };
const BADGE = { running: 'secondary', done: 'outline', failed: 'destructive', stopped: 'outline' };
const AGENTS = [['claude', 'Claude'], ['codex', 'Codex']];

function useTasks() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => agentApi('tasks').then((d) => { setData(d); setError(''); }, (e) => setError(e.message)), []);
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);
  return { data, error, load, setData };
}

function Pick({ id, value, onChange, items }) {
  return <Select value={value} onValueChange={onChange} items={items.map(([v, l]) => ({ value: v, label: l }))}>
    <SelectTrigger id={id} className="w-full"><SelectValue/></SelectTrigger>
    <SelectContent><SelectGroup>{items.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}
const Field = ({ id, label, children }) => <div className="flex flex-col gap-1.5"><Label htmlFor={id}>{label}</Label>{children}</div>;

// one step on the canvas: its name, its agent and setting, and (in a task) where it stands
function StepNode({ data }) {
  const { node, state, selected } = data;
  return <div className={`w-48 rounded-lg border bg-card px-3 py-2 text-card-foreground shadow-sm ${selected ? 'ring-2 ring-ring' : ''}`}>
    <Handle type="target" position={Position.Left}/>
    <div className="flex items-center gap-2"><StatusDot state={DOT[state] || ''}/><span className="truncate text-sm font-medium">{node.name}</span></div>
    <div className="truncate text-xs text-muted-foreground">{node.provider}{node.model ? ` · ${node.model}` : ''} · {node.mode}{node.skills.length ? ` · ${node.skills.length} skill${node.skills.length > 1 ? 's' : ''}` : ''}</div>
    <Handle type="source" position={Position.Right}/>
  </div>;
}
const TYPES = { step: StepNode };

function Graph({ wf, states = null, selected = '', onSelect, onChange }) {
  const editable = !!onChange;
  const dark = document.documentElement.classList.contains('dark') ? 'dark' : 'light'; // the pane polls, so a theme switch shows within seconds
  const nodes = useMemo(() => wf.nodes.map((n) => ({ id: n.id, type: 'step', position: { x: n.x, y: n.y }, selected: n.id === selected, data: { node: n, state: states?.[n.id]?.live?.state === 'needs' ? 'needs' : states?.[n.id]?.state, selected: n.id === selected } })), [wf, states, selected]);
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
  return <div className="h-72 min-h-0 overflow-hidden rounded-lg border md:h-96">
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={TYPES} colorMode={dark} fitView proOptions={{ hideAttribution: true }}
      nodesDraggable={editable} nodesConnectable={editable} elementsSelectable deleteKeyCode={editable ? ['Backspace', 'Delete'] : null}
      onNodeClick={(_, n) => onSelect?.(n.id)} onPaneClick={() => onSelect?.('')}
      onNodesChange={editable ? onNodesChange : undefined} onEdgesChange={editable ? onEdgesChange : undefined}
      onConnect={editable ? ({ source, target }) => source !== target && !wf.edges.some((e) => e.from === source && e.to === target) && onChange({ ...wf, edges: [...wf.edges, { from: source, to: target }] }) : undefined}>
      <Background/><Controls showInteractive={false}/>
    </ReactFlow>
  </div>;
}

// a step's settings: who does it, how freely, with which skills, and what it is told
function StepForm({ node, onChange, onRemove }) {
  const set = (k) => (v) => onChange({ ...node, [k]: v, ...(k === 'provider' && v !== 'claude' && node.mode === 'auto' ? { mode: 'edits' } : {}) });
  return <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
    <Field id="step-name" label="Step name"><Input id="step-name" value={node.name} maxLength={40} onChange={(e) => set('name')(e.target.value)}/></Field>
    <Field id="step-agent" label="Agent"><Pick id="step-agent" value={node.provider} onChange={set('provider')} items={AGENTS}/></Field>
    <Field id="step-mode" label="Permissions"><Pick id="step-mode" value={node.mode} onChange={set('mode')} items={modesFor(node.provider)}/></Field>
    <Field id="step-model" label="Model (blank for the default)"><Input id="step-model" value={node.model} placeholder="e.g. opus" onChange={(e) => set('model')(e.target.value.trim())}/></Field>
    <Field id="step-skills" label="Skills, separated by spaces"><Input id="step-skills" value={node.skills.join(' ')} placeholder="e.g. superpowers:writing-plans" onChange={(e) => set('skills')(e.target.value.split(/\s+/).filter(Boolean))}/></Field>
    <Field id="step-effort" label="Effort (blank for the default)"><Input id="step-effort" value={node.effort} placeholder="e.g. high" onChange={(e) => set('effort')(e.target.value.trim().toLowerCase())}/></Field>
    <div className="sm:col-span-2"><Field id="step-prompt" label="What this step does"><Textarea id="step-prompt" value={node.prompt} rows={4} onChange={(e) => set('prompt')(e.target.value)}/></Field></div>
    <div className="sm:col-span-2"><Button variant="outline" size="sm" onClick={onRemove}><Trash2/>Remove step</Button></div>
  </div>;
}

function Editor({ workflows, onSaved }) {
  const [wf, setWf] = useState(workflows[0]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const node = wf.nodes.find((n) => n.id === selected);
  const save = async () => {
    setSaving(true);
    try { onSaved(await agentApi('tasks/workflows', { workflow: wf })); setError(''); } catch (e) { setError(e.message); } finally { setSaving(false); }
  };
  const add = () => {
    let i = wf.nodes.length + 1; while (wf.nodes.some((n) => n.id === `step-${i}`)) i++;
    const last = wf.nodes.at(-1);
    const n = { id: `step-${i}`, name: `Step ${i}`, provider: 'claude', model: '', effort: '', mode: 'edits', skills: [], prompt: '', x: (last?.x ?? -260) + 260, y: last?.y ?? 0 };
    setWf({ ...wf, nodes: [...wf.nodes, n], edges: last ? [...wf.edges, { from: last.id, to: n.id }] : wf.edges });
    setSelected(n.id);
  };
  const copy = () => { let i = 2; while (workflows.some((w) => w.id === `${wf.id.slice(0, 26)}-${i}`)) i++; setWf({ ...structuredClone(wf), id: `${wf.id.slice(0, 26)}-${i}`, name: `${wf.name} (copy)`.slice(0, 60) }); };
  return <div className="flex flex-col gap-3">
    <div className="flex flex-wrap items-end gap-2">
      <div className="min-w-40 flex-1"><Field id="wf-pick" label="Workflow"><Pick id="wf-pick" value={workflows.some((w) => w.id === wf.id) ? wf.id : ''} onChange={(id) => { setWf(workflows.find((w) => w.id === id)); setSelected(''); }} items={workflows.map((w) => [w.id, w.name])}/></Field></div>
      <div className="min-w-40 flex-1"><Field id="wf-name" label="Name"><Input id="wf-name" value={wf.name} maxLength={60} onChange={(e) => setWf({ ...wf, name: e.target.value })}/></Field></div>
      <Button variant="outline" onClick={copy}>Save as new…</Button>
    </div>
    <Graph wf={wf} selected={selected} onSelect={setSelected} onChange={setWf}/>
    <p className="text-xs text-muted-foreground">Drag from a step’s right edge to another step to make it wait for the first. Select a link or step and press Delete to remove it. Steps with nothing between them run at the same time.</p>
    {node && <StepForm key={node.id} node={node} onChange={(n) => setWf({ ...wf, nodes: wf.nodes.map((x) => (x.id === n.id ? n : x)) })}
      onRemove={() => { setWf({ ...wf, nodes: wf.nodes.filter((x) => x.id !== node.id), edges: wf.edges.filter((e) => e.from !== node.id && e.to !== node.id) }); setSelected(''); }}/>}
    <Problem>{error}</Problem>
    <div className="flex gap-2"><Button variant="outline" onClick={add}><Plus/>Add step</Button><Button onClick={save} disabled={saving}>Save workflow</Button></div>
  </div>;
}

function NewTask({ projects, workflows, onStarted }) {
  const usable = projects.filter((p) => p.cwd);
  const [f, setF] = useState({ project: usable[0]?.id || '', workflow: workflows[0]?.id || '', title: '', text: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const start = async (e) => {
    e.preventDefault(); setBusy(true);
    try { onStarted((await agentApi('tasks', f)).task); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return <form className="flex flex-col gap-3" onSubmit={start}>
    <Field id="task-project" label="Project"><ProjectSelect id="task-project" value={f.project} onChange={(project) => setF({ ...f, project })} projects={usable}/></Field>
    <Field id="task-wf" label="Workflow"><Pick id="task-wf" value={f.workflow} onChange={(workflow) => setF({ ...f, workflow })} items={workflows.map((w) => [w.id, w.name])}/></Field>
    <Field id="task-title" label="Title"><Input id="task-title" value={f.title} maxLength={100} required onChange={(e) => setF({ ...f, title: e.target.value })}/></Field>
    <Field id="task-text" label="What should be done"><Textarea id="task-text" rows={6} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })}/></Field>
    <p className="text-xs text-muted-foreground">The task gets its own branch and worktree of the project. Every step works there, one chat per step.</p>
    <Problem>{error}</Problem>
    <div><Button type="submit" disabled={busy || !f.project || !f.title.trim()}>Start task</Button></div>
  </form>;
}

function TaskDetail({ task, project, onSession, onChanged }) {
  const [error, setError] = useState('');
  const act = (what) => agentApi(`tasks/${task.id}/${what}`, {}).then(() => onChanged(what), (e) => setError(e.message));
  const steps = task.workflow.nodes;
  return <div className="flex flex-col gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="min-w-0 flex-1 truncate font-semibold">{task.title}</h3>
      <Badge variant={BADGE[task.state]}>{task.state}</Badge>
      {task.state === 'running' ? <Button size="sm" variant="outline" onClick={() => act('stop')}>Stop</Button> : <Button size="sm" variant="outline" onClick={() => act('remove')}>Forget</Button>}
    </div>
    <p className="text-xs text-muted-foreground">{project?.label || task.project} · branch <code>{task.branch}</code> · {task.cwd}</p>
    {task.text && <p className="text-sm whitespace-pre-wrap">{task.text}</p>}
    <Problem>{error || task.error}</Problem>
    <ReactFlowProvider><Graph wf={task.workflow} states={task.steps} onSelect={(id) => task.steps[id]?.session && onSession(task.steps[id].session)}/></ReactFlowProvider>
    <ul className="flex flex-col divide-y rounded-lg border">{steps.map((n) => { const s = task.steps[n.id] || {}; return <li key={n.id} className="flex items-center gap-2 px-3 py-2">
      <StatusDot state={DOT[s.live?.state === 'needs' ? 'needs' : s.state] || ''}/>
      <div className="min-w-0 flex-1"><div className="text-sm font-medium">{n.name}</div><div className="truncate text-xs text-muted-foreground">{s.live?.state === 'needs' ? `Needs you: ${s.live.line}` : s.live?.line || s.line || s.state}</div></div>
      {s.session && <Button size="sm" variant="ghost" onClick={() => onSession(s.session)}>Open chat</Button>}
    </li>; })}</ul>
  </div>;
}

export function TasksPane({ nav, projects = [], onSession }) {
  const { data, error, load, setData } = useTasks();
  const [view, setView] = useState('list'); // list | new | edit | a task id
  const task = data?.tasks.find((t) => t.id === view);
  return <section className="tasks-pane flex h-full min-h-0 flex-col" aria-label="Tasks">
    <header className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2">
      {nav}<ListChecks className="size-4 text-muted-foreground"/>
      <h2 className="min-w-0 flex-1 font-semibold"><button type="button" onClick={() => setView('list')}>Tasks</button></h2>
      <Button size="sm" variant={view === 'edit' ? 'secondary' : 'ghost'} onClick={() => setView(view === 'edit' ? 'list' : 'edit')}>Workflows</Button>
      <Button size="sm" onClick={() => setView('new')}><Plus/>New task</Button>
    </header>
    <div className="min-h-0 flex-1 overflow-auto p-3.5">
      <Problem>{error}</Problem>
      {data && !data.ready && <Problem>Tasks run on Prefect, which reaches Homebot through the ask endpoint. Set ASK_BIND and ASK_KEY for the agent service (see the guide).</Problem>}
      {!data && !error && <Skeleton className="h-40"/>}
      {data && view === 'new' && <NewTask projects={projects} workflows={data.workflows} onStarted={(t) => { load(); setView(t.id); }}/>}
      {data && view === 'edit' && <ReactFlowProvider><Editor workflows={data.workflows} onSaved={(d) => setData(d)}/></ReactFlowProvider>}
      {task && <TaskDetail task={task} project={projects.find((p) => p.id === task.project)} onSession={onSession} onChanged={(what) => { if (what === 'remove') setView('list'); load(); }}/>}
      {data && view === 'list' && (data.tasks.length ? <ul className="flex flex-col divide-y rounded-lg border">{data.tasks.map((t) => <li key={t.id}>
        <button type="button" className="task-row flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted" onClick={() => setView(t.id)}>
          <StatusDot state={DOT[t.state]}/>
          <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{t.title}</div>
            <div className="truncate text-xs text-muted-foreground">{projects.find((p) => p.id === t.project)?.label || t.project} · {t.workflow.name} · {when(t.created)}</div></div>
          <span className="flex gap-1" aria-label="Steps">{t.workflow.nodes.map((n) => <StatusDot key={n.id} state={DOT[t.steps[n.id]?.state] || ''}/>)}</span>
        </button></li>)}</ul>
        : <p className="text-sm text-muted-foreground">No tasks yet. Start one with <b>New task</b>: pick a project, describe the work, and it goes through the workflow’s steps, each in its own chat.</p>)}
    </div>
  </section>;
}
