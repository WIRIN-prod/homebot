'use client';

// A workflow as a graph, and its editor: pick what each step runs on from what is really there, or say in the chat beside it what you want.
// The editor and the chat change the same draft, kept by the service (agents/workflow-drafts.js); only Save makes it count.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Background, Handle, MarkerType, Position, ReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Hand, MessageSquarePlus, Plus, Trash2, Undo2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Problem } from './forms';
import { BAR, FullView, graphClass, graphRules, GraphButtons, HeightHandle, useGraphHeight, usePan, usePhone, useStartView } from './graph';
import StatusDot from './status-dot';
import useAutoConfirm from './auto-confirm';
import { place } from '../../lib/live';
import { agentApi, modesFor, PROVIDERS, STEP_SETUP, switchSteps, hasOpencodeAuto } from '../../lib/chat';

export const DOT = { needs: 'asking', gated: 'asking', asking: 'asking', running: 'running', done: 'finished', failed: 'failed', stopped: '', waiting: '', idle: '' };
export const NONE = '-';
const themeNow = () => (document.documentElement.classList.contains('dark') ? 'dark' : 'light');
// for a graph: the class changes after the render that asked for it, so it is watched
const watchTheme = (changed) => { const o = new MutationObserver(changed); o.observe(document.documentElement, { attributeFilter: ['class'] }); return () => o.disconnect(); };
export const useTheme = () => useSyncExternalStore(watchTheme, themeNow, () => 'dark');

