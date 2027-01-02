'use client';

// The Chats list and its past chats, and the dialogs for sessions and projects (a project is a folder you browse and start sessions in).
import { said } from '@/lib/said';
import { alike } from '@/lib/title';
import { DAY } from '@/lib/seen';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlarmClock, ArrowDown, ArrowUp, Asterisk, Bell, Braces, Brain, CalendarClock, CheckCheck, ChevronRight, Code2, Eye, EyeOff, MessageCircle, Pin, PinOff, Folder, FolderGit2, FolderPlus, MoreHorizontal, Pencil, Plus, SquareTerminal, Star } from 'lucide-react';
import { cn } from 'cn';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton } from '@/components/ui/sidebar';
import { same } from '../../lib/same';
import SessionRow, { WaitingRow } from './session-row';
import { Problem, ProjectSelect, useLast } from './forms';
import { agentApi, ago, isClutter, newProject, projectFor, PROVIDERS, relOf, shownProjects, risky } from '../../lib/chat';
import { hostPath } from '../../lib/terminal/api';
import { SessionList, terminalState } from './sessions';
import { wantsHiddenUpdates } from './agents';
import { setMe } from './me';
import { useWhy } from './me';
import Worktrees from './worktrees';

export function useWorkspace() {
  const [state, setState] = useState({ projects: [], sessions: [], steps: [], tickets: [], notices: [], loaded: false, error: '' });
  const refresh = useCallback(async () => {
    try { const next = { steps: [], tickets: [], notices: [], ...(await agentApi('workspace')), loaded: true, error: '' }; setMe(next.me); setState((old) => same(old, next)); }
    catch (e) { setState((old) => same(old, { ...old, error: e.message })); }
  }, []);
  useEffect(() => {
    refresh();
    const timer = setInterval(() => { if (!document.hidden || wantsHiddenUpdates()) refresh(); }, 3000);
    return () => clearInterval(timer);
  }, [refresh]);
  const all = useMemo(() => [...state.sessions, ...state.steps], [state.sessions, state.steps]); // steps: the chats of tickets, reached from the board
  return { ...state, all, refresh };
}

const folderName = (p) => p.split('/').filter(Boolean).pop() || '/';

export const AGENT_ICON = { claude: Asterisk, codex: Code2, opencode: Braces };
const TONES = { claude: 'text-claude!', codex: 'text-codex!', opencode: 'text-opencode!' };

// what a waiting agent is asking, in words
function wants(ask, who) {
  if (!ask) return `${who} needs you`;
  if (ask.kind === 'question') return `${who} has a question`;
  if (ask.title === 'Allow Bash?' || ask.title === 'Run this command?') return `${who} wants to run a command`;
  if (ask.title === 'Change these files?') return `${who} wants to change files`;
  const tool = /^Allow (.+)\?$/.exec(ask.title)?.[1];
  return tool ? `${who} wants to use ${tool}` : `${who} asks: ${ask.title}`;
}

// projects: to name the one it would happen in
export function Waiting({ session: s, projects = [], onOpen, onEdit, onAnswer }) {
  const [sent, setSent] = useState('');
  const { ask } = s;
  const answerable = ask?.kind === 'permission' && !ask.long;
  const answer = async (decision) => {
    setSent(ask.id);
    if (!await onAnswer(s, ask.id, decision)) setSent('');
  };
  return <WaitingRow className="chat-row" name={s.name} title={s.cwd} icon={AGENT_ICON[s.provider]} tone={TONES[s.provider]} onOpen={() => onOpen(s.id)}
    onRename={s.ticket || s.readOnly ? undefined : () => onEdit({ type: 'edit', session: s })} onClose={() => onEdit({ type: 'close', session: s })}
    says={<><span className="sr-only">needs you: </span>{wants(ask, PROVIDERS[s.provider])}</>}
    place={projects.find((p) => p.id === s.project)?.label || folderName(s.cwd)}
    command={ask?.kind === 'question' ? s.line : ask?.detail} review={risky(ask?.detail)}
    allow={answerable && <Button size="xs" disabled={sent === ask.id} onClick={() => answer('allow')}>{ask.yes || 'Allow'}</Button>}>
    {answerable && <Button size="xs" variant="ghost" disabled={sent === ask.id} onClick={() => answer('deny')}>{ask.no || 'Deny'}</Button>}
  </WaitingRow>;
}

