'use client';

// The first screen: what needs you, has finished or is running, where each project stands, recent chats and what is left of your plans.
import { useEffect, useState } from 'react';
import { Download, ExternalLink, EyeOff, Folder, Plus, Star } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Progress, ProgressLabel } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton } from '@/components/ui/sidebar';
import { MainFacts, PrLink, PullList, useGit, usePulls } from './git-bar';
import { AGENT_ICON, ChatRows, ProjectMenu, useChats } from './projects';
import Inbox from './inbox';
import { Problem } from './forms';
import Welcome, { FirstProject } from './welcome';
import { terminalState } from './sessions';
import ScheduleDialog, { ScheduleList } from './schedule-dialog';
import UsageHistory from './usage-history';
import { UsageProblem, useUsage, windowsOf } from './usage';
import { agentApi, ago, isClutter, latestByProject, METERED, projectFor, PROVIDERS, relOf, resetsIn, shownProjects } from '../../lib/chat';
import { overviewGroups } from '../../lib/overview';
import { loadSeen } from '../../lib/seen';

// a card with a title row
const Section = ({ title, className, empty, children }) => <section className={cn('flex flex-col rounded-xl border bg-card pb-2 shadow-xs', className)} aria-label={title}>
  <h2 className="flex h-10 items-center px-3.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h2>
  {empty ? <p className="px-3.5 py-1 text-muted-foreground">{empty}</p> : children}
</section>;

// the newest thing said in a chat; asked again when the chat moves on
function useLastSaid(chat) {
  const [got, setGot] = useState(null);
  useEffect(() => {
    if (!chat || chat.byRank) return; // another's: asking would be reading it, and is recorded
    let stale = false;
    agentApi(`chats/${chat.id}/last`).then((d) => { if (!stale) setGot({ id: chat.id, text: d.text }); }, () => {}); // the title stands in
    return () => { stale = true; };
  }, [chat?.id, chat?.updated]);
  return got && got.id === chat?.id ? got.text : '';
}