export function Pick({ id, value, onChange, items, label }) {
  // the menu reports its blank choice as null
  return <Select value={value} onValueChange={(v) => onChange(v ?? NONE)} items={items.map(([v, l]) => ({ value: v, label: l }))}>
    <SelectTrigger id={id} className="w-full" aria-label={label}><SelectValue/></SelectTrigger>
    <SelectContent><SelectGroup>{items.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}
export const Field = ({ id, label, children, className = '' }) => <div className={`flex min-w-0 flex-col gap-1 ${className}`}><Label htmlFor={id} className="text-xs text-muted-foreground">{label}</Label>{children}</div>;
export const Toggle = ({ id, label, checked, onChange }) => <label htmlFor={id} className="flex items-center gap-2 text-xs"><Switch id={id} size="sm" checked={checked} onCheckedChange={onChange}/>{label}</label>;

// ---------- the graph ----------

function StepNode({ data }) {
  const { node, state, selected, columnName, tall } = data;
  return <div className={`${tall ? 'w-40' : 'w-48'} rounded border bg-card px-3 py-2 text-card-foreground ${selected ? 'ring-2 ring-ring' : ''}`}>
    <Handle type="target" position={tall ? Position.Top : Position.Left}/>
    <div className="flex items-center gap-2"><StatusDot state={DOT[state] || ''} said/><span className="truncate text-sm font-medium">{node.name}</span>{node.gate && <Hand className="size-3 text-muted-foreground" aria-label="Waits for your OK"/>}</div>
    <div className="truncate text-xs text-muted-foreground">{node.model || PROVIDERS[node.provider]}{node.effort ? ` ${node.effort}` : ''} · {node.mode}{columnName ? ` · ${columnName}` : ''}</div>
    <Handle type="source" position={tall ? Position.Bottom : Position.Right}/>
    <Handle id="back" type="source" position={tall ? Position.Right : Position.Bottom} isConnectable={false} className="opacity-0"/>
    <Handle id="fix" type="target" position={tall ? Position.Right : Position.Bottom} isConnectable={false} className="opacity-0"/>
  </div>;
}
const TYPES = { step: StepNode };

// a phone has no room for the places you gave the steps: top to bottom, in the order they run, two beside each other at most
const TALL = { w: 160, h: 62, gap: 12, between: 36 };
function tallPlaces(wf) {
  const rows = place(wf.nodes.map((n) => n.id), wf.edges, 2), at = new Map(), most = Math.max(...rows.map((r) => r.ids.length));
  rows.forEach((r, i) => r.ids.forEach((id, j) => at.set(id, { x: (j + (most - r.ids.length) / 2) * (TALL.w + TALL.gap), y: i * (TALL.h + TALL.between) })));
  return { at, height: rows.length * (TALL.h + TALL.between) };
}
const TALL_FIT = { maxZoom: 1, padding: 0.04 };

const without = (wf, ids) => ({ ...wf, nodes: wf.nodes.filter((n) => !ids.includes(n.id)).map((n) => (ids.includes(n.back) ? { ...n, back: '' } : n)), edges: wf.edges.filter((e) => !ids.includes(e.from) && !ids.includes(e.to)) });

// states: a ticket's steps, to show where it is. full: it fills the full view; behind: the full view is open over it
export function Graph({ wf, board, states = null, selected = '', onSelect, onChange, full = false, behind = false, onFull }) {
  const theme = useTheme();
  const editable = !!onChange, phone = usePhone();
  const tall = useMemo(() => (phone ? tallPlaces(wf) : null), [phone, wf]);
  const [link, setLink] = useState(''); // the chosen link: React Flow keeps none itself for edges it is given
  const name = (c) => board?.columns.find((x) => x.id === c)?.name || '';
  const nodes = useMemo(() => wf.nodes.map((n) => {
    const s = states?.[n.id], fixes = wf.nodes.some((m) => m.back === n.id && states?.[m.id]?.fix && states[m.id].state === 'running');
    const state = fixes ? 'running' : (s?.open || [s]).some((r) => r?.live?.state === 'needs') ? 'needs' : s?.fix && s.state === 'running' ? 'waiting' : s?.state;
    return { id: n.id, type: 'step', position: tall?.at.get(n.id) || { x: n.x, y: n.y }, selected: n.id === selected, data: { tall: !!tall, node: n, columnName: name(n.column), state, selected: n.id === selected } };
  }), [wf, states, selected, board, tall]); // eslint-disable-line react-hooks/exhaustive-deps
  const edges = useMemo(() => [
    ...wf.edges.map((e) => ({ id: `${e.from}>${e.to}`, selected: link === `${e.from}>${e.to}`, source: e.from, target: e.to, animated: states?.[e.from]?.state === 'done' && states?.[e.to]?.state === 'running' && !states[e.to].fix })),
    ...wf.nodes.filter((n) => n.back && wf.nodes.some((m) => m.id === n.back)).map((n) => ({ id: `back:${n.id}`, source: n.id, sourceHandle: 'back', target: n.back, targetHandle: 'fix', type: 'smoothstep', label: 'sends back', deletable: false, selectable: false,
      animated: !!states?.[n.id]?.fix && states[n.id].state === 'running', style: { strokeDasharray: '5 4' }, markerEnd: { type: MarkerType.ArrowClosed } })),
  ], [wf, states, link]);
  const onNodesChange = (changes) => {
    let next = wf;
    for (const c of changes) if (c.type === 'position' && c.position) next = { ...next, nodes: next.nodes.map((n) => (n.id === c.id ? { ...n, x: c.position.x, y: c.position.y } : n)) };
    const gone = changes.filter((c) => c.type === 'remove').map((c) => c.id);
    if (gone.length) next = without(next, gone);
    if (next !== wf) onChange(next);
  };
  const onEdgesChange = (changes) => {
    for (const c of changes) if (c.type === 'select') { setLink((was) => (c.selected ? c.id : was === c.id ? '' : was)); if (c.selected) onSelect?.(''); } // one thing chosen at a time, so Delete takes only that
    const gone = new Set(changes.filter((c) => c.type === 'remove').map((c) => c.id));
    if (gone.size) onChange({ ...wf, edges: wf.edges.filter((e) => !gone.has(`${e.from}>${e.to}`)) });
  };
  const { flow, zoomed, onInit, onMove } = useStartView((f) => f.fitView(tall ? TALL_FIT : undefined));
  const pan = usePan(zoomed, full);
  const [own, setOwn] = useGraphHeight();
  const height = phone || full ? 0 : own;
  const box = <div className={`workflow-graph min-h-0 overflow-hidden rounded border ${full ? 'min-w-0 flex-1' : 'h-64 shrink-0 md:h-80'} ${graphClass(pan)}`} style={height ? { height } : tall && !full ? { height: tall.height + BAR } : undefined}
    onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('react-flow__node')) { e.preventDefault(); onSelect?.(e.target.dataset.id); } }}>
    <ReactFlow key={`${phone} ${wf.nodes.map((n) => n.id).join()}`} id={full ? 'workflow-full' : 'workflow'} nodes={nodes} edges={edges} nodeTypes={TYPES} colorMode={theme} fitView fitViewOptions={tall ? TALL_FIT : undefined} onInit={onInit} onMove={onMove} minZoom={0.2} proOptions={{ hideAttribution: true }}
      {...graphRules(pan)} nodesDraggable={editable && !tall} nodesConnectable={editable} elementsSelectable deleteKeyCode={editable && !behind ? ['Backspace', 'Delete'] : null}
      onNodeClick={(_, n) => onSelect?.(n.id)} onPaneClick={() => onSelect?.('')}
      onNodesChange={editable ? onNodesChange : undefined} onEdgesChange={editable ? onEdgesChange : undefined}
      onConnect={editable ? ({ source, target }) => source !== target && !wf.edges.some((e) => e.from === source && e.to === target) && onChange({ ...wf, edges: [...wf.edges, { from: source, to: target }] }) : undefined}>
      <Background/><GraphButtons onFit={() => flow.current.fitView(tall ? TALL_FIT : undefined)} onFull={onFull}/>
    </ReactFlow>
  </div>;
  if (full || phone) return box;
  return <div className="shrink-0">{box}<HeightHandle height={own || 320} onChange={setOwn}/></div>;
}