// unread: given for the rows of the Finished list, which are bold until opened
// beside: every chat of the list, when these rows are only some of it
export function ChatRows({ sessions, beside = sessions, active, now, unread, onOpen, onEdit, onFlag }) {
  const flags = (s) => onFlag && <>
    <DropdownMenuItem onClick={() => onFlag(s, { pinned: !s.pinned }, s.pinned ? 'Unpinned' : 'Pinned')}>{s.pinned ? <PinOff/> : <Pin/>}{s.pinned ? 'Unpin' : 'Pin to top'}</DropdownMenuItem>
    <DropdownMenuItem onClick={() => onFlag(s, { settled: !s.settled, snooze: 0 }, s.settled ? 'Brought back' : 'Settled')}><CheckCheck/>{s.settled ? 'Bring back' : 'Settle'}</DropdownMenuItem>
    <DropdownMenuItem onClick={() => onFlag(s, { snooze: s.snooze > now ? 0 : now + 3_600_000 }, s.snooze > now ? 'Woken' : 'Snoozed for an hour')}><AlarmClock/>{s.snooze > now ? 'Wake now' : 'Snooze 1 hour'}</DropdownMenuItem>
  </>;
  const twins = alike(beside.map((s) => s.name));
  const finished = (s) => s.state === 'done' || unread !== undefined;
  return sessions.map((s) => <SessionRow key={s.id} className="chat-row" name={s.name} long={twins.has(s.name)} warn={finished(s) && s.failed > 0} title={s.cwd} active={active === s.id} icon={AGENT_ICON[s.provider]} tone={TONES[s.provider]} pinned={s.pinned} extra={flags(s)}
    bold={unread} state={s.state === 'working' ? 'running' : finished(s) ? 'finished' : ''} says={`${PROVIDERS[s.provider]} ${s.state === 'working' ? 'working' : finished(s) ? 'done' : 'idle'}:`} time={ago(s.updated, now)}
    onOpen={() => onOpen(s.id)} onRename={s.ticket || s.readOnly ? undefined : () => onEdit({ type: 'edit', session: s })} onClose={() => onEdit({ type: 'close', session: s })}>
    {finished(s) && s.failed > 0 && <span className="text-warning">Finished · {s.failed} {s.failed === 1 ? 'step' : 'steps'} failed · </span>}
    {s.resume ? `Paused until ${new Date(s.resume.at).toLocaleString(undefined, { ...(s.resume.at - now > DAY / 2 ? { weekday: 'short' } : {}), hour: 'numeric', minute: '2-digit' })}` : s.line || (s.state === 'working' ? 'Working' : PROVIDERS[s.provider])}
  </SessionRow>);
}

function Group({ label, children, className }) {
  return <SidebarGroup className="px-0 py-0.5">
    <SidebarGroupLabel className="h-8 rounded-none px-3.5 text-xs font-semibold">{label}</SidebarGroupLabel>
    <SidebarGroupContent><SidebarMenu className={className}>{children}</SidebarMenu></SidebarGroupContent>
  </SidebarGroup>;
}

// every conversation there has been, so the closed ones can sit under their project
export function useChats(openChats) {
  const [got, setGot] = useState({ chats: null, error: '' });
  const key = openChats.join(' '); // asked again at once when a session opens or closes
  useEffect(() => {
    const load = () => agentApi('chats').then((d) => setGot((old) => same(old, { chats: d.chats, error: d.errors.join('. ') })), (e) => setGot((old) => same(old, { ...old, error: e.message })));
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, 15000);
    return () => clearInterval(timer);
  }, [key]);
  return got;
}

