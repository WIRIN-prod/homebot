'use client';

// The phone's first screen: favourite and live projects on top, the 3 used last, the rest folded. A tap pushes the project's screen.
import { useState } from 'react';
import { ChevronRight, Plus, Search, Star } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import StatusDot from '../status-dot';
import { terminalState } from '../sessions';
import { useChats } from '../projects';
import Inbox from '../inbox';
import { Problem } from '../forms';
import Welcome from '../welcome';
import { keptScroll } from '../../../lib/keep';
import { overviewGroups } from '../../../lib/overview';
import { groupProjects, loadSeen, unseen } from '../../../lib/seen';

export { groupProjects };

// terminals count as sessions of their project: one waiting lifts it the same way
export const asSessions = (terminals) => terminals.map((t) => {
  const { group } = terminalState(t);
  return { id: `term:${t.name}`, project: t.project, state: group === 'needs' ? 'needs' : group === 'working' ? 'working' : 'idle', updated: (t.activity || 0) * 1000 };
});

function Row({ id, label, fav, sessions, seen, now, onOpen }) {
  const waiting = sessions.filter((s) => s.state === 'needs').length;
  const state = waiting ? 'asking' : sessions.some((s) => s.state === 'working') ? 'running' : sessions.some((s) => unseen(s, seen, now)) ? 'finished' : '';
  const said = { asking: 'needs you', running: 'working', finished: 'finished' }[state];
  return <li><button type="button" data-project={id} onClick={() => onOpen(id)}
    className="project-row flex h-11 w-full items-center gap-3 px-4 text-left text-sm hover:bg-accent active:bg-accent">
    <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
    {fav && <Star className="size-3.5 shrink-0 fill-current text-muted-foreground" aria-label="Favourite"/>}
    {state && <StatusDot state={state} role="img" aria-label={said}/>}
    {waiting > 0 && <span className="text-xs font-semibold text-warning">{waiting}</span>}
    <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden/>
  </button></li>;
}

const Label = ({ children, ...props }) => <h2 className="px-4 pt-4 pb-1.5 text-xs font-semibold text-muted-foreground" {...props}>{children}</h2>;

// workspace: useWorkspace(); terminals: tmux sessions; onOpen(projectId), 'none' for chats in no project
export default function ProjectsTab({ workspace, terminals, onOpen, onSearch, onAdd, onAccount, onNewChat, onAnswer, onOpenChat, onEditChat, past }) {
  const { projects, loaded, error } = workspace;
  const { chats } = useChats(workspace.sessions.map((s) => s.chat).filter(Boolean));
  const [open, setOpen] = useState(false);
  const sessions = [...workspace.sessions, ...asSessions(terminals)];
  const seen = loadSeen(), now = Date.now(); // read each render: opening a chat writes it, and the 3s poll redraws
  const { top, recent, rest, hidden, other } = groupProjects(projects, sessions, seen, now);
  const of = (id) => sessions.filter((s) => s.project === id);
  const row = (p) => <Row key={p.id} id={p.id} label={p.label} fav={p.fav} sessions={of(p.id)} seen={seen} now={now} onOpen={onOpen}/>;
  const connected = loaded && !error;
  // the chats that wait or work, whatever their project; everything else that does is on Home
  const live = overviewGroups({ sessions: workspace.sessions }, () => 'quiet', { seen, now }).filter((g) => g.key === 'needs' || g.key === 'working');
  const others = !rest.length ? 'Hidden' : top.length + recent.length ? 'Other projects' : 'All projects';
  return <div className="flex min-h-0 flex-1 flex-col">
    <header className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
      <StatusDot state={connected ? 'finished' : 'failed'} role="status" aria-label={connected ? 'Connected' : 'Offline'}/>
      <h1 className="min-w-0 flex-1 truncate text-base font-bold">Chats</h1>
      <Button size="sm" onClick={() => onNewChat()}>New chat</Button>
      <Button variant="ghost" size="icon-sm" onClick={onSearch} aria-label="Search"><Search/></Button>
      <Button variant="ghost" size="icon-sm" onClick={onAdd} aria-label="Add project"><Plus/></Button>
    </header>
    <div ref={keptScroll('tab:Projects')} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-2">
      <Problem className="m-2 w-auto" onRetry={workspace.refresh}>{error}</Problem>
      {loaded && chats && !chats.length && !workspace.sessions.length && <div className="m-3"><Welcome onAccount={onAccount} onNewChat={onNewChat}/></div>}
      {!loaded && !error && <div className="flex flex-col gap-2 p-4"><Skeleton className="h-8"/><Skeleton className="h-8"/><Skeleton className="h-8"/></div>}
      <Inbox projects={projects} groups={live} now={now} onAnswer={onAnswer} onOpenChat={onOpenChat} onEditChat={onEditChat}/>
      {live.length > 0 && top.length + other.length > 0 && <Label>Projects</Label>}
      {(top.length > 0 || other.length > 0) && <ul className="stagger" role="group" aria-label="Active">
        {top.map(row)}
        {other.length > 0 && <Row id="none" label="Other chats" sessions={other} seen={seen} now={now} onOpen={onOpen}/>}
      </ul>}
      {recent.length > 0 && <><Label>Recent</Label><ul className="stagger" role="group" aria-label="Recent">{recent.map(row)}</ul></>}
      {rest.length + hidden.length > 0 && <>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-11 w-full items-center gap-2 px-4 text-left text-sm text-muted-foreground hover:bg-accent">
          <span className="flex-1">{others} ({rest.length + hidden.length})</span><ChevronRight className={cn('size-4', open && 'rotate-90')} aria-hidden/>
        </button>
        {open && <>
          {rest.length > 0 && <ul role="group" aria-label={others}>{rest.map(row)}</ul>}
          {hidden.length > 0 && <>{rest.length > 0 && <Label>Hidden</Label>}<ul role="group" aria-label="Hidden" className="opacity-60">{hidden.map(row)}</ul></>}
        </>}
      </>}
      {loaded && !projects.length && !other.length && <p className="p-4 text-sm text-muted-foreground">No projects yet. Tap + to add one.</p>}
      {past}
    </div>
  </div>;
}