// ---------- a step's settings ----------

const GONE = 'not available now';
// the choices, plus the value it has when that is no longer one of them: it is shown as such, never dropped
const withOwn = (items, value, known) => (!value || items.some(([v]) => v === value) ? items : [...items, [value, known ? `${value} (${GONE})` : value]]);

// names picked from what Homebot offers (shown as chips); free: a name typed in the search may be added as it is
function Names({ id, what, values, offered, max, known = true, free = false, onChange }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const toggle = (s) => onChange(values.includes(s) ? values.filter((x) => x !== s) : [...values, s]);
  const typed = query.trim();
  return <div className="flex flex-wrap items-center gap-1">
    {values.map((s) => <span key={s} className="flex items-center gap-1 rounded border bg-muted/40 py-0.5 pr-0.5 pl-2 text-xs">{s}{known && !offered.some((x) => x.name === s) && <span className="text-muted-foreground">({GONE})</span>}
      <Button size="icon-xs" variant="ghost" aria-label={`Remove ${what} ${s}`} onClick={() => toggle(s)}><X/></Button></span>)}
    <Button id={id} size="sm" variant="outline" disabled={(!offered.length && !free) || values.length >= max} onClick={() => { setQuery(''); setOpen(true); }}><Plus/>Add {what}</Button>
    <CommandDialog open={open} onOpenChange={setOpen} title={`Add ${what}`} description={`Pick a ${what}`}>
      <Command><CommandInput placeholder={`Find a ${what}`} value={query} onValueChange={setQuery}/><CommandList><CommandEmpty>{free && typed ? <Button variant="ghost" size="sm" onClick={() => { toggle(typed); setOpen(false); }}>Add “{typed}”</Button> : `No such ${what}.`}</CommandEmpty>
        <CommandGroup>{offered.filter((s) => !values.includes(s.name)).map((s) => <CommandItem key={s.name} value={`${s.name} ${s.description || ''}`} onSelect={() => { toggle(s.name); setOpen(false); }}>
          <span className="flex min-w-0 flex-col"><span className="text-sm">{s.name}</span>{s.description && <span className="truncate text-xs text-muted-foreground">{s.description}</span>}</span></CommandItem>)}</CommandGroup>
      </CommandList></Command>
    </CommandDialog>
  </div>;
}

const Skills = ({ node, agent, onChange }) => <Names id="step-skills" what="skill" values={node.skills} offered={agent?.skills || []} max={10} known={!!agent && !agent.error} onChange={onChange}/>;

// the tools a list may name: the agent's own; where MCP servers can be picked, also every tool of each one configured here
const toolChoices = (options, provider) => [...(options?.agents.find((a) => a.provider === provider)?.tools || []).map((name) => ({ name })),
  ...(STEP_SETUP[provider].includes('mcp') ? options?.mcp || [] : []).map((m) => ({ name: `mcp__${m}`, description: `Every tool of the ${m} MCP server` }))];

