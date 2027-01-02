'use client';

// The board, a software factory: start a ticket, answer what its plan step asks, and come back for its pull request. Its card follows
// the step that is running. Everything about the ticket is in it: the questions, the plan, the tickets inside it, and every step's chat.
// Columns, ticket types, points and workflows are all settings. Phone and desktop are one design: on a phone the columns are one list, under folding headings.
import { arrows } from '../../lib/arrows';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Bot, ChevronLeft, ChevronRight, ExternalLink, ListFilter, MessageSquarePlus, MoreHorizontal, MessagesSquare, Plus, Settings2, Rocket, SquareKanban, Trash2, Workflow } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Textarea } from '@/components/ui/textarea';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useSidebar } from '@/components/ui/sidebar';
import { Spinner } from '@/components/ui/spinner';
import { Skeleton } from '@/components/ui/skeleton';
import { Columns as BoardShape } from './placeholders';
import { unsaved } from '../../lib/unsaved';
import { saveOver } from './confirm';
import { Problem, Rows, useUnsaved } from './forms';
import { dropDraft, keepDraft, readDraft } from '../../lib/drafts';
import { useKept } from './keep';
import { keptScroll } from '../../lib/keep';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import StatusDot from './status-dot';
import { when } from './apps';
import { Preview } from './files';
import MergeButton from './merge-pr';
import ReviewSheet from './review';
import { useGit } from './git-bar';
import { useShowsAll } from './session-row';
import { DOT, Field, NONE, Pick, Toggle, useTheme, WorkflowEditor } from './workflow-editor';
import { AGENT_ICON } from './projects';
import LiveView from './live-view';
import RunView, { RunState } from './pipeline-run';
import Pipelines from './pipelines';
import { MAX_ROUNDS, roundsNow, ticketGraph } from '../../lib/live';
import { agentApi, PROVIDERS, movable } from '../../lib/chat';
import { addNote, commentsText, NOTE_MAX } from '../../lib/diff';
import { useWhy } from './me';
import { OwnCost } from './costs';

const ROLES = [['backlog', 'Backlog (new tickets land here)'], ['todo', 'To-do (waiting to start)'], ['work', 'Working (dropping a card here starts it)'], ['needs', 'Needs you'], ['done', 'Done']];
const COLORS = ['gray', 'blue', 'green', 'amber', 'red', 'violet', 'teal'];
const EDGE = { gray: 'border-l-zinc-500', blue: 'border-l-blue-500', green: 'border-l-emerald-500', amber: 'border-l-amber-500', red: 'border-l-red-500', violet: 'border-l-violet-500', teal: 'border-l-teal-500' };
const TINT = { gray: 'text-zinc-700 dark:text-zinc-400', blue: 'text-blue-700 dark:text-blue-400', green: 'text-emerald-700 dark:text-emerald-400', amber: 'text-amber-700 dark:text-amber-400', red: 'text-red-700 dark:text-red-400', violet: 'text-violet-700 dark:text-violet-400', teal: 'text-teal-700 dark:text-teal-400' };
const PRIORITIES = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['urgent', 'Urgent']];
const slug = (name, taken) => { const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^(?![a-z])/, 'x').slice(0, 24) || 'x'; let id = base, i = 2; while (taken.includes(id)) id = `${base}-${i++}`; return id; };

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

const Markdown = ({ text }) => <div className="text-sm"><Preview file={{ path: '', content: text }} onOpenFile={() => {}} theme={useTheme()}/></div>;

// ---------- board settings ----------