const size = (bytes) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} kB` : `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`);

// the newest file where the project says its builds land, shared through the file viewer's own download
function useBuild(project) {
  const [got, setGot] = useState(null);
  useEffect(() => {
    if (!project.build) return;
    let stale = false;
    agentApi(`build?project=${encodeURIComponent(project.id)}`).then((d) => { if (!stale) setGot({ id: project.id, build: d.build }); }, () => {});
    return () => { stale = true; };
  }, [project.id, project.build, project.cwd]);
  return got?.id === project.id ? got.build : null;
}

// onFiles(cwd): the project itself, which on a desktop is its folder
function Project({ project, latest, past, now, hostRoot, onStart, onFiles, onOpen, onSay, onLater, onArrange, onReopen }) {
  const build = useBuild(project);
  const buildPath = build && relOf(hostRoot, build.file);
  const { info, error } = useGit(project.cwd);
  const pulls = usePulls(project.cwd, info);
  const said = useLastSaid(latest);
  const [sending, setSending] = useState(false);
  const [showPast, setShowPast] = useState(false);
  const say = async (text) => { setSending(true); await onSay(latest, text); setSending(false); };
  return <SidebarMenuItem className={cn('home-project flex flex-col gap-0.5 pb-1', project.hidden && 'opacity-60')}>
    <div className="flex items-start pr-2">
    <SidebarMenuButton className="h-auto min-w-0 flex-1 items-start gap-2 rounded-none px-3.5 py-0.5" onClick={() => onFiles(project.cwd)} title={`Open ${project.cwd}`}>
      <Folder className="mt-0.5"/>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{project.label}</span>
        <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          {error ? <span className="truncate">{error}</span>
            : info === undefined ? <span>Reading git…</span>
              : !info?.repo ? <span className="truncate">{project.cwd}</span>
                : <><span className="min-w-0 truncate font-mono">{info.branch}</span><span className={cn('shrink-0', info.dirty && 'text-warning')}>{info.dirty ? `${info.dirty} uncommitted` : 'Nothing uncommitted'}</span>
                  {info.ahead > 0 && <span>{info.ahead} ahead of its remote copy</span>}{info.behind > 0 && <span>{info.behind} behind its remote copy</span>}
                  <MainFacts info={info}/></>}
        </span>
      </span>
    </SidebarMenuButton>
    <Button variant="ghost" size="icon-xs" className="mt-0.5" onClick={() => onArrange(project.id, 'fav')} aria-pressed={!!project.fav} aria-label={project.fav ? `Remove ${project.label} from favourites` : `Favourite ${project.label}`}><Star className={cn(project.fav && 'fill-current')}/></Button>
    <ProjectMenu project={project} onArrange={onArrange} onLater={() => onLater({ project: project.id })}/>
    </div>
    {latest && <button type="button" className="last-said flex cursor-pointer items-baseline gap-3 rounded-md pr-3.5 pl-9.5 text-left hover:bg-sidebar-accent focus-visible:shadow-(--glow)" onClick={() => onOpen(latest)} title={`Open “${latest.title}”`}>
      <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{said || latest.title}</span><span className="shrink-0 text-xs text-muted-foreground">{ago(latest.updated, now)}</span>
    </button>}
    <div className="flex flex-wrap items-center gap-1 pr-3.5 pl-9.5">
      {latest && <>
        <Button variant="outline" size="sm" disabled={sending} onClick={() => say('status')} aria-label={`Ask for status: ${project.label}`}>Ask for status</Button>
        <Button variant="outline" size="sm" disabled={sending} onClick={() => say('continue')} aria-label={`Tell it to continue: ${project.label}`}>Tell it to continue</Button>
      </>}
      <Button variant="outline" size="sm" onClick={() => onStart(project.id)} aria-label={`New chat in ${project.label}`}>New chat</Button>
      <Button variant="ghost" size="sm" aria-expanded={showPast} onClick={() => setShowPast(!showPast)} aria-label={`Past chats in ${project.label}`}>Past chats{past.length > 0 && ` (${past.length})`}</Button>
      <Button variant="ghost" size="sm" onClick={() => onFiles(project.cwd)} aria-label={`Files in ${project.label}`}>Files</Button>
      {project.app && <Button variant="ghost" size="sm" className="open-app" nativeButton={false} render={<a href={project.app} target="_blank" rel="noopener noreferrer"/>}>Open app<ExternalLink data-icon="inline-end"/></Button>}
      {buildPath !== null && buildPath !== undefined && <Button variant="ghost" size="sm" className="latest-build" nativeButton={false} title={`${build.file.split('/').pop()}, ${size(build.size)}, ${ago(build.at, now)} ago`}
        render={<a href={`/api/raw?path=${encodeURIComponent(buildPath)}&download=1`} download/>}><Download data-icon="inline-start"/>{build.file.split('/').pop()}</Button>}
      {/* the list has the open ones; this is only Create PR, when this branch is not among them */}
      {info?.repo && pulls !== undefined && !pulls?.some((p) => p.headRefName === info.branch) && <span className="ml-auto text-xs text-muted-foreground"><PrLink info={info} pr={null}/></span>}
    </div>
    <PullList pulls={pulls} className="pr-3.5 pl-9.5"/>
    {showPast && <ul className="past-chats flex flex-col pr-3.5 pl-9.5" aria-label={`Past chats in ${project.label}`}>
      {!past.length && <li className="py-1 text-sm text-muted-foreground">No past chats.</li>}
      {past.slice(0, 20).map((c) => { const Icon = AGENT_ICON[c.provider]; return <li key={c.id} className="past-chat flex items-center gap-2 py-0.5">
        <Icon className="shrink-0 opacity-60" aria-label={PROVIDERS[c.provider]}/>
        <button type="button" className="min-w-0 flex-1 cursor-pointer truncate rounded-md text-left text-sm hover:underline focus-visible:shadow-(--glow)" onClick={() => onReopen(c.id, true)} title="View it">{c.title}</button>
        <span className="shrink-0 text-xs text-muted-foreground">{ago(c.updated, now)}</span>
        <Button variant="outline" size="xs" disabled={!!c.archived || c.readOnly} onClick={() => onReopen(c.id, false)} aria-label={`Restart ${c.title}`} title={c.archived ? 'It was deleted, so it can only be read' : 'Open it as a session again'}>Restart</Button>
      </li>; })}
      {past.length > 20 && <li className="py-1 text-xs text-muted-foreground">{past.length - 20} older ones are under Past chats.</li>}
    </ul>}
  </SidebarMenuItem>;
}

function Usage({ provider, onSignIn }) {
  const { got, now } = useUsage(provider);
  const windows = got ? windowsOf(got, now) : [];
  return <div className="home-usage flex flex-col gap-2">
    <h3 className="text-sm font-semibold">{PROVIDERS[provider]}</h3>
    {!got ? <p className="text-sm text-muted-foreground">Reading…</p>
      : got.error ? <UsageProblem error={got.error} onSignIn={onSignIn}/>
        : !windows.length ? <p className="text-sm text-muted-foreground">This account reports no limits.</p>
          : windows.map((w) => <Progress key={w.label} value={w.left} className={cn('gap-1.5', w.left <= 20 ? '**:data-[slot=progress-indicator]:bg-destructive' : '**:data-[slot=progress-indicator]:bg-sidebar-primary')}>
            <ProgressLabel className="text-xs font-normal">{w.label}</ProgressLabel>
            <span className="ml-auto text-xs text-muted-foreground tabular-nums">{w.left}% left{w.resets > now && `, resets in ${resetsIn(w.resets, now)}`}</span>
          </Progress>)}
  </div>;
}

export default function Home({ workspace, terminals, nav, hostRoot, onArrange, onFlag, onSay, onNewChat, onFiles, onOpenChat, onReopen, onEditChat, onOpenTerm, onGo, onEditTerm, onAnswer, onAccount, onAddProject, onCodexSignIn, onOpenTicket }) {
  const { projects, loaded, schedules = [] } = workspace;
  const [later, setLater] = useState(null);
  const sessions = workspace.sessions.filter((s) => !s.side);
  const { chats, error: failed } = useChats(workspace.sessions.map((s) => s.chat).filter(Boolean));
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(timer); }, []);

  // the phone's Overview has the same list; its Idle group is Recent chats here
  const groups = overviewGroups({ ...workspace, terminals: terminals.sessions }, (t) => terminalState(t).group, { seen: loadSeen(), now }).filter((g) => g.key !== 'idle');
  const finished = new Set(groups.flatMap((g) => g.rows.map((r) => r.id)));
  // open and quiet ones first, then closed ones, newest first
  const open = new Map(workspace.sessions.map((s) => [s.chat, s]));
  const quiet = sessions.filter((s) => s.state !== 'needs' && s.state !== 'working' && !finished.has(s.id) && !s.settled && !(s.snooze > now)).sort((a, b) => b.updated - a.updated).slice(0, 5);
  const closedChats = (chats || []).filter((c) => !open.has(c.id) && !isClutter(c, projects)).sort((a, b) => b.updated - a.updated);
  const pastOf = (p) => closedChats.filter((c) => projectFor(projects, c.cwd)?.id === p.id);
  const [activity, setActivity] = useState('');
  const counts = groups.map(g => ({ key: g.key, label: g.label, count: g.chats.length + g.tickets.length + g.rows.length + g.terminals.length }));
  const selected = counts.some(g => g.key === activity) ? activity : '';
  const [showHidden, setShowHidden] = useState(false);
  const latest = latestByProject(projects, chats || []);
  // favourites first, then in the order you chose
  const folders = shownProjects(projects, showHidden).filter((p) => p.cwd);
  const hiddenCount = projects.filter((p) => p.hidden && p.cwd).length;
  const openChatFor = (chat) => { const s = open.get(chat.id); return s ? onOpenChat(s.id) : onReopen(chat.id, chat.archived || chat.readOnly); };
  return <section className="home flex size-full min-h-0 min-w-0 flex-col bg-background" aria-label="Home">
    <header className="flex min-h-14 shrink-0 items-center gap-2 border-b py-2 pr-3 pl-3">
      {nav}
      <h1 className="flex-1 text-lg font-semibold tracking-tight">Home</h1>
      <Button variant="outline" size="sm" onClick={workspace.refresh}>Refresh</Button>
    </header>
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      {!loaded && !workspace.error && <div className="mx-auto max-w-7xl px-5 pt-5"><Skeleton className="h-7 w-72"/></div>}
      {counts.length > 0 && <div role="group" aria-label="Filter activity" className="mx-auto flex max-w-7xl flex-wrap gap-2 px-5 pt-5">
        <Button size="sm" variant={!selected ? 'secondary' : 'outline'} aria-pressed={!selected} onClick={() => setActivity('')}>All activity</Button>
        {counts.map(g => <Button key={g.key} size="sm" variant={selected === g.key ? 'secondary' : 'outline'} aria-pressed={selected === g.key} onClick={() => setActivity(selected === g.key ? '' : g.key)}>{g.label}<span className="font-mono">{g.count}</span></Button>)}
      </div>}
      <div className="mx-auto grid w-full max-w-7xl gap-5 p-5 @3xl:grid-cols-[minmax(0,1fr)_minmax(16rem,30%)] @3xl:items-start">
        <div className="stagger flex min-w-0 flex-col gap-4">
          <Problem onRetry={workspace.refresh}>{workspace.error || failed}</Problem>
          {loaded && chats && !chats.length && !sessions.length && <Welcome onAccount={onAccount} onNewChat={onNewChat}/>}
          {loaded && !projects.length && <FirstProject onAdd={onAddProject}/>}
          {(groups.length > 0 || (loaded ? projects.length > 0 : !workspace.error)) && <div className="home-now flex flex-col rounded-xl border bg-card pb-2 shadow-xs">
            {!loaded ? <SidebarMenu><SidebarMenuSkeleton/></SidebarMenu> : !groups.length && <p className="px-4 pt-3 pb-1 text-muted-foreground">All caught up. New requests and running agents will appear here.</p>}
            <Inbox projects={projects} groups={selected ? groups.filter(g => g.key === selected) : groups} now={now} onAnswer={onAnswer} onOpenChat={onOpenChat} onEditChat={onEditChat} onOpenTerm={onOpenTerm} onGo={onGo} onEditTerm={onEditTerm} onOpenTicket={onOpenTicket}/>
          </div>}
          <Section className="home-projects" title="Projects" empty={loaded && !folders.length && (projects.length ? 'None to show.' : 'No projects yet.')}>
            <SidebarMenu>
              {!loaded && !workspace.error && <SidebarMenuSkeleton/>}
              {hiddenCount > 0 && <li className="px-3.5"><Button variant="ghost" size="xs" className="show-hidden text-muted-foreground" aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}><EyeOff data-icon="inline-start"/>{showHidden ? 'Hide hidden projects' : `Show ${hiddenCount} hidden`}</Button></li>}
              {folders.map((p) => <Project key={p.id} project={p} latest={latest.get(p.id)} past={pastOf(p)} onArrange={onArrange} onReopen={onReopen} now={now} hostRoot={hostRoot} onLater={setLater} onStart={onNewChat} onFiles={onFiles} onOpen={openChatFor} onSay={onSay}/>)}
            </SidebarMenu>
          </Section>
          <Section className="home-scheduled" title="Scheduled">
            <ScheduleList workspace={workspace} onLater={(edit) => setLater(edit || {})}/>
          </Section>
        </div>
        <aside className="flex min-w-0 flex-col gap-4">
          <Section className="home-recent" title="Recent chats" empty={loaded && chats && !quiet.length && 'No other open chats. Past ones are under each project.'}>
            <SidebarMenu>
              {(!loaded || !chats) && !failed && !workspace.error && <SidebarMenuSkeleton/>}
              <ChatRows sessions={quiet} now={now} onOpen={onOpenChat} onEdit={onEditChat} onFlag={onFlag}/>
            </SidebarMenu>
          </Section>
          <Section title="Usage left">
            <div className="mb-3 grid gap-6 px-3.5 @lg:grid-cols-2 @3xl:grid-cols-1">{METERED.map((p) => <Usage key={p} provider={p} onSignIn={onCodexSignIn}/>)}</div>
            <UsageHistory/>
          </Section>
        </aside>
      </div>
    </div>
    <ScheduleDialog dialog={later} projects={projects} latest={latest} ready={workspace.ready} onDone={(made) => { setLater(null); if (made) workspace.refresh(); }}/>
  </section>;
}