// a subagent the step may hand work to
function Subagent({ i, agent, tools, models, onChange, onRemove }) {
  const set = (k) => (v) => onChange({ ...agent, [k]: v });
  return <fieldset className="subagent grid gap-2 rounded border p-2 sm:grid-cols-2" aria-label={`Subagent ${agent.name || i + 1}`}>
    <Field id={`sub-${i}-name`} label="Name (lowercase, dashes)"><Input id={`sub-${i}-name`} value={agent.name} maxLength={41} onChange={(e) => set('name')(e.target.value)}/></Field>
    <Field id={`sub-${i}-model`} label="Model"><Pick id={`sub-${i}-model`} label="Subagent model" value={agent.model || NONE} onChange={(v) => set('model')(v === NONE ? '' : v)} items={withOwn([[NONE, 'Default'], ...models.map((m) => [m, m])], agent.model, false)}/></Field>
    <Field id={`sub-${i}-description`} label="When to use it" className="sm:col-span-2"><Input id={`sub-${i}-description`} value={agent.description} maxLength={300} onChange={(e) => set('description')(e.target.value)}/></Field>
    <Field id={`sub-${i}-prompt`} label="Its instructions" className="sm:col-span-2"><Textarea id={`sub-${i}-prompt`} value={agent.prompt} rows={3} onChange={(e) => set('prompt')(e.target.value)}/></Field>
    <Field label="Its tools (none: the same as the step)" className="sm:col-span-2"><Names id={`sub-${i}-tools`} what="tool" values={agent.tools || []} offered={tools} max={30} known={false} free onChange={set('tools')}/></Field>
    <div className="sm:col-span-2"><Button size="sm" variant="ghost" onClick={onRemove}><Trash2/>Remove subagent</Button></div>
  </fieldset>;
}

// everything else a chat can be set up with, as far as the step's agent can keep it
function Advanced({ node, options, onChange }) {
  const set = (k) => (v) => onChange({ ...node, [k]: v });
  const fields = STEP_SETUP[node.provider], has = (k) => fields.includes(k), tools = toolChoices(options, node.provider), agents = node.agents || [];
  const count = fields.filter((k) => (Array.isArray(node[k]) ? k === 'mcp' || node[k].length : k === 'ownSettings' ? node[k] === false : !!node[k])).length;
  const [open, setOpen] = useState(count > 0);
  return <div className="step-advanced flex flex-col gap-3 sm:col-span-2">
    <Button variant="ghost" size="sm" className="self-start" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide advanced' : 'Advanced'}{count ? ` (${count} set)` : ''}</Button>
    {open && <div className="grid gap-3 rounded border p-3 sm:grid-cols-2">
      <Field id="step-system" label="Extra instructions, added to the agent’s system prompt" className="sm:col-span-2"><Textarea id="step-system" value={node.system || ''} rows={3} maxLength={4000} onChange={(e) => set('system')(e.target.value)}/></Field>
      {has('allow') && <Field label="Tools it may use without asking" className="sm:col-span-2"><Names id="step-allow" what="allowed tool" values={node.allow || []} offered={tools} max={30} known={false} free onChange={set('allow')}/></Field>}
      {has('block') && <Field label="Tools it may not use (Homebot’s own always stay)" className="sm:col-span-2"><Names id="step-block" what="blocked tool" values={node.block || []} offered={tools} max={30} known={false} free onChange={set('block')}/></Field>}
      {has('mcp') && <div className="flex flex-col gap-2 sm:col-span-2">
        <Toggle id="step-mcp-only" label="Only the MCP servers I pick (off: all of mine)" checked={Array.isArray(node.mcp)} onChange={(v) => { const { mcp, ...rest } = node; onChange(v ? { ...rest, mcp: [] } : rest); }}/>
        {Array.isArray(node.mcp) && <Names id="step-mcp" what="MCP server" values={node.mcp} offered={(options?.mcp || []).map((name) => ({ name }))} max={20} known={!!options?.mcp} onChange={set('mcp')}/>}
      </div>}
      {has('turns') && <Field id="step-turns" label="Turn limit (empty: none)"><Input id="step-turns" type="number" min={1} max={500} value={node.turns ?? ''} onChange={(e) => set('turns')(e.target.value === '' ? undefined : Number(e.target.value))}/></Field>}
      {has('ownSettings') && <div className="flex items-end"><Toggle id="step-own" label="Load my own settings and hooks" checked={node.ownSettings !== false} onChange={(v) => set('ownSettings')(v ? undefined : false)}/></div>}
      {has('agents') && <div className="flex flex-col gap-2 sm:col-span-2">
        <span className="text-xs text-muted-foreground">Subagents it may hand work to</span>
        {agents.map((a, i) => <Subagent key={i} i={i} agent={a} tools={tools} models={options?.subagentModels || ['inherit', 'opus', 'sonnet', 'haiku']}
          onChange={(next) => set('agents')(agents.map((x, j) => (j === i ? next : x)))} onRemove={() => set('agents')(agents.filter((_, j) => j !== i))}/>)}
        <Button size="sm" variant="outline" className="self-start" disabled={agents.length >= 8} onClick={() => set('agents')([...agents, { name: '', description: '', prompt: '', tools: [], model: '' }])}><Plus/>Add subagent</Button>
      </div>}
    </div>}
  </div>;
}