// favourite, move, hide: what you do to a project from its list
export function ProjectMenu({ project, onArrange, onEdit, onMemory, onLater }) {
  const [trees, setTrees] = useState(false);
  const noFiles = useWhy('files');
  return <><DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs"/>} aria-label={`Options for ${project.label}`}><MoreHorizontal/></DropdownMenuTrigger>
    <DropdownMenuContent className="w-52">
      <DropdownMenuGroup>
        <DropdownMenuItem onClick={() => onArrange(project.id, 'fav')}><Star/>{project.fav ? 'Remove favourite' : 'Favourite'}</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onArrange(project.id, 'up')}><ArrowUp/>Move up</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onArrange(project.id, 'down')}><ArrowDown/>Move down</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onArrange(project.id, 'hide')}>{project.hidden ? <Eye/> : <EyeOff/>}{project.hidden ? 'Show again' : 'Hide'}</DropdownMenuItem>
        {onLater && <DropdownMenuItem onClick={onLater}><CalendarClock/>Schedule a message</DropdownMenuItem>}
        {onMemory && project.cwd && <DropdownMenuItem onClick={() => onMemory(project.cwd)}><Brain/>Memory</DropdownMenuItem>}
        {project.cwd && !noFiles && <DropdownMenuItem onClick={() => setTrees(true)}><FolderGit2/>Worktrees</DropdownMenuItem>}
        {onEdit && <DropdownMenuItem onClick={() => onEdit({ project })}><Pencil/>Edit project…</DropdownMenuItem>}
      </DropdownMenuGroup>
    </DropdownMenuContent>
  </DropdownMenu>
  <Worktrees project={project} open={trees} onClose={() => setTrees(false)}/></>;
}

const stored = (key) => { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; } };