function Settings({ board, workflows, scope, onSaved }) {
  const [b, setB] = useState(structuredClone(board));
  const [points, setPoints] = useState(board.points.join(', '));
  const [error, setError] = useState('');
  const setCol = (i, v) => setB({ ...b, columns: b.columns.map((c, j) => (j === i ? { ...c, ...v } : c)) });
  const setType = (i, v) => setB({ ...b, types: b.types.map((t, j) => (j === i ? { ...t, ...v } : t)) });
  const swap = (i, d) => { const c = [...b.columns]; [c[i], c[i + d]] = [c[i + d], c[i]]; setB({ ...b, columns: c }); };
  const [from] = useState(board); // what you started from
  const now = { ...b, points: points.split(/[\s,]+/).filter(Boolean).map(Number) };
  useUnsaved(JSON.stringify(now) !== JSON.stringify(from));
  const save = async () => {
    try { const d = await saveOver((force) => agentApi('tasks/board', { scope, board: now, ...(force ? {} : { was: from }) }), 'The board'); if (d) { unsaved(false); onSaved(d); } setError(''); } catch (e) { setError(e.message); }
  };
  return <div className="flex flex-col gap-4">
    <section className="flex flex-col gap-2">
      <h2 className="font-semibold">Columns</h2>
      <p className="text-xs text-muted-foreground">Cards move left to right. Dropping a card in a working column starts its workflow; each workflow step says which column its card sits in. A limit caps how many sessions work in a column at once; the rest wait.</p>
      <div className="flex items-center gap-2"><Label htmlFor="board-sessions">Sessions at once</Label><Input id="board-sessions" className="w-20" type="number" min={1} max={20} value={b.sessions} onChange={(e) => setB({ ...b, sessions: Number(e.target.value) || 0 })}/></div>
      <p className="text-xs text-muted-foreground">How many agent sessions the whole board runs at once. Tickets inside one that do not wait for each other are built at the same time, each in its own git worktree; 1 builds them one after another.</p>
      {b.columns.map((c, i) => <div key={c.id} className="column-config grid grid-cols-1 gap-2 rounded border p-2">
        <Field id={`col-name-${c.id}`} label="Column name"><Input id={`col-name-${c.id}`} value={c.name} maxLength={30} onChange={(e) => setCol(i, { name: e.target.value })}/></Field>
        <div className="flex gap-1 self-end sm:order-last">
          <Button size="icon-sm" variant="ghost" aria-label="Move earlier" disabled={!i} onClick={() => swap(i, -1)}><ArrowUp/></Button>
          <Button size="icon-sm" variant="ghost" aria-label="Move later" disabled={i === b.columns.length - 1} onClick={() => swap(i, 1)}><ArrowDown/></Button>
          <Button size="icon-sm" variant="ghost" aria-label="Remove column" onClick={() => setB({ ...b, columns: b.columns.filter((_, j) => j !== i) })}><Trash2/></Button>
        </div>
        <Field id={`col-role-${c.id}`} label="Kind of column"><Pick id={`col-role-${c.id}`} value={c.role} onChange={(role) => setCol(i, { role })} items={ROLES}/></Field>
        <Field id={`col-wip-${c.id}`} label="Running at once (0 = no limit)"><Input id={`col-wip-${c.id}`} type="number" min={0} max={50} value={c.wip} onChange={(e) => setCol(i, { wip: Number(e.target.value) || 0 })}/></Field>
        {c.role === 'todo' || c.role === 'backlog' ? <Toggle id={`col-start-${c.id}`} label="AI picks up what lands here" checked={c.start} onChange={(start) => setCol(i, { start })}/> : <span/>}
      </div>)}
      <div><Button size="sm" variant="outline" onClick={() => setB({ ...b, columns: [...b.columns, { id: slug('column', b.columns.map((c) => c.id)), name: 'New column', role: 'work', wip: 0, start: false }] })}><Plus/>Add column</Button></div>
    </section>
    <section className="flex flex-col gap-2">
      <h2 className="font-semibold">Ticket types</h2>
      <p className="text-xs text-muted-foreground">A started ticket runs its type’s workflow: one worktree and one pull request. The tickets inside it are built by that same run and stay inside it. A type without a workflow only goes inside others.</p>
      {b.types.map((t, i) => <div key={t.id} className="flex flex-col gap-2 rounded border p-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_8rem_1fr_auto]">
          <Field id={`type-name-${t.id}`} label="Type name"><Input id={`type-name-${t.id}`} value={t.name} maxLength={30} onChange={(e) => setType(i, { name: e.target.value })}/></Field>
          <Field id={`type-color-${t.id}`} label="Colour"><Pick id={`type-color-${t.id}`} value={t.color} onChange={(color) => setType(i, { color })} items={COLORS.map((c) => [c, c])}/></Field>
          <Field id={`type-workflow-${t.id}`} label="Workflow"><Pick id={`type-workflow-${t.id}`} value={t.workflow || NONE} onChange={(w) => setType(i, { workflow: w === NONE ? '' : w })} items={[[NONE, 'Inside its parent'], ...workflows.map((w) => [w.id, w.name])]}/></Field>
          <Button size="icon-sm" variant="ghost" className="self-end" aria-label="Remove type" onClick={() => setB({ ...b, types: b.types.filter((_, j) => j !== i).map((x) => ({ ...x, parents: x.parents.filter((p) => p !== t.id) })) })}><Trash2/></Button>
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

// a ticket's own workflow choice: the type's (sent as ''), a saved workflow, or none (agents/tasks.js NO_WORKFLOW)
const NO_WORKFLOW = '_none';
const workflowItems = (board, workflows, type) => {
  const own = workflows.find((w) => w.id === typeOf(board, { type }).workflow);
  return [[NONE, own ? `${own.name} (the type’s)` : 'None: worked inside its parent'], ...workflows.map((w) => [w.id, w.name]), ...(own ? [[NO_WORKFLOW, 'None: worked inside its parent']] : [])];
};
const fromPick = (w) => (w === NONE ? '' : w);
// the workflow id a ticket would run, or ''
const runsWith = (board, type, chosen) => (chosen === NO_WORKFLOW ? '' : chosen || typeOf(board, { type }).workflow);

const typeOf = (board, t) => board.types.find((x) => x.id === t.type) || { name: t.type, color: 'gray', parents: [], workflow: '', points: false };

function TypeTag({ board, t }) {
  const ty = typeOf(board, t);
  return <span className={`text-xs font-semibold ${TINT[ty.color] || ''}`}>{ty.name} #{t.n}</span>;
}

// what a ticket inside `parent` can wait for: the other tickets of the outermost one, but not those it is inside or that are inside it
function waitChoices(tickets, parent, self = '') {
  const by = new Map(tickets.map((x) => [x.id, x]));
  const chain = (x) => { const all = []; for (; x; x = by.get(x.parent)) all.push(x); return all; };
  const above = chain(by.get(parent)), top = above.at(-1);
  return top ? tickets.filter((x) => { const up = chain(x); return up.at(-1) === top && !above.includes(x) && !up.some((y) => y.id === self); }).sort((a, b) => a.n - b.n) : [];
}

function WaitsFor({ board, choices, value = [], onChange }) {
  if (!choices.length) return null;
  return <fieldset className="flex min-w-0 flex-col gap-1 sm:col-span-2">
    <legend className="mb-1 text-xs text-muted-foreground">Waits for (it starts once these are done)</legend>
    <div className="flex max-h-40 flex-col overflow-y-auto rounded border px-2 py-1">{choices.map((x) => <label key={x.id} className="flex min-h-7 items-center gap-2 text-sm max-md:min-h-11">
      <input type="checkbox" checked={value.includes(x.id)} onChange={(e) => onChange(e.target.checked ? [...value, x.id] : value.filter((id) => id !== x.id))}/>
      <span className="min-w-0 truncate">{typeOf(board, x).name} #{x.n} {x.title}</span></label>)}</div>
  </fieldset>;
}

// "Waits for #12, #13", each a link to that ticket
function Waits({ ids, tickets, onOpen }) {
  const list = (ids || []).map((id) => tickets.find((x) => x.id === id)).filter(Boolean);
  return <span>Waits for {list.map((x, i) => <span key={x.id}>{i > 0 && ', '}<button type="button" className="underline max-md:min-h-11 max-md:px-1" title={x.title} onClick={() => onOpen(x.id)}>#{x.n}</button></span>)}</span>;
}

// how far the tickets inside one have got, in story points (in tickets while some are unsized)
function Inside({ progress: { done, total, unit } }) {
  const text = `${done} of ${total} ${total === 1 ? unit.slice(0, -1) : unit}`;
  return <Progress value={done} max={total || 1} aria-label="Done inside" getAriaValueText={() => text} className="w-full gap-1">
    <span className="text-xs text-muted-foreground tabular-nums">{text}</span>
  </Progress>;
}

// a step's sessions: one for each ticket inside being built at once, else the step's own
const sessionsOf = (s) => s?.open || (s ? [s] : []);

const AGENT_TINT = { claude: 'text-claude', codex: 'text-codex', opencode: 'text-opencode' };

// one mark for each agent at work, those that need you first; a "!" as well as the colour
function Agents({ list }) {
  if (!list?.length) return null;
  const sorted = [...list].sort((a, b) => (b.state === 'needs') - (a.state === 'needs'));
  const what = (a) => `${PROVIDERS[a.agent]}: ${a.sub ? `#${a.sub.n} ${a.sub.title}` : a.step}`;
  const word = (a) => (a.state === 'needs' ? 'needs you' : 'working');
  const more = sorted.slice(3);
  return <span className="card-agents flex items-center gap-1">
    {sorted.slice(0, 3).map((a) => { const Icon = AGENT_ICON[a.agent]; return <span key={a.session} className={`flex items-center ${AGENT_TINT[a.agent]}`} title={what(a)}>
      <Icon className="size-3.5" aria-hidden="true"/>{a.state === 'needs' && <span className="text-xs font-bold text-warning" aria-hidden="true">!</span>}
      <span className="sr-only">{what(a)}, {word(a)}. </span></span>; })}
    {more.length > 0 && <span className="text-xs text-muted-foreground tabular-nums" title={more.map(what).join('\n')}><span aria-hidden="true">+{more.length}</span><span className="sr-only">{more.map((a) => `${what(a)}, ${word(a)}`).join('. ')}. </span></span>}
  </span>;
}

function Card({ board, t, all, onOpen, onDrag }) {
  const parent = t.parent && all.find((x) => x.id === t.parent);
  return <button type="button" draggable={t.state !== 'running'} onDragStart={(e) => { e.dataTransfer.setData('text/plain', t.id); onDrag?.(t.id); }} onClick={() => onOpen(t.id)}
    className={`ticket-card flex min-h-[var(--row)] w-full flex-col gap-2 rounded-xl border border-l-2 bg-card p-3 text-left shadow-sm transition-[background-color,box-shadow,opacity] hover:bg-accent hover:shadow-md active:opacity-80 ${EDGE[typeOf(board, t).color] || ''}`}>
    <div className="flex items-center gap-1.5">
      <TypeTag board={board} t={t}/>
      {t.points != null && <span className="rounded-full bg-muted px-2 text-xs tabular-nums" title="Story points">{t.points}</span>}
      {t.priority === 'urgent' || t.priority === 'high' ? <span className="rounded-full bg-destructive/10 px-2 text-xs text-destructive" title={`${t.priority} priority`}>{t.priority === 'urgent' ? '!!' : '!'}</span> : null}
      <span className="flex-1"/>
      <Agents list={t.agents}/>
      {t.author === 'ai' && <Bot className="size-3.5 text-muted-foreground" aria-label="Added by the AI"/>}
      {t.state !== 'idle' && <StatusDot state={DOT[t.needs ? 'needs' : t.state]} said/>}
    </div>
    <span className="line-clamp-2 text-sm">{t.title}</span>
    {parent && <span className="truncate text-xs text-muted-foreground">in {typeOf(board, parent).name} #{parent.n}</span>}
    {t.children > 0 && <Inside progress={t.progress}/>}
    {t.run && <span className="card-run flex items-center gap-1 text-xs"><RunState state={t.run.state}/></span>}
    {t.line && <span className={`truncate text-xs ${t.needs || t.state === 'failed' ? 'text-warning' : t.pr ? 'text-success' : 'text-muted-foreground'}`}>{t.line}</span>}
  </button>;
}

const blankTicket = (projects, initial) => ({ project: projects.filter((p) => p.cwd)[0]?.id || '', type: 'story', parent: '', after: [], title: '', text: '', points: '', priority: 'medium', labels: '', workflow: '', ...initial });

// value and onChange: the form is the New ticket screen's draft, shared with the chat beside it
function TicketForm({ board, workflows, projects, tickets, initial, value, onChange, onDone, onCancel }) {
  const usable = projects.filter((p) => p.cwd && (!p.hidden || p.id === initial?.project));
  const [own, setOwn] = useState(() => blankTicket(projects, initial));
  const f = value || own, setF = onChange || setOwn;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ty = typeOf(board, f);
  const parents = tickets.filter((t) => t.project === f.project && ty.parents.includes(t.type));
  // a ticket inside another is built by that one's run, so only a ticket of its own is started from here
  const startIn = !f.parent && runsWith(board, f.type, f.workflow) && board.columns.find((c) => c.role === 'work')?.id;
  const submit = async (e) => {
    e.preventDefault(); setBusy(true);
    const column = e.nativeEvent.submitter?.value || '';
    const { workflow, ...rest } = f; // sent only when you chose one, so the type's stays the default
    try { onDone((await agentApi('tasks', { ...rest, ...(workflow && !f.parent ? { workflow } : {}), column, points: ty.points ? f.points : '', labels: f.labels.split(',').map((l) => l.trim()).filter(Boolean) })).task); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return <form className="grid w-full max-w-3xl min-w-0 grid-cols-1 gap-3 sm:grid-cols-2" onSubmit={submit}>
    <Field id="tk-project" label="Project" className="sm:col-span-2"><Pick id="tk-project" value={f.project} onChange={(project) => setF({ ...f, project, parent: '', after: [] })} items={usable.map((p) => [p.id, p.label])}/></Field>
    <Field id="tk-title" label="Title" className="sm:col-span-2"><Input id="tk-title" value={f.title} maxLength={100} required onChange={(e) => setF({ ...f, title: e.target.value })}/></Field>
    <Field id="tk-text" label="What it is and what done looks like (Markdown)" className="sm:col-span-2"><Textarea id="tk-text" rows={6} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })}/></Field>
    <Part className="ticket-more sm:col-span-2" label={`More options: ${ty.name}, ${f.priority} priority${f.parent ? ', inside another ticket' : ''}`}><div className="grid min-w-0 grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
    <Field id="tk-type" label="Type"><Pick id="tk-type" value={f.type} onChange={(type) => setF({ ...f, type, parent: '', after: [] })} items={board.types.map((t) => [t.id, t.name])}/></Field>
    {ty.parents.length > 0 && <Field id="tk-parent" label="Inside"><Pick id="tk-parent" value={f.parent || NONE} onChange={(p) => setF({ ...f, parent: p === NONE ? '' : p, after: [] })} items={[[NONE, 'Nothing'], ...parents.map((t) => [t.id, `${typeOf(board, t).name} #${t.n} ${t.title}`])]}/></Field>}
    {f.parent && <WaitsFor board={board} choices={waitChoices(tickets, f.parent)} value={f.after} onChange={(after) => setF({ ...f, after })}/>}
    {ty.points && <Field id="tk-points" label="Story points"><Pick id="tk-points" value={String(f.points || NONE)} onChange={(p) => setF({ ...f, points: p === NONE ? '' : p })} items={[[NONE, 'Not sized'], ...board.points.map((p) => [String(p), String(p)])]}/></Field>}
    {!f.parent && <Field id="tk-workflow" label="Workflow"><Pick id="tk-workflow" value={f.workflow || NONE} onChange={(w) => setF({ ...f, workflow: fromPick(w) })} items={workflowItems(board, workflows, f.type)}/></Field>}
    <Field id="tk-priority" label="Priority"><Pick id="tk-priority" value={f.priority} onChange={(priority) => setF({ ...f, priority })} items={PRIORITIES}/></Field>
    <Field id="tk-labels" label="Labels, separated by commas"><Input id="tk-labels" value={f.labels} onChange={(e) => setF({ ...f, labels: e.target.value })}/></Field>
    </div></Part>
    <p className="text-xs text-muted-foreground sm:col-span-2">{startIn ? 'Started, it is planned first and may ask you questions. After your answers it runs to its pull request without you.' : f.parent ? 'The run of the ticket it is in builds it.' : 'Without a workflow it is worked inside another ticket: put it inside one, or choose a workflow, under More options.'}</p>
    <Problem>{error}</Problem>
    <div className="flex flex-wrap gap-2 sm:col-span-2">{startIn && <Button type="submit" value={startIn} disabled={busy || !f.project || !f.title.trim()}>Add and start</Button>}<Button type="submit" variant={startIn ? 'outline' : 'default'} disabled={busy || !f.project || !f.title.trim()}>{f.parent ? 'Add ticket' : 'Keep for later'}</Button>{onCancel && <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>}</div>
  </form>;
}

// the New ticket screen's draft, kept by the service (agents/ticket-drafts.js) while the chat beside the form is open, so both survive
// page changes and restarts. Your edits go to the service; the chat's proposals come back into the form.
function useTicketDraft(start) {
  const [f, setF] = useState(start);
  const [draft, setDraft] = useState(null);
  const [problem, setProblem] = useState('');
  const rev = useRef(0), mine = useRef(null), timer = useRef(null);
  const take = useCallback((d) => { rev.current = d.rev; setDraft(d); if (d.session && d.ticket) setF((old) => ({ ...old, ...d.ticket })); }, []);
  const push = useCallback(async () => {
    clearTimeout(timer.current);
    const ticket = mine.current;
    if (!ticket) return;
    mine.current = null;
    try { const d = await agentApi('ticket-draft', { ticket, rev: rev.current }); rev.current = d.rev; setDraft(d); }
    catch (e) {
      if (e.status !== 409) return setProblem(e.message);
      try { take(await agentApi('ticket-draft')); } catch {}
      setProblem('The chat changed the form at the same moment, so your last change was not kept. Make it again.');
    }
  }, [take]);
  useEffect(() => {
    let stale = false;
    const look = () => agentApi('ticket-draft').then((d) => { if (!stale && !mine.current && d.rev > rev.current) take(d); else if (!stale) setDraft((old) => old || d); }, (e) => { if (!stale) setProblem(e.message); });
    look();
    const t = setInterval(() => { if (!document.hidden) look(); }, 1500);
    return () => { stale = true; clearInterval(t); push(); };
  }, [take, push]);
  const talking = !!draft?.session;
  const change = (next) => { setF(next); setProblem(''); if (!talking) return; mine.current = next; clearTimeout(timer.current); timer.current = setTimeout(push, 400); };
  // opens the chat (a new one with again, or for another project) and gives it what the form says now
  const talk = async (again = false, form = f) => {
    try {
      await push();
      await agentApi('ticket-draft/chat', { project: form.project, again });
      const d = await agentApi('ticket-draft', { ticket: form, rev: rev.current });
      rev.current = d.rev; setDraft(d); setProblem('');
    } catch (e) { setProblem(e.message); }
  };
  // the ticket was added, or you start over: the chat closes and the form empties
  const drop = async () => { clearTimeout(timer.current); mine.current = null; try { const d = await agentApi('ticket-draft', { drop: true }); rev.current = d.rev; setDraft(d); } catch (e) { setProblem(e.message); } };
  return { f, draft, talking, problem, change, talk, drop, setF };
}

const DRAFT = 'new-ticket'; // what you typed, kept in this browser until it is added or you press Cancel

function NewTicket({ board, workflows, projects, tickets, initial, narrow, drawChat, refresh, onDone, onCancel }) {
  const { f, draft, talking, problem, change, talk, drop, setF } = useTicketDraft(() => { let kept = {}; try { kept = JSON.parse(readDraft(DRAFT)) || {}; } catch {} return { ...blankTicket(projects, initial), ...kept }; });
  useEffect(() => keepDraft(DRAFT, f.title || f.text ? JSON.stringify({ title: f.title, text: f.text }) : ''), [f.title, f.text]);
  const [tab, setTab] = useState('form');
  const [session, setSession] = useState('');
  useEffect(() => { if (draft?.session && draft.session !== session) refresh().then(() => setSession(draft.session)); else if (!draft?.session) setSession(''); }, [draft?.session]); // eslint-disable-line react-hooks/exhaustive-deps
  // a chat reads one project: another project gets its own
  const onChange = (next) => { change(next); if (talking && next.project !== f.project) talk(false, next); };
  const begin = () => { talk(); if (narrow) setTab('chat'); };
  const form = <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto">
    {!talking ? <div className="flex flex-wrap items-center gap-2 rounded border border-dashed p-2"><span className="min-w-0 flex-1 text-xs text-muted-foreground">Not sure how to put it? Talk it through: the AI asks what is unclear, can read the project’s code, and fills in the form for you to check.</span>
      <Button size="sm" variant="outline" onClick={begin} disabled={!f.project}><MessagesSquare/>Talk it through</Button></div>
      : <div className="ticket-draft flex flex-wrap items-center gap-2" role="status"><span className="min-w-0 flex-1 text-xs text-muted-foreground">{draft?.note ? `The chat ${draft.note}. Check it, then press Add.` : 'Say in the chat what you want; it fills in the form. Nothing is added until you press Add.'}</span>
        <Button size="sm" variant="ghost" onClick={async () => { await drop(); setF(blankTicket(projects, initial)); }}>Start over</Button></div>}
    <Problem>{problem}</Problem>
    <TicketForm board={board} workflows={workflows} projects={projects} tickets={tickets} value={f} onChange={onChange} onCancel={onCancel && (() => { dropDraft(DRAFT); onCancel(); })}
      onDone={async (t) => { dropDraft(DRAFT); if (talking) await drop(); onDone(t); }}/>
  </div>;
  if (!talking) return form;
  const chat = <section className="flex min-h-0 flex-1 flex-col" aria-label="Ticket chat">
    <div className="flex items-center gap-2 border-b px-3 py-1"><h2 className="min-w-0 flex-1 truncate text-xs font-semibold">Talk it through</h2>
      <Button size="sm" variant="ghost" onClick={() => talk(true)}><MessageSquarePlus/>New chat</Button></div>
    <div className="min-h-0 flex-1">{(session && drawChat(session, 'Say what you want done. It asks what is unclear, may read the project’s code, and then fills in the form beside it. Nothing is added until you press Add.')) || <div className="p-3"><Skeleton className="h-24"/></div>}</div>
  </section>;
  if (!narrow) return <div className="flex h-full min-h-0 gap-3">{form}<aside className="flex w-[32%] min-w-60 min-h-0 shrink-0 flex-col rounded border">{chat}</aside></div>;
  return <div className="flex h-full min-h-0 flex-col gap-3">
    <div className="grid shrink-0 grid-cols-2 gap-1" role="tablist">{[['form', 'Form'], ['chat', 'Chat']].map(([k, label]) => <Button key={k} role="tab" aria-selected={tab === k} variant={tab === k ? 'secondary' : 'ghost'} onClick={() => setTab(k)}>{label}{k === 'form' && tab === 'chat' && draft?.note ? ' · filled in' : ''}</Button>)}</div>
    {tab === 'form' ? form : <div className="flex min-h-0 flex-1 flex-col rounded border">{chat}</div>}
  </div>;
}

// what the plan step asks: pick an option or write your own answer, all sent together
function Questions({ questions, onSend }) {
  const [answers, setAnswers] = useState(questions.map(() => ''));
  const [busy, setBusy] = useState(false);
  const set = (i, v) => setAnswers((old) => old.map((a, j) => (j === i ? v : a)));
  return <form className="ticket-questions flex flex-col gap-3 rounded-xl border border-l-2 border-l-warning p-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); await onSend(answers); setBusy(false); }}>
    <h2 className="font-semibold">{questions.length > 1 ? `${questions.length} questions before it goes on` : 'One question before it goes on'}</h2>
    <div className={`grid gap-3 ${questions.length > 1 ? 'lg:grid-cols-2' : ''}`}>{questions.map((q, i) => <div key={i} className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={`q-${i}`} className="text-sm whitespace-pre-wrap">{q.question}</Label>
      {q.options.length > 0 && <div className="flex flex-wrap gap-1.5" role="group" aria-label="Suggested answers">{q.options.map((o) => <Button key={o} type="button" size="sm" variant={answers[i] === o ? 'default' : 'outline'} className="h-auto min-h-7 max-w-full whitespace-normal text-left" aria-pressed={answers[i] === o} onClick={() => set(i, o)}>{o}</Button>)}</div>}
      <Textarea id={`q-${i}`} rows={q.options.length ? 1 : 2} className={q.options.length ? 'min-h-9' : ''} maxLength={4000} value={answers[i]} placeholder={q.options.length ? 'Pick one, or write your own answer' : 'Your answer'} onChange={(e) => set(i, e.target.value)}/>
    </div>)}</div>
    <div><Button type="submit" disabled={busy || !answers.every((a) => a.trim())}>Send answers</Button></div>
  </form>;
}

// closed until you press it; the button says what it holds. It stays open through the refreshes.
function Part({ label, className = '', children }) {
  return <Collapsible className={`rounded-lg bg-muted/40 ${className}`}>
    <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="h-auto min-h-7 w-full justify-start whitespace-normal text-left max-md:min-h-11 [&[data-panel-open]>svg]:rotate-90"/>}>
      <ChevronRight className="transition-transform motion-reduce:transition-none" aria-hidden="true"/>{label}</CollapsibleTrigger>
    <CollapsibleContent className="px-2 pb-2">{children}</CollapsibleContent>
  </Collapsible>;
}

// a long description of a ticket under way shows its first lines
function Description({ text, started }) {
  const [all, setAll] = useState(false);
  const long = started && (text.length > 300 || text.split('\n').length > 5);
  if (!text) return <p className="text-sm text-muted-foreground">No description.</p>;
  return <div className="ticket-text flex flex-col items-start gap-1">
    <div className={`w-full ${long && !all ? 'max-h-24 overflow-hidden' : ''}`}><Markdown text={text}/></div>
    {long && <Button size="sm" variant="ghost" className="max-md:min-h-11" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less of the description' : 'Show the whole description'}</Button>}
  </div>;
}

// it stopped: carry on where it was, with a word of advice if you like. A failure says what failed, once, with the way to its output
function Resume({ t, note, setNote, onSend, onSession }) {
  const failed = t.state === 'failed';
  const steps = (t.workflow?.nodes || []).map((n) => [n, t.steps?.[n.id]]).filter(([, s]) => s?.state === 'failed' && (failed || (s.line && s.line !== 'Stopped.' && s.line !== t.line)));
  return <div className={`ticket-resume flex flex-col gap-2 rounded-xl border border-l-2 p-3 ${failed ? 'border-l-destructive' : 'border-l-warning'}`}>
    {(!failed || !steps.length) && <p className="text-sm">{t.line}</p>}
    {steps.map(([n, s]) => <div key={n.id} role={failed ? 'alert' : undefined} className="flex flex-col items-start gap-1">
      <p className="text-sm font-semibold">{failed ? `${n.name} failed` : n.name}</p>
      {s.line && <p className="text-sm break-words text-destructive">{s.line}</p>}
      {s.session && <Button size="sm" variant="outline" className="max-md:h-11" onClick={() => onSession(s.session)}>Show the output</Button>}</div>)}
    {failed && t.error && !steps.some(([, s]) => s.line === t.error) && <p className="text-sm break-words text-destructive">{t.error}</p>}
    <Field id="tk-note" label="Anything it should know? (optional)"><Textarea id="tk-note" rows={2} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)}/></Field>
    <div><Button size="sm" className="max-md:h-11" onClick={() => onSend(note)}>{failed ? 'Try again' : 'Continue'}</Button></div>
  </div>;
}

// the ticket's branch against main, on the review sheet; mounted on the first press, and kept so typed comments stay
function TicketChanges({ t, open, into, onClose, onComment }) {
  const { info, error } = useGit(t.cwd, t.updated);
  const no = useWhy('files');
  if (t.removed) return open ? <p className="ticket-removed text-sm text-muted-foreground" role="status">This ticket’s folder was removed, so there are no changes to show here. Its branch <code>{t.branch}</code> is kept.</p> : null;
  if (info?.repo && !no) return <ReviewSheet ticket into={into} cwd={t.cwd} open={open} info={info} onClose={onClose} onComment={onComment}/>;
  if (!open) return null;
  const why = no || (info === undefined ? '' : error && !/does not exist/.test(error) ? error
    : 'This ticket’s folder cannot be read. It may have been removed, or it is in a workspace you cannot open.');
  return why ? <Problem>{why}</Problem> : <Rows n={1} className="h-8"/>;
}

const SOURCE = { check: 'Failing check', comment: 'Review comment', review: 'Changes requested' };

// one thing that can go: its tick box, where it is from and its exact words
function Tick({ on, onChange, source, text, link }) {
  return <li className="sendback-item flex flex-col gap-1 rounded-lg border p-2">
    <label className="flex min-h-7 items-center gap-2 text-xs font-semibold max-md:min-h-11"><input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)}/><span className="min-w-0 wrap-anywhere">{source}</span></label>
    <pre className="max-h-48 overflow-auto font-sans text-sm whitespace-pre-wrap wrap-anywhere">{text}</pre>
    {link && <a className="text-xs break-all text-primary underline" href={link} target="_blank" rel="noreferrer noopener">{link}</a>}
  </li>;
}

// a finished ticket goes back with what you tick here; mounted on the first press, and kept so ticks and typed words stay
function SendBack({ t, open, own, onClose, onSent }) {
  const [got, setGot] = useState(null);
  const [error, setError] = useState('');
  const [ticked, setTicked] = useState([]); // id and mark: one that changed comes back unticked
  const [left, setLeft] = useState([]); // your own notes you unticked, by place
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { setGot(null); return agentApi(`tasks/${t.id}/feedback`).then(setGot, (e) => setError(e.message)); }, [t.id]);
  useEffect(() => { if (open) { setError(''); load(); } }, [open, load]);
  const key = (x) => `${x.id} ${x.mark}`;
  const items = (got?.items || []).filter((x) => ticked.includes(key(x)));
  const notes = own.filter((_, i) => !left.includes(i));
  const count = items.length + notes.length + (note.trim() ? 1 : 0);
  const send = async () => {
    setBusy(true); setError('');
    try { await agentApi(`tasks/${t.id}/sendback`, { items: items.map(({ id, mark }) => ({ id, mark })), notes, note }); onSent(); }
    catch (e) { setError(e.message); await load(); }
    setBusy(false);
  };
  return <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
    <SheetContent className="sendback data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
      <SheetHeader><SheetTitle>Send back</SheetTitle><SheetDescription>Only what is ticked goes to the agent. The fix lands on the same pull request.</SheetDescription></SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 pb-4">
        <Problem>{error}</Problem>
        {!got && !error && <Spinner/>}
        {got && !got.items.length && <p className="text-sm text-muted-foreground">No failing checks or unresolved review comments on GitHub.</p>}
        {got?.more && <p className="text-xs text-muted-foreground">There are more review threads than are shown here; these are the latest 100.</p>}
        <ul className="flex flex-col gap-2 empty:hidden">
          {own.map((text, i) => <Tick key={`own${i}`} source="Your note" text={text} on={!left.includes(i)} onChange={(on) => setLeft(on ? left.filter((x) => x !== i) : [...left, i])}/>)}
          {(got?.items || []).map((x) => <Tick key={key(x)} source={[SOURCE[x.kind], x.author && `by ${x.author}`, x.file && `on ${x.file}${x.line ? `:${x.line}` : ''}`, x.cut && '(cut)'].filter(Boolean).join(' ')} text={x.text} link={x.link}
            on={ticked.includes(key(x))} onChange={(on) => setTicked(on ? [...ticked, key(x)] : ticked.filter((k) => k !== key(x)))}/>)}
        </ul>
        <Field id="tk-sendback" label="Anything else to change?"><Textarea id="tk-sendback" rows={3} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)}/></Field>
      </div>
      <div className="border-t p-4"><Button busy={busy} className="w-full max-md:h-11" disabled={busy || !got || !count} onClick={send}>Send {count} {count === 1 ? 'item' : 'items'}</Button></div>
    </SheetContent>
  </Sheet>;
}