// who does a step, how freely, with which skills, where its card sits, whether it waits for you, and what it is told
function StepForm({ wf, node, board, options, onChange, onRemove }) {
  const set = (k) => (v) => onChange({ ...node, [k]: v });
  const [guard, confirmAuto] = useAutoConfirm();
  const agent = options?.agents.find((a) => a.provider === node.provider), known = !!agent && !agent.error;
  const models = [[NONE, agent?.models.find((m) => !m.value)?.label || 'Default'], ...(agent?.models || []).filter((m) => m.value).map((m) => [m.value, m.label])];
  const effortsOf = (model) => agent?.models.find((m) => m.value === model)?.efforts || [];
  const earlier = new Set(); const walk = (id) => { for (const e of wf.edges) if (e.to === id && !earlier.has(e.from)) { earlier.add(e.from); walk(e.from); } }; walk(node.id);
  const nameOf = (id) => wf.nodes.find((n) => n.id === id)?.name || id;
  // another agent: its own models, skills and tool names. OpenCode starts in Auto, unless the step only reads
  const move = (provider) => {
    if (provider === node.provider) return;
    const [moved] = switchSteps({ nodes: [node] }, node.provider, provider).nodes;
    guard(provider, moved.mode, () => onChange(moved));
  };
  const backs = [[NONE, 'Nowhere'], ...wf.nodes.filter((n) => earlier.has(n.id) && n.id !== node.id).map((n) => [n.id, n.name])];
  return <div className="step-form grid shrink-0 gap-3 rounded border p-3 sm:grid-cols-2">
    <Field id="step-name" label="Step name"><Input id="step-name" value={node.name} maxLength={40} onChange={(e) => set('name')(e.target.value)}/></Field>
    <Field id="step-agent" label="Agent"><Pick id="step-agent" value={node.provider} items={Object.entries(PROVIDERS)}
      onChange={move}/></Field>
    <Field id="step-model" label="Model"><Pick id="step-model" value={node.model || NONE} items={withOwn(models, node.model, known)}
      onChange={(v) => { const model = v === NONE ? '' : v; onChange({ ...node, model, effort: effortsOf(model).includes(node.effort) ? node.effort : '' }); }}/></Field>
    <Field id="step-effort" label="Effort"><Pick key={node.model || NONE} id="step-effort" value={node.effort || NONE} onChange={(v) => set('effort')(v === NONE ? '' : v)} items={withOwn([[NONE, 'Default'], ...effortsOf(node.model).map((e) => [e, e[0].toUpperCase() + e.slice(1)])], node.effort, known)}/></Field>
    {agent?.error && <p className="text-xs text-muted-foreground sm:col-span-2">{PROVIDERS[node.provider]}’s models and skills could not be read: {agent.error} What is set here stays as it is.</p>}
    <Field id="step-mode" label="Permissions"><Pick id="step-mode" value={node.mode} onChange={(mode) => guard(node.provider, mode, () => set('mode')(mode))} items={modesFor(node.provider)}/></Field>
    {confirmAuto}
    {node.provider === 'opencode' && node.mode === 'auto' && <p className="step-auto-warning text-xs text-warning sm:col-span-2">Every command runs with your full user rights, without asking, and nothing checks it. Only denies in your OpenCode settings and the tools blocked below hold it back.</p>}
    <Field id="step-column" label="Card sits in, while this step runs"><Pick id="step-column" value={node.column || NONE} onChange={(v) => set('column')(v === NONE ? '' : v)} items={withOwn([[NONE, 'Where it already is'], ...board.columns.filter((c) => c.role === 'work').map((c) => [c.id, c.name])], node.column, true)}/></Field>
    <Field id="step-back" label="Sends work back to, when it finds something wrong" className="sm:col-span-2"><Pick id="step-back" value={node.back || NONE} onChange={(v) => set('back')(v === NONE ? '' : v)} items={backs.some(([v]) => v === (node.back || NONE)) ? backs : [...backs, [node.back, `${nameOf(node.back)} (not before this step)`]]}/>
      {node.back && <p className="text-xs text-muted-foreground">{nameOf(node.back)} fixes it in a fresh chat, then this step checks again: up to three times, then the ticket needs you.</p>}</Field>
    <Field label="Skills" className="sm:col-span-2"><Skills node={node} agent={agent} onChange={set('skills')}/></Field>
    <div className="sm:col-span-2"><Toggle id="step-gate" label="Wait for my OK before this step starts" checked={!!node.gate} onChange={set('gate')}/></div>
    <div className="sm:col-span-2"><Toggle id="step-questions" label="This step may ask me questions" checked={!!node.questions} onChange={set('questions')}/></div>
    <div className="sm:col-span-2"><Toggle id="step-each" label="A fresh chat for each ticket inside (off: one chat for the whole ticket)" checked={!!node.each} onChange={set('each')}/></div>
    <Field id="step-prompt" label="What this step does" className="sm:col-span-2"><Textarea id="step-prompt" value={node.prompt} rows={4} onChange={(e) => set('prompt')(e.target.value)}/></Field>
    <Advanced key={node.provider} node={node} options={options} onChange={onChange}/>
    <div className="sm:col-span-2"><Button variant="outline" size="sm" onClick={onRemove}><Trash2/>Remove step</Button></div>
  </div>;
}