// sessions under their projects, open and closed; what is waiting for you is on top
export function ChatList({ workspace, terminals, notify, activeChat, activeTerm, folder, onFolder, onStart, onTerminal, onOpenChat, onEditChat, onOpenTerm, onGo, onEditTerm, onEditProject, onMemory, onArrange, onFlag, onAnswer }) {
  const noTerminal = useWhy('terminal');
  const { projects, loaded, error } = workspace;
  const sessions = workspace.sessions.filter((s) => !s.side); // side chats live in their own sheet
  const [folded, setFolded] = useState({}); // what you chose; otherwise a project with something open is open
  const [showHidden, setShowHidden] = useState(false);
  const [byStatus, setByStatus] = useState(false);
  const [showParked, setShowParked] = useState(false);
  useEffect(() => { setFolded(stored('homebot-projects-open')); try { setByStatus(localStorage.getItem('homebot-list-view') === 'status'); } catch {} }, []);
  const pick = (status) => { setByStatus(status); try { localStorage.setItem('homebot-list-view', status ? 'status' : 'projects'); } catch {} };
  const setOpen = (id, open) => setFolded((old) => {
    const next = { ...old, [id]: open };
    try { localStorage.setItem('homebot-projects-open', JSON.stringify(next)); } catch {}
    return next;
  });
  const [now, setNow] = useState(Date.now); // "2m" has to move on even when nothing else does
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(timer); }, []);

  const parked = (s) => s.settled || s.snooze > now; // out of the way until you bring it back or the snooze ends
  const pinnedFirst = (list) => [...list].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  const known = new Set(projects.map((p) => p.id));
  const home = (id) => (known.has(id) ? id : 'none');
  const waiting = { chats: sessions.filter((s) => s.state === 'needs'), shells: terminals.sessions.filter((s) => terminalState(s).group === 'needs') };
  const inside = (id) => ({
    chats: pinnedFirst(sessions.filter((s) => s.state !== 'needs' && !parked(s) && home(s.project) === id)),
    shells: terminals.sessions.filter((s) => terminalState(s).group !== 'needs' && home(s.project) === id),
  });
  const shells = (list) => <SessionList sessions={list} active={activeTerm} onOpen={onOpenTerm} onGo={onGo}
    onRename={(s) => onEditTerm({ type: 'rename', name: s.name, project: s.project })} onClose={(s) => onEditTerm({ type: 'close', name: s.name })}/>;

  const group = (p) => {
    const mine = inside(p.id);
    const empty = !mine.chats.length && !mine.shells.length;
    if (p.id === 'none' && empty) return null;
    const here = !!p.cwd && p.cwd === folder;
    const open = folded[p.id] ?? (mine.chats.length + mine.shells.length > 0 || here);
    return <SidebarMenuItem key={p.id} className={cn('project', p.hidden && 'opacity-60')} data-project={p.id}>
      <div className={cn('relative flex items-center gap-1 pr-2', here && 'bg-sidebar-accent before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-[image:var(--accent-gradient)]')}>
        <Button variant="ghost" size="icon-xs" className="ml-1" onClick={() => setOpen(p.id, !open)} aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${p.label}`}><ChevronRight className={cn(open && 'rotate-90')}/></Button>
        <SidebarMenuButton className="project-name min-w-0 flex-1 rounded-none pl-1 font-semibold before:hidden data-active:bg-transparent" isActive={here} onClick={() => { if (!p.cwd) return setOpen(p.id, !open); setOpen(p.id, true); onFolder(p.cwd); }} title={p.cwd || p.label}><span>{p.label}</span>{p.fav && <Star className="fav-star shrink-0 fill-current" aria-label="Favourite"/>}</SidebarMenuButton>
        {p.id !== 'none' && <>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs"/>} aria-label={`New in ${p.label}`}><Plus/></DropdownMenuTrigger>
            <DropdownMenuContent className="w-40">
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={() => onStart('', p)}><MessageCircle/>New chat</DropdownMenuItem>
                <DropdownMenuItem onClick={() => onTerminal(p)}><SquareTerminal/>Terminal</DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <ProjectMenu project={p} onArrange={onArrange} onEdit={onEditProject} onMemory={onMemory}/>
        </>}
      </div>
      {open && <SidebarMenu className="pl-3">
        <ChatRows sessions={mine.chats} active={activeChat} now={now} onOpen={onOpenChat} onEdit={onEditChat} onFlag={onFlag}/>
        {shells(mine.shells)}
        {empty && <li className="px-4 py-1 text-xs text-muted-foreground">No sessions yet.</li>}
      </SidebarMenu>}
    </SidebarMenuItem>;
  };

  return <>
    <Problem className="mx-2.5 w-auto" onRetry={workspace.refresh}>{error}</Problem>
    {!noTerminal && terminals.error && <Alert role="status" className="mx-2.5 w-auto"><AlertDescription>{terminals.error}</AlertDescription></Alert>}
    {!loaded && !error && <SidebarMenu><SidebarMenuSkeleton/><SidebarMenuSkeleton/></SidebarMenu>}
    {waiting.chats.length + waiting.shells.length > 0 && <Group label="Waiting for you">
      {waiting.chats.map((s) => <Waiting key={s.id} session={s} projects={projects} onOpen={onOpenChat} onEdit={onEditChat} onAnswer={onAnswer}/>)}
      {shells(waiting.shells)}
    </Group>}
    {notify.canAllow && <Button variant="ghost" size="xs" className="mx-2.5 w-fit text-muted-foreground" onClick={notify.allow}><Bell data-icon="inline-start"/>Also notify me outside this tab</Button>}
    <div className="mx-2.5 flex gap-1" role="group" aria-label="Group chats by">
      <Button variant={byStatus ? 'ghost' : 'secondary'} size="xs" aria-pressed={!byStatus} onClick={() => pick(false)}>Projects</Button>
      <Button variant={byStatus ? 'secondary' : 'ghost'} size="xs" aria-pressed={byStatus} onClick={() => pick(true)}>Status</Button>
    </div>
    {byStatus ? <>
      {[['Pinned', (s) => s.pinned], ['Working', (s) => !s.pinned && s.state === 'working'], ['Active', (s) => !s.pinned && s.state !== 'working']].map(([label, test]) => {
        const list = sessions.filter((s) => s.state !== 'needs' && !parked(s) && test(s)).sort((a, b) => b.updated - a.updated);
        return list.length > 0 && <Group key={label} label={label} className="status-group"><ChatRows sessions={list} active={activeChat} now={now} onOpen={onOpenChat} onEdit={onEditChat} onFlag={onFlag}/></Group>;
      })}
      {terminals.sessions.some((t) => terminalState(t).group !== 'needs') && <Group label="Terminals">{shells(terminals.sessions.filter((t) => terminalState(t).group !== 'needs'))}</Group>}
    </> : <Group label="Projects" className="gap-1">
      {shownProjects(projects, showHidden).map(group)}
      {group({ id: 'none', label: 'No project', cwd: '' })}
      {projects.some((p) => p.hidden) && <SidebarMenuItem><SidebarMenuButton className="show-hidden rounded-none pl-3.5 text-xs text-muted-foreground" aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}><EyeOff/><span>{showHidden ? 'Hide hidden projects' : `Show ${projects.filter((p) => p.hidden).length} hidden`}</span></SidebarMenuButton></SidebarMenuItem>}
    </Group>}
    <SidebarMenu>
      <SidebarMenuItem><SidebarMenuButton className="rounded-none pl-3.5 text-muted-foreground" onClick={() => onEditProject({ cwd: folder })}><FolderPlus/><span>New project</span></SidebarMenuButton></SidebarMenuItem>
    </SidebarMenu>
    {sessions.some(parked) && <Group label={`Settled and snoozed (${sessions.filter(parked).length})`}>
      <SidebarMenuItem><SidebarMenuButton className="show-parked rounded-none pl-3.5 text-xs text-muted-foreground" aria-expanded={showParked} onClick={() => setShowParked(!showParked)}><span>{showParked ? 'Hide them' : 'Show them'}</span></SidebarMenuButton></SidebarMenuItem>
      {showParked && <ChatRows sessions={sessions.filter(parked).sort((a, b) => b.updated - a.updated)} active={activeChat} now={now} onOpen={onOpenChat} onEdit={onEditChat} onFlag={onFlag}/>}
    </Group>}
  </>;
}

// The folding section at the end of the chats. `reveal` changes when a past chat or the old History address is on show: it opens then.
export function PastSection({ reveal, ...props }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => { try { if (localStorage.getItem('homebot-past') === '1') setOpen(true); } catch {} }, []);
  useEffect(() => { if (reveal) setOpen(true); }, [reveal]);
  const flip = (next) => { setOpen(next); try { localStorage.setItem('homebot-past', next ? '1' : '0'); } catch {} };
  // once the rows are there, bring the marked one (or the section) into view
  const loaded = useCallback(() => { if (reveal) (box.current?.querySelector('[data-active]') || box.current)?.scrollIntoView({ block: 'nearest' }); }, [reveal]);
  return <Collapsible ref={box} open={open} onOpenChange={flip} className="past-chats">
    <SidebarGroup className="px-0 py-0.5">
      <SidebarGroupLabel render={<CollapsibleTrigger/>} className="group/past h-11 cursor-pointer gap-2 rounded-none px-3.5 text-xs font-semibold md:h-8"><span className="flex-1 text-left">Past chats</span><ChevronRight className="group-data-panel-open/past:rotate-90"/></SidebarGroupLabel>
      <CollapsibleContent><PastChats {...props} onLoaded={loaded}/></CollapsibleContent>
    </SidebarGroup>
  </Collapsible>;
}

function PastChats({ openChats, projects, active, find, onOpen, onLoaded }) {
  const [everything, setEverything] = useState(false);
  const [chats, setChats] = useState(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { if (find) setFilter(find.find); }, [find]);
  useEffect(() => {
    const load = () => agentApi('chats').then((d) => { setChats((old) => same(old, d.chats)); setError(d.errors.join('. ')); }, (e) => setError(e.message));
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, 15000);
    return () => clearInterval(timer);
  }, [attempt]);
  const ready = !!chats;
  useEffect(() => { if (ready) onLoaded(); }, [ready, onLoaded]);
  const want = filter.trim().toLowerCase();
  const closed = (chats || []).filter((c) => !openChats.has(c.id));
  const hidden = closed.filter((c) => isClutter(c, projects)).length;
  const [found, setFound] = useState(null); // what was said, matching the box: null while asking
  const words = filter.trim();
  useEffect(() => {
    setFound(null);
    if (words.length < 3) return;
    let stale = false;
    const timer = setTimeout(() => agentApi(`chats/search?q=${encodeURIComponent(words)}`).then((d) => { if (!stale) setFound({ words, chats: d.chats }); }, (e) => { if (!stale) setFound({ words, error: e.message }); }), 300);
    return () => { stale = true; clearTimeout(timer); };
  }, [words]);
  const list = closed.filter((c) => (everything || c.id === active || !isClutter(c, projects)) && (!want || `${c.title} ${c.cwd} ${PROVIDERS[c.provider]}`.toLowerCase().includes(want)));
  const rows = list.slice(0, 40);
  const marked = !want && list.slice(40).find((c) => c.id === active); // the one on show has its row however old it is
  if (marked) rows.push(marked);
  return <SidebarGroup className="gap-1 px-0">
    <div className="px-2.5"><Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a past chat or what was said…" aria-label="Find a past chat"/></div>
    {hidden > 0 && <label className="show-clutter flex items-center gap-2 px-3.5 py-1 text-xs text-muted-foreground"><Switch size="sm" checked={everything} onCheckedChange={setEverything}/>Show {hidden} test and cron chats</label>}
    <Problem className="mx-2.5 w-auto" onRetry={() => setAttempt((n) => n + 1)}>{error}</Problem>
    <SidebarMenu>
      {!chats && !error && <><SidebarMenuSkeleton/><SidebarMenuSkeleton/></>}
      {rows.map((c) => { const Icon = AGENT_ICON[c.provider]; return <SidebarMenuItem key={c.id}>
        <SidebarMenuButton className="past-row h-auto items-start gap-3 rounded-none px-3.5 py-2" isActive={active === c.id} onClick={() => onOpen(c.id)} title={c.cwd}>
          <Icon className={cn('mt-0.5', TONES[c.provider])} aria-label={PROVIDERS[c.provider]}/>
          <div className="min-w-0"><div className="truncate font-semibold">{c.title}</div><div className="truncate text-xs text-muted-foreground">{folderName(c.cwd)}</div></div>
        </SidebarMenuButton>
      </SidebarMenuItem>; })}
    </SidebarMenu>
    {words.length >= 3 && <SidebarGroup className="in-chats gap-1 px-0 pt-2">
      <p className="px-3.5 text-xs font-semibold text-muted-foreground">In conversations</p>
      {found?.words !== words && <SidebarMenuSkeleton/>}
      {found?.words === words && found.error && <p className="px-3.5 text-xs text-muted-foreground">{found.error}</p>}
      {found?.words === words && found.chats?.length === 0 && <p className="px-3.5 text-sm text-muted-foreground">Nothing said matches.</p>}
      <SidebarMenu>
        {found?.words === words && found.chats?.map((c) => { const Icon = AGENT_ICON[c.provider]; return <SidebarMenuItem key={c.id}>
          <SidebarMenuButton className="found-row h-auto items-start gap-3 rounded-none px-3.5 py-2" isActive={active === c.id} onClick={() => onOpen(c.id)} title={c.cwd}>
            <Icon className={cn('mt-0.5', TONES[c.provider])} aria-label={PROVIDERS[c.provider]}/>
            <div className="min-w-0"><div className="truncate font-semibold">{c.title}</div><div className="line-clamp-2 text-xs text-muted-foreground wrap-anywhere">{c.snippet}</div></div>
          </SidebarMenuButton>
        </SidebarMenuItem>; })}
      </SidebarMenu>
    </SidebarGroup>}
    {chats && !error && !list.length && <p className="px-3.5 text-sm text-muted-foreground">{want ? 'No past chat matches' : 'No past chats'}</p>}
    {list.length > rows.length && <p className="px-3.5 text-xs text-muted-foreground">{list.length - rows.length} more. Type to narrow them down.</p>}
  </SidebarGroup>;
}

// dialog: { type: 'edit' | 'close', session } | null
export function ChatDialog({ dialog, projects, onDone }) {
  const shown = useLast(dialog);
  const [name, setName] = useState('');
  const [project, setProject] = useState('');
  const [shared, setShared] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (dialog) { setName(dialog.session.name); setProject(dialog.session.project); setShared(!!dialog.session.shared); setError(''); } }, [dialog]);
  const closing = shown?.type === 'close';
  async function submit(e) {
    e?.preventDefault();
    try {
      await agentApi(`sessions/${dialog.session.id}${closing ? '/close' : ''}`, closing ? {} : { name, project, ...(dialog.session.canShare && project === dialog.session.project ? { shared } : {}) });
      onDone({ closed: closing ? dialog.session.id : '' });
    } catch (err) { setError(err.message); }
  }
  const cancel = (open) => { if (!open) onDone(null); };
  if (closing) return <AlertDialog open={!!dialog} onOpenChange={cancel}>
    <AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle className="wrap-anywhere">Close {shown.session.name}?</AlertDialogTitle><AlertDialogDescription>Its agent stops. The conversation stays in Past chats.</AlertDialogDescription></AlertDialogHeader>
      <Problem>{error}</Problem>
      <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><Button variant="destructive" onClick={submit}>Close session</Button></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
  return <Dialog open={!!dialog} onOpenChange={cancel}>
    <DialogContent>
      <DialogHeader><DialogTitle>Rename session</DialogTitle></DialogHeader>
      <form onSubmit={submit}>
        <FieldGroup>
          <Field><FieldLabel htmlFor="chat-name">Name</FieldLabel><Input id="chat-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoFocus/></Field>
          <Field><FieldLabel htmlFor="chat-project">Project</FieldLabel><ProjectSelect id="chat-project" value={project} onChange={setProject} projects={projects}/></Field>
          {shown?.session.canShare && project === shown.session.project && <Field orientation="horizontal"><FieldLabel htmlFor="chat-shared">Share with the team, to read</FieldLabel><Switch id="chat-shared" checked={shared} onCheckedChange={setShared}/></Field>}
          <Problem>{error}</Problem>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onDone(null)}>Cancel</Button><Button type="submit">Save</Button></DialogFooter>
        </FieldGroup>
      </form>
    </DialogContent>
  </Dialog>;
}

function FolderBrowser({ hostRoot, folder, onPick }) {
  const rel = relOf(hostRoot, folder.trim() || hostRoot);
  const [entries, setEntries] = useState([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (rel === null) { setEntries([]); setError('Outside the library. You can still use a full path.'); return; }
    let stale = false;
    const timer = setTimeout(async () => {
      const r = await fetch(`/api/files?path=${encodeURIComponent(rel)}`, { cache: 'no-store' });
      const data = await r.json().catch(() => ({}));
      if (stale) return;
      setEntries((data.entries || []).filter((x) => x.kind === 'folder')); setError(r.ok ? '' : said(data, 'Could not open this folder.'));
    }, 150);
    return () => { stale = true; clearTimeout(timer); };
  }, [rel]);
  const row = (key, label, Icon, to) => <Button key={key} type="button" variant="ghost" size="sm" className="justify-start" onClick={() => onPick(to)}><Icon data-icon="inline-start"/><span className="truncate">{label}</span></Button>;
  return <ScrollArea className="h-44 rounded-lg border">
    <div className="flex flex-col p-1" role="group" aria-label="Folders">
      {rel ? row('..', 'Up', ArrowUp, hostPath(hostRoot, rel.split('/').slice(0, -1).join('/'))) : null}
      {entries.map((x) => row(x.path, x.name, Folder, hostPath(hostRoot, x.path)))}
      {error ? <p className="p-2 text-sm text-muted-foreground">{error}</p> : !entries.length && <p className="p-2 text-sm text-muted-foreground">No folders inside.</p>}
    </div>
  </ScrollArea>;
}

// dialog: { cwd } for a new one, { project } to change one, or null
export function ProjectDialog({ dialog, projects, hostRoot, onDone }) {
  const why = useWhy('chat');
  const [name, setName] = useState('');
  const [cwd, setCwd] = useState('');
  const [typed, setTyped] = useState(false);
  const [app, setApp] = useState('');
  const [build, setBuild] = useState('');
  const [test, setTest] = useState('');
  const [copy, setCopy] = useState('');
  const [setup, setSetup] = useState('');
  const [team, setTeam] = useState('');
  const [teams, setTeams] = useState([]);
  const [sure, setSure] = useState(false);
  const [error, setError] = useState('');
  const shown = useLast(dialog);
  const editing = shown?.project;
  useEffect(() => {
    if (!dialog) return;
    const start = dialog.project?.cwd ?? dialog.cwd ?? hostRoot;
    setApp(dialog.project?.app || ''); setBuild(dialog.project?.build || ''); setTest(dialog.project?.test || ''); setCopy(dialog.project?.copy || ''); setSetup(dialog.project?.setup || ''); setName(dialog.project?.label || ''); setCwd(start || hostRoot); setTeam(dialog.project?.team || ''); agentApi('teams').then((d) => setTeams(d.teams.filter((t) => !t.archived)), () => setTeams([])); setTyped(!!dialog.project); setSure(false); setError('');
  }, [dialog, hostRoot]);
  const label = typed ? name : folderName(cwd);
  const who = [{ value: 'none', label: 'Only me' }, ...teams.map((t) => ({ value: t.id, label: t.name }))];
  const owner = teams.length ? { team } : {}; // with no team to choose, it stays as it is
  async function save(list, result) {
    try { await agentApi('projects', { projects: list }); onDone(result); } catch (err) { setError(err.message); }
  }
  function submit(e) {
    e.preventDefault();
    const folder = cwd.trim().replace(/(.)\/+$/, '$1');
    if (editing) return save(projects.map((p) => (p.id === editing.id ? { ...p, label, cwd: folder, app: app.trim(), build: build.trim(), test: test.trim(), copy: copy.trim(), setup: setup.trim(), ...owner } : p)), {});
    const made = { ...newProject(projects, label, folder), app: app.trim(), build: build.trim(), test: test.trim(), copy: copy.trim(), setup: setup.trim(), ...owner };
    return save([...projects, made], { made });
  }
  const at = editing ? projects.findIndex((p) => p.id === editing.id) : -1;
  const move = (by) => { const list = [...projects]; [list[at], list[at + by]] = [list[at + by], list[at]]; save(list, {}); };
  return <Dialog open={!!dialog} onOpenChange={(open) => { if (!open) onDone(null); }}>
    <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-md">
      <DialogHeader><DialogTitle>{editing ? 'Edit project' : 'New project'}</DialogTitle></DialogHeader>
      <form onSubmit={submit}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="project-folder">Folder</FieldLabel>
            <Input id="project-folder" value={cwd} onChange={(e) => setCwd(e.target.value)} spellCheck={false} required/>
            {dialog && <FolderBrowser hostRoot={hostRoot} folder={cwd} onPick={setCwd}/>}
          </Field>
          <Field><FieldLabel htmlFor="project-name">Name</FieldLabel><Input id="project-name" value={label} onChange={(e) => { setName(e.target.value); setTyped(true); }} maxLength={40} required/></Field>
          {teams.length > 0 && <Field><FieldLabel htmlFor="project-team">Who sees it</FieldLabel>
            <Select value={team || 'none'} onValueChange={(v) => setTeam(v === 'none' ? '' : v)} items={who}>
              <SelectTrigger id="project-team" className="w-full"><SelectValue/></SelectTrigger>
              <SelectContent><SelectGroup>{who.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
            </Select>
          </Field>}
          <Collapsible>
            <CollapsibleTrigger render={<Button type="button" variant="ghost" size="sm" className="-ml-2 [&[data-panel-open]>svg]:rotate-90"/>}><ChevronRight className="transition-transform motion-reduce:transition-none" aria-hidden="true"/>Build and test settings</CollapsibleTrigger>
            <CollapsibleContent><FieldGroup className="pt-3">
              <Field><FieldLabel htmlFor="project-app">Where the app runs</FieldLabel><Input id="project-app" type="url" value={app} onChange={(e) => setApp(e.target.value)} placeholder="https://" spellCheck={false}/></Field>
              <Field><FieldLabel htmlFor="project-build">Where builds are saved</FieldLabel><Input id="project-build" value={build} onChange={(e) => setBuild(e.target.value)} placeholder="dist, or the file itself" spellCheck={false}/></Field>
              <Field><FieldLabel htmlFor="project-test">Test command</FieldLabel><Input id="project-test" value={test} onChange={(e) => setTest(e.target.value)} maxLength={500} placeholder="npm test" spellCheck={false} aria-describedby="project-test-hint"/><FieldDescription id="project-test-hint">Homebot runs it on a ticket’s branch before the pull request.</FieldDescription></Field>
              <Field><FieldLabel htmlFor="project-copy">Files to copy</FieldLabel><Textarea id="project-copy" value={copy} onChange={(e) => setCopy(e.target.value)} maxLength={4000} rows={3} placeholder={'.env'} spellCheck={false} aria-describedby="project-copy-hint"/><FieldDescription id="project-copy-hint">Copied into each new worktree, one path per line, only files git ignores. They may hold secrets, and every agent working in the new folder can read them.</FieldDescription></Field>
              <Field><FieldLabel htmlFor="project-setup">Setup command</FieldLabel><Input id="project-setup" value={setup} onChange={(e) => setSetup(e.target.value)} maxLength={500} placeholder="npm ci" spellCheck={false} aria-describedby="project-setup-hint"/><FieldDescription id="project-setup-hint">Runs once in each new worktree, before any work starts there.</FieldDescription></Field>
            </FieldGroup></CollapsibleContent>
          </Collapsible>
          <Problem>{error || why}</Problem>
          {editing && <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => move(-1)} disabled={at <= 0}>Move up</Button>
            <Button type="button" variant="outline" size="sm" onClick={() => move(1)} disabled={at < 0 || at >= projects.length - 1}>Move down</Button>
            <Button type="button" variant="destructive" size="sm" className="ml-auto" onClick={() => (sure ? save(projects.filter((p) => p.id !== editing.id), {}) : setSure(true))}>{sure ? 'Delete? Its sessions stay open' : 'Delete project'}</Button>
          </div>}
          <DialogFooter><Button type="button" variant="outline" onClick={() => onDone(null)}>Cancel</Button><Button type="submit" disabled={!!why}>{editing ? 'Save' : 'Create project'}</Button></DialogFooter>
        </FieldGroup>
      </form>
    </DialogContent>
  </Dialog>;
}