function TicketDetail({ id, board, workflows, projects, tickets, onOpen, onSession, onAnswer, onChanged }) {
  const [t, setT] = useState(null);
  const [edit, setEdit] = useState(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [sure, setSure] = useState(false);
  const [note, setNote] = useState(''); // Continue's, which line comments are added to
  const [changes, setChanges] = useState(); // undefined until first opened
  const [sending, setSending] = useState(); // the same, for Send back
  const [own, setOwn] = useState([]); // line comments on a finished ticket, for Send back
  const [gone, setGone] = useState(false);
  const before = useRef(null);
  const changed = edit ? Object.fromEntries(Object.entries(edit).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before.current.f[k]))) : {};
  useUnsaved(Object.keys(changed).length > 0);
  const load = useCallback(() => agentApi(`tasks/${id}`).then((d) => { setT(d); setGone(false); }, (e) => (e.status === 404 ? setGone(true) : setError(e.message))), [id]);
  useEffect(() => { setT(null); setEdit(null); load(); const i = setInterval(load, 5000); return () => clearInterval(i); }, [load]);
  // a session that waits for you: the one asking for permission first, as that can be answered here
  const sessions = t?.steps ? Object.values(t.steps).flatMap(sessionsOf) : [];
  const needy = sessions.find((s) => s.live?.ask?.kind === 'permission') || sessions.find((s) => s.live?.state === 'needs');
  const permit = needy?.live.ask?.kind === 'permission' && needy;
  const [askBox, askShown] = useShowsAll(permit ? permit.live.ask.detail || '' : null);
  if (gone) return <Empty className="ticket-gone border"><EmptyHeader><EmptyMedia variant="icon"><SquareKanban/></EmptyMedia><EmptyTitle>This ticket was deleted</EmptyTitle><EmptyDescription>Or it is on a board you cannot open.</EmptyDescription></EmptyHeader><EmptyContent><Button onClick={() => onOpen('')}>Back to the board</Button></EmptyContent></Empty>;
  if (!t) return error ? <Problem onRetry={() => { setError(''); load(); }}>{error}</Problem> : <Rows n={4} className="h-10"/>;
  const act = (what, body = {}) => agentApi(`tasks/${t.id}/${what}`, body).then(() => { setError(''); onChanged(what); load(); return true; }, (e) => { setError(e.message); });
  const startEdit = () => { const f = { title: t.title, text: t.text, type: t.type, parent: t.parent, after: t.after, points: t.points, priority: t.priority, labels: (t.labels || []).join(', '), ...(!t.steps ? { workflow: t.chosen || '' } : {}) }; before.current = { f, was: t }; setEdit(f); };
  // only what you changed is sent, so a change to another field at the same time stays
  const saveEdit = () => {
    const keys = Object.keys(changed);
    if (!keys.length) return setEdit(null);
    const fields = { ...changed, ...('labels' in changed ? { labels: edit.labels.split(',').map((l) => l.trim()).filter(Boolean) } : {}) };
    const was = Object.fromEntries(keys.map((k) => [k, before.current.was[k]]));
    return saveOver((force) => agentApi(`tasks/${t.id}/edit`, { fields, ...(force ? {} : { was }) }), 'This ticket').then((ok) => { setError(''); if (ok) { setEdit(null); onChanged('edit'); load(); } }, (e) => setError(e.message));
  };
  const firstWork = board.columns.find((c) => c.role === 'work');
  const runnable = !!(t.steps || t.workflowId);
  const asking = t.workflow?.nodes.map((n) => ({ id: n.id, at: sessionsOf(t.steps[n.id]).find((r) => r.state === 'asking') })).find((x) => x.at);
  // fixes at work now: the run keeps them on the record of the step that sent the work back
  const fixes = t.workflow?.nodes.filter((n) => t.steps?.[n.id]?.fix && ['running', 'asking'].includes(t.steps[n.id].state) && t.steps[n.id].session) || [];
  const gated = t.workflow?.nodes.filter((n) => t.steps?.[n.id]?.state === 'gated') || [];
  const done = board.columns.find((c) => c.role === 'done')?.id;
  const parent = t.parent && tickets.find((x) => x.id === t.parent);
  const childTypes = board.types.filter((x) => x.parents.includes(t.type));
  const set = (k) => (v) => setEdit({ ...edit, [k]: v });
  const resumable = t.state === 'failed' || t.state === 'stopped';
  // says why when the comments do not fit, so the sheet keeps them
  const addToNote = (text) => {
    const next = addNote(note, text);
    if (next.length > NOTE_MAX) return `The note holds ${NOTE_MAX.toLocaleString('en')} characters, and with these comments it would be ${next.length.toLocaleString('en')}. Shorten the note or remove a comment.`;
    setNote(next);
  };
  const sendable = t.state === 'done' && !!t.pr && !t.merged && !!t.cwd && !t.removed;
  const addOwn = (_, comments) => setOwn((old) => [...old, ...comments.map((c) => commentsText([c]))]);
  // tickets this run gave up on while it carries on with the others
  const lost = t.state === 'running' ? t.inside.filter((k) => k.work?.state === 'failed' && k.column !== done) : [];
  const reported = t.steps ? t.workflow.nodes.filter((n) => t.steps[n.id]?.notes || t.steps[n.id]?.rounds?.length) : [];
  const graph = t.steps && ticketGraph(t, done);
  const live = graph?.nodes.map(({ session, ticket, ...n }) => ({ ...n, onOpen: session ? () => onSession(session) : ticket ? () => onOpen(ticket) : undefined }));
  return <div className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center gap-2">
      <TypeTag board={board} t={t}/>
      {t.author === 'ai' && <Badge variant="outline"><Bot/>Added by the AI</Badge>}
      {['running', 'failed', 'stopped'].includes(t.state) && <Badge className="ticket-state" variant={t.state === 'failed' ? 'destructive' : 'secondary'}>{t.state !== 'running' ? { failed: 'Failed', stopped: 'Stopped' }[t.state]
        : asking ? 'Waiting for your answers' : gated.length || needy ? 'Waiting for you' : `${board.columns.find((c) => c.id === t.column)?.name} · running`}</Badge>}
      <span className="flex-1"/>
      {t.pr && !t.merged && t.cwd && !t.removed && <MergeButton main={t.state === 'done'} cwd={t.cwd} pr={t.pr} onMerged={() => { onChanged('merge'); load(); }}/>}
      {t.pr && <Button size="sm" variant="outline" className="max-md:h-11" nativeButton={false} render={<a href={t.pr} target="_blank" rel="noreferrer noopener"/>}>{t.merged ? 'Pull request (merged)' : 'Pull request'}<ExternalLink data-icon="inline-end"/></Button>}
      {t.branch && t.cwd && <Button size="sm" variant="outline" className="max-md:h-11" onClick={() => setChanges(true)}>Changes</Button>}
      {sendable && <Button size="sm" variant="outline" className="max-md:h-11" onClick={() => setSending(true)}>Send back{own.length ? ` (${own.length} ${own.length === 1 ? 'note' : 'notes'})` : ''}</Button>}
      {!t.steps && firstWork && <div className="w-60 max-w-full"><Pick label="Workflow it runs" value={t.chosen || NONE} onChange={(w) => act('edit', { fields: { workflow: fromPick(w) } })} items={workflowItems(board, workflows, t.type)}/></div>}
      {t.state === 'idle' && runnable && firstWork && <Button size="sm" variant={t.parent ? 'outline' : 'default'} title={t.parent ? 'Its own worktree and pull request, apart from the ticket it is in' : undefined} onClick={() => act('move', { column: firstWork.id })}>{t.parent ? 'Run on its own' : 'Start'}</Button>}
      {t.state === 'running' ? <Button size="sm" variant="outline" onClick={() => act('stop')}>Stop</Button>
        : <div className="w-44"><Pick label="Move to" value={t.column} onChange={(column) => act('move', { column })} items={board.columns.map((c) => [c.id, c.id === t.column ? `In ${c.name}` : `Move to ${c.name}`])}/></div>}
      {t.state !== 'running' && <Button size="sm" variant="ghost" onClick={() => { if (!sure) return setSure(true); act('remove').then((ok) => ok && onOpen(parent ? parent.id : '')); }}><Trash2/>{!sure ? 'Delete' : t.children ? `Delete it and the ${t.inside.length} inside?` : 'Delete this ticket?'}</Button>}
    </div>
    <OwnCost quiet tickets={[t.id, ...(t.inside || []).map((k) => k.id)]} round={t.updated}/>
    {edit ? <div className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2">
      <Field id="ed-title" label="Title" className="sm:col-span-2"><Input id="ed-title" value={edit.title} maxLength={100} onChange={(e) => set('title')(e.target.value)}/></Field>
      <Field id="ed-text" label="Description (Markdown)" className="sm:col-span-2"><Textarea id="ed-text" rows={8} value={edit.text} onChange={(e) => set('text')(e.target.value)}/></Field>
      <Field id="ed-type" label="Type"><Pick id="ed-type" value={edit.type} onChange={set('type')} items={board.types.map((x) => [x.id, x.name])}/></Field>
      <Field id="ed-parent" label="Inside"><Pick id="ed-parent" value={edit.parent || NONE} onChange={(p) => { const parent = p === NONE ? '' : p; setEdit({ ...edit, parent, after: parent === t.parent ? t.after : [] }); }} items={[[NONE, 'Nothing'], ...tickets.filter((x) => x.project === t.project && x.id !== t.id && typeOf(board, edit).parents.includes(x.type)).map((x) => [x.id, `${typeOf(board, x).name} #${x.n} ${x.title}`])]}/></Field>
      {edit.parent && !t.started && <WaitsFor board={board} choices={waitChoices(tickets, edit.parent, t.id)} value={edit.after} onChange={set('after')}/>}
      {typeOf(board, edit).points && <Field id="ed-points" label="Story points"><Pick id="ed-points" value={edit.points == null || edit.points === '' ? NONE : String(edit.points)} onChange={(p) => set('points')(p === NONE ? '' : p)} items={[[NONE, 'Not sized'], ...board.points.map((p) => [String(p), String(p)])]}/></Field>}
      <Field id="ed-priority" label="Priority"><Pick id="ed-priority" value={edit.priority} onChange={set('priority')} items={PRIORITIES}/></Field>
      <Field id="ed-labels" label="Labels, separated by commas"><Input id="ed-labels" value={edit.labels} onChange={(e) => set('labels')(e.target.value)}/></Field>
      {!t.steps && <Field id="ed-workflow" label="Workflow"><Pick id="ed-workflow" value={edit.workflow || NONE} onChange={(w) => set('workflow')(fromPick(w))} items={workflowItems(board, workflows, edit.type)}/></Field>}
      <div className="flex gap-2 sm:col-span-2"><Button size="sm" onClick={saveEdit}>Save</Button><Button size="sm" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button></div>
    </div> : <div className="flex flex-col gap-1">
      <div className="flex items-start gap-2"><h1 className="min-w-0 flex-1 text-lg font-semibold tracking-tight">{t.title}</h1>
        <Button size="sm" variant="ghost" onClick={startEdit}>Edit</Button></div>
      <p className="text-xs text-muted-foreground">
        {projects.find((p) => p.id === t.project)?.label || t.project}{parent && <> · in <button type="button" className="underline" onClick={() => onOpen(parent.id)}>{typeOf(board, parent).name} #{parent.n}</button></>}
        {t.points != null && ` · ${t.points} points`} · {t.priority} priority{t.labels?.length ? ` · ${t.labels.join(', ')}` : ''} · added {when(t.created)}
        {t.branch && <> · branch <code>{t.branch}</code></>}
      </p>
      {t.setupNote && <p className="ticket-setup text-xs text-muted-foreground">{t.setupNote}</p>}
      {t.after.length > 0 && <p className="ticket-waits text-xs text-muted-foreground"><Waits ids={t.after} tickets={tickets} onOpen={onOpen}/></p>}
      {!t.started && <Description text={t.text}/>}
    </div>}
    {asking && <Questions key={asking.at.questions.map((q) => q.question).join()} questions={asking.at.questions} onSend={(answers) => act('answer', { step: asking.id, answers })}/>}
    {permit && <div className="flex flex-col gap-2 rounded-xl border border-l-2 border-l-warning p-3"><p className="text-sm font-semibold">{permit.live.ask.title}</p>
      {/* a request too tall for this box is allowed only from its chat */}
      {permit.live.ask.detail && <pre ref={askBox} className="ask-detail max-h-40 overflow-auto text-xs whitespace-pre-wrap wrap-anywhere">{permit.live.ask.detail}</pre>}
      <div className="flex gap-2">{!permit.live.ask.long && [['allow', 'Allow'], ['deny', 'Deny']].filter(([d]) => d === 'deny' || !permit.live.ask.detail || askShown).map(([d, label]) => <Button key={d} size="sm" variant={d === 'allow' ? 'default' : 'outline'} onClick={() => onAnswer(permit, permit.live.ask.id, d).then(load)}>{label}</Button>)}
        <Button size="sm" variant={permit.live.ask.long || (permit.live.ask.detail && !askShown) ? 'default' : 'ghost'} onClick={() => onSession(permit.session)}>{permit.live.ask.long || (permit.live.ask.detail && !askShown) ? 'Review in the chat' : 'Open chat'}</Button></div></div>}
    {needy && !permit && <div className="ticket-needs flex flex-wrap items-center gap-2 rounded-xl border border-l-2 border-l-warning p-3"><p className="min-w-0 flex-1 text-sm break-words">Needs you: {needy.live.line}</p><Button size="sm" onClick={() => onSession(needy.session)}>Open chat</Button></div>}
    {fixes.map((n) => { const s = t.steps[n.id]; return <div key={n.id} className="ticket-fix flex flex-wrap items-center gap-2 rounded-xl border p-3"><p className="min-w-0 flex-1 text-sm break-words">{t.workflow.nodes.find((x) => x.id === n.back)?.name} is fixing what {s.rounds?.at(-1)?.sent ? 'you sent back' : `${n.name} found`}, round {roundsNow(s)} of {MAX_ROUNDS}{s.live?.line ? ` · ${s.live.line}` : ''}</p><Button size="sm" className="max-md:h-11" onClick={() => onSession(s.session)}>Open chat</Button></div>; })}
    {gated.map((n) => <div key={n.id} className="ticket-gate flex flex-wrap items-center gap-2 rounded-xl border border-l-2 border-l-warning p-3"><p className="min-w-0 flex-1 text-sm">{n.name} waits for your OK to start.</p><Button size="sm" onClick={() => act('approve', { step: n.id })}>Approve</Button></div>)}
    {changes !== undefined && t.branch && t.cwd && <TicketChanges t={t} open={changes} into={sendable ? 'Send back' : undefined} onClose={() => setChanges(false)} onComment={resumable ? addToNote : sendable ? addOwn : undefined}/>}
    {sending !== undefined && <SendBack t={t} open={sending} own={own} onClose={() => setSending(false)} onSent={() => { setSending(undefined); setOwn([]); onChanged('sendback'); load(); }}/>}
    {resumable && t.removed && <p className="ticket-removed rounded-xl border p-3 text-sm">This ticket cannot continue: its folder was removed. Its branch <code>{t.branch}</code> is kept.</p>}
    {resumable && !t.removed && <Resume t={t} note={note} setNote={setNote} onSession={onSession} onSend={(note) => act('continue', { note }).then((ok) => ok && setNote(''))}/>}
    {lost.length > 0 && <p className="ticket-lost rounded-xl border border-l-2 border-l-destructive p-3 text-sm">Could not be built: {lost.map((k, i) => <span key={k.id}>{i > 0 && ', '}<button type="button" className="underline max-md:min-h-11 max-md:px-1" onClick={() => onOpen(k.id)}>#{k.n} {k.title}</button></span>)}</p>}
    <Problem>{error || (resumable && !t.removed ? '' : t.error)}</Problem>
    {(t.steps || t.children > 0) && <section className="ticket-run flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
        {t.steps && <h2 className="text-xs font-semibold text-muted-foreground">Workflow · {t.workflow.name}</h2>}
        {t.children > 0 && <div className="min-w-40 flex-1"><Inside progress={t.progress}/></div>}
      </div>
      {t.steps && <LiveView nodes={live} links={graph.links} label="Live view of the run"/>}
    </section>}
    {t.run && <section className="ticket-pipeline flex flex-col gap-2" aria-label="Build and deploy">
      <h2 className="text-xs font-semibold text-muted-foreground">Build and deploy</h2>
      <RunView key={t.run.id} id={t.run.id} onOpen={onOpen} onChanged={load}/>
    </section>}
    {!edit && t.started && <Description text={t.text} started/>}
    {(reported.length > 0 || t.work?.notes || t.qa?.length > 0) && <div className="ticket-parts flex flex-col gap-1">
      {reported.map((n) => { const s = t.steps[n.id]; return <Fragment key={n.id}>
        {s.notes && <Part label={`${n.name}’s report`}><Markdown text={s.notes}/></Part>}
        {s.rounds?.map((r, i) => { const now = fixes.includes(n) && i === s.rounds.length - 1; return <Part key={i} className="ticket-round" label={`${r.sent ? 'You' : n.name} sent it back (${i + 1}): ${r.fixed ? 'fixed' : now ? 'being fixed' : 'not fixed yet'}`}>
          {now && <Button size="sm" variant="ghost" onClick={() => onSession(s.session)}>Open chat</Button>}
          <div className="flex items-center gap-2 pt-1"><h3 className="flex-1 text-xs font-semibold text-muted-foreground">{r.sent ? 'What you sent' : `What ${n.name} found`}</h3>{r.checked && <Button size="xs" variant="ghost" onClick={() => onSession(r.checked)}>Open chat</Button>}</div>{r.sent ? <pre className="font-sans text-sm whitespace-pre-wrap wrap-anywhere">{r.found}</pre> : <Markdown text={r.found}/>}
          {r.fixed && <><div className="flex items-center gap-2 pt-1"><h3 className="flex-1 text-xs font-semibold text-muted-foreground">What {t.workflow.nodes.find((x) => x.id === n.back)?.name} did about it</h3>{r.fixedBy && <Button size="xs" variant="ghost" onClick={() => onSession(r.fixedBy)}>Open chat</Button>}</div><Markdown text={r.fixed}/></>}
        </Part>; })}
      </Fragment>; })}
      {t.work?.notes && <Part label="What was built">{t.work.session && <Button size="sm" variant="ghost" onClick={() => onSession(t.work.session)}>Open chat</Button>}<Markdown text={t.work.notes}/></Part>}
      {t.qa?.length > 0 && <Part label={`What you decided (${t.qa.length})`}>
        <dl className="flex flex-col gap-1 py-1 text-sm">{t.qa.map((x, i) => <div key={i}><dt className="text-muted-foreground">{x.q}</dt><dd>{x.a}</dd></div>)}</dl></Part>}
    </div>}
    {(t.inside.length > 0 || childTypes.length > 0) && <section className="flex flex-col gap-1">
      <div className="flex items-center gap-2"><h2 className="flex-1 text-xs font-semibold text-muted-foreground">Inside</h2>
        {childTypes.length > 0 && <Button size="sm" variant="ghost" onClick={() => setAdding(!adding)}><Plus/>Add inside</Button>}</div>
      {adding && <div className="rounded border p-3"><TicketForm board={board} workflows={workflows} projects={projects} tickets={tickets} initial={{ project: t.project, type: childTypes[0].id, parent: t.id }}
        onDone={() => { setAdding(false); load(); onChanged('add'); }} onCancel={() => setAdding(false)}/></div>}
      <ul className="ticket-inside flex flex-col divide-y rounded-xl border empty:hidden">{t.inside.map((k) => { const chat = k.work?.session || (k.steps && Object.values(k.steps).findLast((s) => s.session)?.session); return <li key={k.id} className="flex flex-wrap items-center pr-1 hover:bg-accent" style={{ paddingLeft: `${k.depth}rem` }}>
        <button type="button" className="flex min-h-[var(--row)] min-w-0 flex-1 items-center gap-2 px-3 py-1 text-left" onClick={() => onOpen(k.id)}>
          <StatusDot state={k.column === done ? 'finished' : DOT[k.work?.state || k.state]}/><TypeTag board={board} t={k}/><span className="min-w-0 flex-1 truncate text-sm">{k.title}</span>
          <span className="text-xs text-muted-foreground">{k.column === done ? 'Done' : { running: 'Building', failed: 'Failed', stopped: 'Stopped' }[k.work?.state] || (k.steps ? k.line || k.state : '')}</span></button>
        {chat && <Button size="xs" variant="ghost" onClick={() => onSession(chat)}>Open chat</Button>}
        {k.after.length > 0 && <p className="basis-full px-3 pb-1 text-xs text-muted-foreground"><Waits ids={k.after} tickets={tickets} onOpen={onOpen}/></p>}</li>; })}</ul>
    </section>}

    {!t.steps && runnable && !t.parent && <p className="text-xs text-muted-foreground">Not started. Press Start: it is planned, asks you what it needs to know, and runs “{workflows.find((w) => w.id === t.workflowId)?.name}” in its own worktree to a pull request.</p>}
  </div>;
}

// ---------- the board ----------

// place: which board and project, for where each list was scrolled to
function Columns({ board, tickets, narrow, place, onOpen, onMove, stage }) {
  const visible = tickets.filter((t) => !t.nested); // what is inside a ticket shows in it
  const [folded, setFolded] = useState(() => { try { return JSON.parse(localStorage.getItem('homebot-board-folded')) || {}; } catch { return {}; } }); // the phone's headings, by column id
  const fold = (id, open) => { const next = { ...folded, [id]: !open }; setFolded(next); try { localStorage.setItem('homebot-board-folded', JSON.stringify(next)); } catch {} };
  const [over, setOver] = useState('');
  // sessions running here, as the service counts them for the limit: while a step's findings are fixed, the builder's column has them
  const busy = (c) => tickets.reduce((all, t) => all + Object.entries(t.steps || {}).reduce((n, [id, s]) => {
    const node = t.workflow.nodes.find((x) => x.id === id), by = s.fix ? t.workflow.nodes.find((x) => x.id === node?.back) : node;
    return n + (by?.column === c.id ? sessionsOf(s).filter((r) => r.state === 'running').length : 0);
  }, 0), 0);
  const sort = (list) => [...list].sort((a, b) => ['urgent', 'high', 'medium', 'low'].indexOf(a.priority) - ['urgent', 'high', 'medium', 'low'].indexOf(b.priority) || b.updated - a.updated);
  const column = (c) => {
    const list = sort(visible.filter((t) => t.column === c.id));
    const count = <span className="rounded-full bg-muted px-2 tabular-nums" title={c.wip ? 'Working here / limit' : 'Cards'}>{c.wip ? `${busy(c)}/${c.wip}` : list.length}</span>;
    const drop = { onDragOver: (e) => { e.preventDefault(); setOver(c.id); }, onDragLeave: () => setOver(''), onDrop: (e) => { e.preventDefault(); setOver(''); onMove(e.dataTransfer.getData('text/plain'), c.id); } };
    const cards = list.map((t) => <Card key={t.id} board={board} t={t} all={tickets} onOpen={onOpen}/>);
    const look = `board-column flex flex-col rounded-xl ${over === c.id ? 'ring-2 ring-ring' : ''}`;
    if (narrow) return <Collapsible key={c.id} open={!folded[c.id]} onOpenChange={(open) => fold(c.id, open)} render={<section aria-label={c.name} className={look} {...drop}/>}>
      {/* stays at the top while its tickets scroll under it; -top-3 covers the pane's padding */}
      <h2 className="sticky -top-3 z-10 bg-background">
        <CollapsibleTrigger render={<Button variant="ghost" className="h-11 w-full justify-start bg-muted/40 text-xs font-semibold text-muted-foreground [&[data-panel-open]>svg]:rotate-90"/>}>
          <ChevronRight className="transition-transform motion-reduce:transition-none" aria-hidden="true"/><span className="flex-1 text-left">{c.name}</span>{count}</CollapsibleTrigger></h2>
      <CollapsibleContent>{list.length > 0 && <div className="stagger flex flex-col gap-2 pt-2">{cards}</div>}</CollapsibleContent>
    </Collapsible>;
    return <section key={c.id} data-stage={c.role} aria-label={c.name} className={`${look} min-h-0 w-72 shrink-0 gap-2 bg-muted/40 p-2`} {...drop}>
      <h2 className="flex items-center gap-2 px-1 py-1 text-xs font-semibold text-muted-foreground"><span className="flex-1">{c.name}</span>{count}</h2>
      {!cards.length && <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">No tickets</p>}
      <div ref={keptScroll(`board:${place}:column:${c.id}`)} className="stagger flex min-h-12 flex-col gap-2 overflow-y-auto">{cards}</div>
    </section>;
  };
  // a phone: every column in one list, which the pane scrolls
  if (narrow) return <div className="flex flex-col gap-2" onKeyDown={arrows('.ticket-card')}>{board.columns.filter(c => !stage || c.id === stage).map(column)}</div>;
  return <div ref={keptScroll(`board:${place}:side`)} onKeyDown={arrows('.ticket-card')} className="flex h-full min-h-0 gap-3 overflow-x-auto pb-1">{board.columns.map(column)}</div>;
}

const SCREENS = { workflows: 'Workflows', pipelines: 'Pipelines', settings: 'Board settings', new: 'New ticket' };

// ticket, view and bproject are the address's (the open ticket, the screen, the project filtered by), so links, reload and Back work.
// beside: a desktop's list is beside the board, which has the screens and the projects while the panel is open.
export function TasksPane({ nav, beside, projects = [], loaded, onSession, onAnswer, ticket, onTicket, view: screen, onView, onBoard, bproject, onProject, onProjects, onName, drawChat, refresh }) {
  const noWork = useWhy('work');
  const { data, error, load, setData } = useBoard();
  const narrow = useNarrow();
  const listed = useSidebar().open && beside;
  const run = ticket.startsWith('p_') ? ticket : ''; // a notice about a run no ticket started
  const view = run ? 'pipelines' : ticket ? 'ticket' : screen || 'board';
  const setView = (v) => (v === 'board' ? onBoard() : onView(v));
  const openTicket = (id, how) => (id ? onTicket(id, how) : onBoard());
  const [query, setQuery] = useKept('board-filter', '');
  const [stage, setStage] = useState('');
  const [filtering, setFiltering] = useState(false); // the phone's filter row, opened from the menu; it also shows while something is filtered
  const [problem, setProblem] = useState('');
  // Each team and person has a board of their own. The one shown: the open ticket's, the picked one, or your own
  // unless your projects are all on others'. A filtered project is on its own board, and the pick lasts over a reload.
  const [picked, pick] = useState(() => sessionStorage.getItem('homebot-board'));
  const setPicked = useCallback((id) => { sessionStorage.setItem('homebot-board', id); pick(id); }, []);
  const projectBoards = Object.values(data?.scopes || {});
  const opened = ticket ? data?.tasks.find((t) => t.id === ticket)?.scope : undefined; // not '', which is the owner's board
  const own = data?.scopes?.[bproject]; // undefined for a project that is gone or not yours
  const scope = [opened, own, picked, projectBoards.includes(data?.own) ? data.own : projectBoards[0], data?.own].find((s) => data?.boards[s]) ?? '';
  const { board, workflows } = data?.boards[scope] || data || {};
  const here = projects.filter((p) => data?.scopes[p.id] === scope);
  const project = own === scope ? bproject : ''; // anything else is All projects
  useEffect(() => { if (data && bproject && !project) onProject(''); }, [data, bproject, project]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (own !== undefined) setPicked(own); }, [own, setPicked]);
  const listedProjects = JSON.stringify(here.filter((p) => p.cwd).map((p) => [p.id, p.label]));
  // not before the board is read: the list beside it would empty for a moment and lose its place
  useEffect(() => { if (data) onProjects?.(JSON.parse(listedProjects)); }, [!data, listedProjects]); // eslint-disable-line react-hooks/exhaustive-deps
  const tickets = useMemo(() => (data?.tasks || []).filter((t) => t.scope === scope && (!project || t.project === project) && (!query || `#${t.n} ${t.title} ${(t.labels || []).join(' ')}`.toLowerCase().includes(query.toLowerCase()))), [data, scope, project, query]);
  const nothing = !!query && !tickets.some((t) => !t.nested); // the filter hides every card
  const move = (id, column) => movable(data?.tasks, id) && agentApi(`tasks/${id}/move`, { column }).then(() => { setProblem(''); load(); }, (e) => setProblem(e.message));
  const place = `${scope}:${project}`;
  const open = data?.tasks.find((t) => t.id === ticket);
  const openName = open ? `#${open.n} ${open.title}` : '';
  useEffect(() => { if (openName) onName?.(ticket, openName); }, [ticket, openName]); // eslint-disable-line react-hooks/exhaustive-deps
  return <section className="tasks-pane flex h-full min-h-0 flex-col" aria-label={narrow ? undefined : 'Board'}>
    <header className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
      {nav}
      {view !== 'board' ? <><Button size="sm" variant="ghost" onClick={onBoard} aria-label="Back to the board"><ChevronLeft/>Board</Button>{SCREENS[view] && <h1 className="truncate font-semibold">{SCREENS[view]}</h1>}</> : <><SquareKanban className="size-4 text-muted-foreground"/><h1 className="truncate font-semibold">{narrow && Object.keys(data?.boards || {}).length > 1 ? data.boards[scope]?.name : 'Board'}</h1></>}
      <span className="flex-1"/>
      {view === 'board' && (!narrow || filtering || query || project) && <div className="board-filters flex min-w-0 gap-2 max-md:order-last max-md:basis-full max-md:flex-wrap">{/* a phone puts these on their own row, under the actions */}
        {Object.keys(data?.boards || {}).length > 1 && <div className="w-40"><Pick label="Board" value={scope || NONE} onChange={(v) => { onProject(''); setPicked(v === NONE ? '' : v); }} items={Object.entries(data.boards).map(([id, b]) => [id || NONE, b.name])}/></div>}
        {!listed && <div className="w-40"><Pick label="Project" value={project || NONE} onChange={(p) => onProject(p === NONE ? '' : p)} items={[[NONE, 'All projects'], ...here.filter((p) => p.cwd && (!p.hidden || p.id === project)).map((p) => [p.id, p.label])]}/></div>}
        <Input aria-label="Filter tickets" className="h-8 w-36 max-md:h-11 max-md:w-auto max-md:min-w-28 max-md:flex-1" placeholder="Filter" value={query} onChange={(e) => setQuery(e.target.value)}/>
      </div>}
      {!listed && !narrow && <div className="flex items-center gap-2">
        <Button size="sm" variant={view === 'workflows' ? 'secondary' : 'ghost'} onClick={() => setView(view === 'workflows' ? 'board' : 'workflows')}><Workflow/>Workflows</Button>
        <Button size="sm" variant={view === 'pipelines' ? 'secondary' : 'ghost'} onClick={() => setView(view === 'pipelines' ? 'board' : 'pipelines')}><Rocket/>Pipelines</Button>
        <Button size="sm" variant={view === 'settings' ? 'secondary' : 'ghost'} onClick={() => setView(view === 'settings' ? 'board' : 'settings')} aria-label="Board settings"><Settings2/></Button>
      </div>}
      {view === 'board' && <Button size="sm" disabled={!!noWork} title={noWork || undefined} onClick={() => setView('new')}><Plus/>New ticket</Button>}
      {narrow && view !== 'ticket' && <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost"/>} aria-label="Board menu"><MoreHorizontal/></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48"><DropdownMenuGroup>
          {view === 'board' && <DropdownMenuItem onClick={() => setFiltering((on) => !on)}><ListFilter/>{filtering ? 'Hide the filter' : 'Filter'}</DropdownMenuItem>}
          {[['workflows', Workflow], ['pipelines', Rocket], ['settings', Settings2]].filter(([v]) => v !== view).map(([v, Icon]) => <DropdownMenuItem key={v} onClick={() => setView(v)}><Icon/>{SCREENS[v]}</DropdownMenuItem>)}
        </DropdownMenuGroup></DropdownMenuContent>
      </DropdownMenu>}
    </header>
    {narrow && board && view === 'board' && <div className="flex shrink-0 gap-1 overflow-x-auto border-b px-3 py-1" role="group" aria-label="Board columns">
      {[{id:'',name:'All'},...board.columns].map(c => {
        const active = c.id === (board.columns.some(col => col.id === stage) ? stage : '');
        return <Button className="h-11 shrink-0" key={c.id} variant={active ? 'secondary' : 'ghost'} aria-pressed={active} onClick={() => setStage(c.id)}>{c.name}</Button>;
      })}
    </div>}
    {/* a phone's Board is one list that this scrolls; the other screens start at the top */}
    <div ref={keptScroll(data && narrow && view === 'board' ? `board:${place}:list` : '')} className={`min-h-0 flex-1 p-3 ${view === 'workflows' || view === 'new' || (view === 'board' && !narrow) ? 'overflow-hidden' : 'overflow-auto'}`}>
      <Problem onRetry={error ? load : undefined}>{error || problem}</Problem>
      {data && !data.ready && <Problem>Workflows run on Prefect, which reaches Homebot through the ask endpoint. Set ASK_BIND and ASK_KEY for the agent service (see the guide). You can still plan on the board.</Problem>}
      {!data && !error && <BoardShape/>}
      {data && view === 'board' && nothing && <Empty className="tickets-filtered border"><EmptyHeader><EmptyTitle className="wrap-anywhere">No tickets match “{query}”</EmptyTitle>{project && <EmptyDescription>Only {here.find((p) => p.id === project)?.label} is searched.</EmptyDescription>}</EmptyHeader><EmptyContent><Button variant="outline" onClick={() => setQuery('')}>Clear filter</Button></EmptyContent></Empty>}
      {data && view === 'board' && !nothing && (data.tasks.some((t) => t.scope === scope) ? <Columns stage={board.columns.some(c => c.id === stage) ? stage : ''} board={board} tickets={tickets} narrow={narrow} place={place} onOpen={openTicket} onMove={move}/>
        : <Empty className="tickets-empty border"><EmptyHeader><EmptyMedia variant="icon"><SquareKanban/></EmptyMedia><EmptyTitle>No tickets yet</EmptyTitle><EmptyDescription>Say what you want and start it. The AI plans it, asks what it needs to know, builds and reviews it, and opens a pull request.</EmptyDescription></EmptyHeader><EmptyContent>{noWork && <p className="text-sm text-muted-foreground">{noWork}</p>}<Button disabled={!!noWork} onClick={() => setView('new')}><Plus data-icon="inline-start"/>New ticket</Button></EmptyContent></Empty>)}
      {data && !loaded && (view === 'new' || view === 'pipelines') && <Rows n={3} className="h-20"/>}
      {data && loaded && view === 'new' && <NewTicket key={scope} board={board} workflows={workflows} projects={here} tickets={data.tasks} initial={project ? { project } : {}} narrow={narrow} drawChat={drawChat} refresh={refresh} onDone={(t) => { load(); openTicket(t.id, { replace: true }); }} onCancel={onBoard}/>}
      {data && view === 'workflows' && <WorkflowEditor key={scope} scope={scope} workflows={workflows} board={board} narrow={narrow} onSaved={setData} drawChat={drawChat} refresh={refresh}/>}
      {data && loaded && view === 'pipelines' && <Pipelines key={project} projects={projects} initial={project} run={run} onOpen={openTicket}/>}
      {data && view === 'settings' && <Settings key={scope} scope={scope} board={board} workflows={workflows} onSaved={(d) => { setData(d); onBoard(); }}/>}
      {data && view === 'ticket' && <TicketDetail key={ticket} id={ticket} board={board} workflows={workflows} projects={projects} tickets={data.tasks} onOpen={openTicket} onSession={onSession} onAnswer={onAnswer} onChanged={() => load()}/>}
    </div>
  </section>;
}