// ---------- the editor ----------

// the draft of one workflow, shared with the chat: your changes go to the service, the chat's proposals come back
function useDraft(id, on, saved, start) {
  const [wf, setWf] = useState(start || saved);
  const [draft, setDraft] = useState(null);
  const [problem, setProblem] = useState('');
  const rev = useRef(0), mine = useRef(null), timer = useRef(null), line = useRef(Promise.resolve()), was = useRef(saved);
  was.current = saved;
  const url = `workflows/${id}/draft${on}`;
  const take = useCallback((d, base) => { rev.current = d.rev; setDraft(d); const next = d.workflow || base || was.current; if (next) setWf(next); }, []);
  // what you changed and the service does not have yet; one request at a time
  const push = useCallback(() => {
    clearTimeout(timer.current);
    line.current = line.current.then(async () => {
      const workflow = mine.current;
      if (!workflow) return;
      mine.current = null;
      try { const d = await agentApi(url, { workflow, rev: rev.current }); rev.current = d.rev; setDraft(d); }
      catch (e) {
        if (e.status !== 409) { mine.current ||= workflow; return setProblem(e.message); } // kept, and sent with the next change or Save
        mine.current = null;
        try { take(await agentApi(url)); } catch {}
        setProblem('The draft was changed from somewhere else at the same moment, so your last change was not kept. Make it again.');
      }
    });
    return line.current;
  }, [url, take]);
  const change = useCallback((next) => { setWf(next); setProblem(''); mine.current = next; clearTimeout(timer.current); timer.current = setTimeout(push, 400); }, [push]);
  useEffect(() => {
    let stale = false;
    const look = async () => {
      if (mine.current) return;
      try {
        const d = await agentApi(url);
        if (!stale && !mine.current && d.rev > rev.current) take(d);
        else if (!rev.current && !d.workflow) rev.current = d.rev; // you typed before it loaded, and there is no draft to overwrite
        return d;
      } catch (e) { if (!stale) setProblem(e.message); }
    };
    // a new copy replaces a draft left under its id, and is sent at once: the chat beside it reads it from there
    const first = start ? agentApi(url).then(async (d) => { if (stale) return null; rev.current = d.rev; change(start); await push(); return null; }, (e) => { setProblem(e.message); }) : look();
    if (!start) line.current = line.current.then(() => first); // nothing is sent before the draft's number is known
    first.then((d) => { if (!stale && d) setDraft((old) => old || d); });
    const t = setInterval(() => { if (!document.hidden) look(); }, 1500);
    return () => { stale = true; clearInterval(t); push(); };
  }, [url, push, take]); // eslint-disable-line react-hooks/exhaustive-deps
  const tell = async (body) => { await push(); try { take(await agentApi(url, body)); setProblem(''); } catch (e) { setProblem(e.message); } };
  return { wf, draft, problem, setProblem, change, push, take, undo: () => tell({ undo: true }), drop: () => tell({ drop: true }) };
}

function Chat({ id, on, push, draw, refresh }) {
  const [session, setSession] = useState('');
  const [error, setError] = useState('');
  const open = useCallback(async (again) => {
    try { await push(); const r = await agentApi(`workflows/${id}/chat${on}`, { again }); await refresh(); setSession(r.session.id); setError(''); } catch (e) { setError(e.message); }
  }, [id, on, push, refresh]);
  useEffect(() => { open(false); }, [open]);
  // your last edit goes out as soon as you turn to the chat, so the chat reads it before you send
  return <section className="flex min-h-0 flex-1 flex-col" aria-label="Workflow chat" onFocusCapture={() => push()}>
    <div className="flex items-center gap-2 border-b px-3 py-1"><h2 className="min-w-0 flex-1 truncate text-xs font-semibold">Set it up by chat</h2>
      <Button size="sm" variant="ghost" onClick={() => open(true)}><MessageSquarePlus/>New chat</Button></div>
    <Problem>{error}</Problem>
    <div className="min-h-0 flex-1">{(session && draw(session)) || (!error && <div className="p-3"><Skeleton className="h-24"/></div>)}</div>
  </section>;
}

function One({ id, scope, saved, start, workflows, board, options, narrow, onPick, onCopy, onSaved, drawChat, refresh }) {
  const on = `?board=${scope}`;
  const { wf, draft, problem, setProblem, change, push, take, undo, drop } = useDraft(id, on, saved, start);
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState('graph');
  const [full, setFull] = useState(false);
  const [guard, confirmAuto] = useAutoConfirm();
  // where Claude is not set up, its steps cannot run: they can be moved in one go, as a change you still save
  const stuck = options?.helper === 'opencode' && wf.nodes.some((n) => n.provider === 'claude');
  const switchAll = () => { const next = switchSteps(wf, 'claude', 'opencode'); guard('opencode', next.nodes.some((n) => n.provider === 'opencode' && n.mode === 'auto') ? 'auto' : 'read', () => change(next)); };
  const node = wf.nodes.find((n) => n.id === selected);
  const save = () => guard('opencode', hasOpencodeAuto(wf) ? 'auto' : 'read', store);
  const store = async () => {
    setSaving(true);
    try { await push(); onSaved(await agentApi('tasks/workflows', { workflow: wf, scope }), id); take(await agentApi(`workflows/${id}/draft${on}`), wf); setProblem(''); } catch (e) { setProblem(e.message); } finally { setSaving(false); }
  };
  const remove = async () => { try { onSaved(await agentApi('tasks/workflows', { remove: id, scope }), ''); } catch (e) { setProblem(e.message); } };
  const add = () => {
    let i = wf.nodes.length + 1; while (wf.nodes.some((n) => n.id === `step-${i}`)) i++;
    const last = wf.nodes.at(-1);
    const n = { id: `step-${i}`, name: `Step ${i}`, provider: options?.start || 'claude', model: '', effort: '', mode: 'edits', skills: [], prompt: '', x: (last?.x ?? -260) + 260, y: last?.y ?? 0, column: last?.column || '', gate: false, each: false, questions: false, back: '' };
    change({ ...wf, nodes: [...wf.nodes, n], edges: last ? [...wf.edges, { from: last.id, to: n.id }] : wf.edges });
    setSelected(n.id);
  };
  const edited = !saved || !!draft?.workflow;
  const form = node && <StepForm key={node.id} wf={wf} node={node} board={board} options={options} onChange={(n) => change({ ...wf, nodes: wf.nodes.map((x) => (x.id === n.id ? n : x)) })}
    onRemove={() => { change(without(wf, [node.id])); setSelected(''); }}/>;
  // the graph stays under the finger when a change alters what is around it
  const graph = <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto [overflow-anchor:none]">
    <div className="flex flex-wrap items-end gap-2">
      <Field id="wf-pick" label="Workflow" className="min-w-40 flex-1"><Pick id="wf-pick" value={id} onChange={onPick} items={[...workflows.map((w) => [w.id, w.name]), ...(saved ? [] : [[id, `${wf.name} (not saved yet)`]])]}/></Field>
      <Field id="wf-name" label="Name" className="min-w-40 flex-1"><Input id="wf-name" value={wf.name} maxLength={60} onChange={(e) => change({ ...wf, name: e.target.value })}/></Field>
      <Button variant="outline" onClick={() => onCopy(wf)}>Save as new…</Button>
    </div>
    <div className="workflow-draft flex flex-wrap items-center gap-2 max-md:min-h-12" role="status">
      <span className="min-w-0 flex-1 text-xs text-muted-foreground">{!edited ? 'Saved. New tickets run it as it is here; a ticket that has started keeps the version it started with.' : draft?.note ? `The chat ${draft.note}. Not saved yet.` : 'You have changes that are not saved yet.'}</span>
      {draft?.canUndo && <Button size="sm" variant="outline" onClick={undo}><Undo2/>Undo</Button>}
      {edited && saved && <Button size="sm" variant="ghost" onClick={drop}>Discard</Button>}
      <Button size="sm" onClick={save} disabled={saving || !edited}>Save workflow</Button>
    </div>
    <Problem>{problem}</Problem>
    {stuck && <div className="workflow-switch flex flex-wrap items-center gap-2 rounded border p-3">
      <span className="min-w-0 flex-1 text-xs text-muted-foreground">Claude is not set up here, so this workflow’s Claude steps cannot run. Switching changes the draft; nothing counts until you save.</span>
      <Button size="sm" variant="outline" onClick={switchAll}>Switch all to OpenCode</Button>
    </div>}
    {confirmAuto}
    <Graph wf={wf} board={board} selected={selected} onSelect={setSelected} onChange={change} behind={full} onFull={() => setFull(true)}/>
    <p className="text-xs text-muted-foreground">Select a step to change it. Drag from the dot on a step’s {narrow ? 'bottom' : 'right'} edge to another step to make it wait for the first. Select a link or step and press Delete to remove it. Steps with nothing between them run at the same time.</p>
    {!full && form}
    <FullView open={full} onClose={() => setFull(false)} label={wf.name}>
      <div className="flex min-h-0 flex-1 flex-col gap-2 min-[1000px]:flex-row">
        <Graph wf={wf} board={board} selected={selected} onSelect={setSelected} onChange={change} full/>
        {form && <div className="flex max-h-[55%] min-h-0 shrink-0 flex-col overflow-auto min-[1000px]:max-h-none min-[1000px]:w-[36rem] min-[1000px]:max-w-[55%]">{form}</div>}
      </div>
    </FullView>
    <Toggle id="wf-worktree" label="Each ticket gets its own worktree and branch (turn off for read-only workflows, which then work in the project folder)" checked={wf.worktree !== false} onChange={(v) => change({ ...wf, worktree: v })}/>
    <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={add}><Plus/>Add step</Button>
      {saved && <Button variant="ghost" onClick={remove}><Trash2/>Remove workflow</Button>}</div>
  </div>;
  const chat = !draft ? <div className="p-3"><Skeleton className="h-24"/></div> : <Chat id={id} on={on} push={push} draw={drawChat} refresh={refresh}/>;
  if (!narrow) return <div className="workflow-layout flex h-full min-h-0 gap-3">{graph}<aside className="flex w-[32%] min-w-60 min-h-0 shrink-0 flex-col rounded border">{chat}</aside></div>;
  return <div className="flex h-full min-h-0 flex-col gap-3">
    <div className="grid shrink-0 grid-cols-2 gap-1" role="tablist">{[['graph', 'Graph'], ['chat', 'Chat']].map(([k, label]) => <Button key={k} role="tab" aria-selected={tab === k} variant={tab === k ? 'secondary' : 'ghost'} onClick={() => setTab(k)}>{label}{k === 'graph' && tab === 'chat' && draft?.note ? ' · changed' : ''}</Button>)}</div>
    {tab === 'graph' ? graph : <div className="flex min-h-0 flex-1 flex-col rounded border">{chat}</div>}
  </div>;
}

// drawChat(session id) gives the chat pane for it
// scope: whose board these are (a team’s or a person’s id, or '' for the owner’s)
export function WorkflowEditor({ workflows, board, scope = '', narrow, onSaved, drawChat, refresh }) {
  const [at, setAt] = useState({ id: workflows[0].id }); // start: a copy that is not saved yet
  const [options, setOptions] = useState(null);
  useEffect(() => { agentApi(`workflows/options?board=${scope}`).then(setOptions, (e) => setOptions({ agents: Object.keys(PROVIDERS).map((provider) => ({ provider, models: [], skills: [], error: e.message })), columns: [] })); }, [scope]);
  const copy = (wf) => {
    const base = wf.id.slice(0, 26); let i = 2; while (workflows.some((w) => w.id === `${base}-${i}`)) i++;
    const id = `${base}-${i}`;
    setAt({ id, start: { ...structuredClone(wf), id, name: `${wf.name} (copy)`.slice(0, 60) } });
  };
  const saved = workflows.find((w) => w.id === at.id);
  if (!saved && !at.start) return null;
  return <One key={at.id} id={at.id} scope={scope} saved={saved} start={at.start} workflows={workflows} board={board} options={options} narrow={narrow} drawChat={drawChat} refresh={refresh}
    onPick={(id) => setAt({ id })} onCopy={copy} onSaved={(d, id) => { onSaved(d); setAt({ id: id || d.boards[scope].workflows[0].id }); }}/>;
}
