'use client';

// The first screen: what needs you or is running, where each project stands, recent chats and what is left of your plans.
import { useEffect, useState } from 'react';
import { Download, ExternalLink, EyeOff, Folder, Plus, Star, X } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Progress, ProgressLabel } from '@/components/ui/progress';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton } from '@/components/ui/sidebar';
import { MainFacts, PrLink, PullList, useGit, usePulls } from './git-bar';
import { AGENT_ICON, ChatRows, ProjectMenu, useChats, Waiting } from './projects';
import { Problem } from './forms';
import Welcome from './welcome';
import { SessionList, terminalState } from './sessions';
import ScheduleDialog from './schedule-dialog';
import UsageHistory from './usage-history';
import { useUsage, windowsOf } from './usage';
import { agentApi, ago, isClutter, latestByProject, METERED, projectFor, PROVIDERS, relOf, resetsIn, shownProjects } from '../../lib/chat';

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
    <SidebarMenuButton className="h-auto min-w-0 flex-1 items-start gap-2 rounded-none px-3.5 py-0.5" onClick={() => onStart(project.id)} title={`New chat in ${project.cwd}`}>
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
    <ProjectMenu project={project} onArrange={onArrange}/>
    </div>
    {latest && <button type="button" className="last-said flex cursor-pointer items-baseline gap-3 rounded-md pr-3.5 pl-9.5 text-left hover:bg-sidebar-accent focus-visible:shadow-(--glow)" onClick={() => onOpen(latest)} title={`Open “${latest.title}”`}>
      <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{said || latest.title}</span><span className="shrink-0 text-xs text-muted-foreground">{ago(latest.updated, now)}</span>
    </button>}
    <div className="flex flex-wrap items-center gap-1 pr-3.5 pl-9.5">
      {latest && <>
        <Button variant="outline" size="sm" disabled={sending} onClick={() => say('status')} aria-label={`Ask ${project.label} for its status`}>Status</Button>
        <Button variant="outline" size="sm" disabled={sending} onClick={() => say('continue')} aria-label={`Continue ${project.label}`}>Continue</Button>
      </>}
      <Button variant="ghost" size="sm" aria-expanded={showPast} onClick={() => setShowPast(!showPast)} aria-label={`Past chats in ${project.label}`}>Past chats{past.length > 0 && ` (${past.length})`}</Button>
      <Button variant="ghost" size="sm" onClick={() => onLater({ project: project.id })} aria-label={`Run something later in ${project.label}`}>Run later</Button>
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
      {past.length > 20 && <li className="py-1 text-xs text-muted-foreground">{past.length - 20} older ones are under History.</li>}
    </ul>}
  </SidebarMenuItem>;
}

function Usage({ provider }) {
  const { got, now } = useUsage(provider);
  const windows = got ? windowsOf(got, now) : [];
  return <div className="home-usage flex flex-col gap-2">
    <h3 className="text-sm font-semibold">{PROVIDERS[provider]}</h3>
    {!got ? <p className="text-sm text-muted-foreground">Reading…</p>
      : got.error ? <p className="text-sm text-muted-foreground wrap-anywhere">{got.error}</p>
        : !windows.length ? <p className="text-sm text-muted-foreground">This account reports no limits.</p>
          : windows.map((w) => <Progress key={w.label} value={w.left} className={cn('gap-1.5', w.left <= 20 ? '**:data-[slot=progress-indicator]:bg-destructive' : '**:data-[slot=progress-indicator]:bg-sidebar-primary')}>
            <ProgressLabel className="text-xs font-normal">{w.label}</ProgressLabel>
            <span className="ml-auto text-xs text-muted-foreground tabular-nums">{w.left}% left{w.resets > now && `, resets in ${resetsIn(w.resets, now)}`}</span>
          </Progress>)}
  </div>;
}

export default function Home({ workspace, terminals, nav, hostRoot, onArrange, onFlag, onSay, onNewChat, onFiles, onOpenChat, onReopen, onEditChat, onOpenTerm, onGo, onEditTerm, onAnswer, onAccount }) {
  const { projects, loaded, schedules = [] } = workspace;
  const [later, setLater] = useState(null);
  const sessions = workspace.sessions.filter((s) => !s.side);
  const { chats, error: failed } = useChats(workspace.sessions.map((s) => s.chat).filter(Boolean));
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(timer); }, []);

  const by = (state) => sessions.filter((s) => s.state === state);
  const waiting = by('needs'), running = by('working');
  const shells = (group) => terminals.sessions.filter((s) => terminalState(s).group === group);
  const asking = shells('needs'), busy = shells('working');
  const terminalList = (list) => <SessionList sessions={list} onOpen={onOpenTerm} onGo={onGo}
    onRename={(s) => onEditTerm({ type: 'rename', name: s.name, project: s.project })} onClose={(s) => onEditTerm({ type: 'close', name: s.name })}/>;
  // open and quiet ones first, then closed ones, newest first
  const open = new Map(workspace.sessions.map((s) => [s.chat, s]));
  const quiet = sessions.filter((s) => s.state !== 'needs' && s.state !== 'working' && !s.settled && !(s.snooze > now)).sort((a, b) => b.updated - a.updated).slice(0, 5);
  const closedChats = (chats || []).filter((c) => !open.has(c.id) && !isClutter(c, projects)).sort((a, b) => b.updated - a.updated);
  const pastOf = (p) => closedChats.filter((c) => projectFor(projects, c.cwd)?.id === p.id);
  const [showHidden, setShowHidden] = useState(false);
  const latest = latestByProject(projects, chats || []);
  // favourites first, then in the order you chose
  const folders = shownProjects(projects, showHidden).filter((p) => p.cwd);
  const hiddenCount = projects.filter((p) => p.hidden && p.cwd).length;
  const openChatFor = (chat) => { const s = open.get(chat.id); return s ? onOpenChat(s.id) : onReopen(chat.id, chat.archived || chat.readOnly); };
  const nothing = loaded && !waiting.length && !asking.length && !running.length && !busy.length;

  return <section className="home pane-in flex size-full min-h-0 min-w-0 flex-col bg-background" aria-label="Home">
    <header className="flex min-h-14 shrink-0 items-center gap-2 border-b py-2 pr-3 pl-3">
      {nav}
      <h1 className="flex-1 text-lg font-semibold tracking-tight">Home</h1>
      <Button size="sm" onClick={() => onNewChat()}><Plus data-icon="inline-start"/>New chat</Button>
    </header>
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto grid w-full max-w-5xl gap-4 p-4 @3xl:grid-cols-[minmax(0,1fr)_16rem] @3xl:items-start">
        <div className="stagger flex min-w-0 flex-col gap-4">
          <Problem onRetry={workspace.refresh}>{workspace.error || failed}</Problem>
          {loaded && chats && !chats.length && !sessions.length && <Welcome onAccount={onAccount} onNewChat={onNewChat}/>}
          <Section className="home-now" title="Now" empty={nothing && 'Nothing is waiting or running.'}>
            <SidebarMenu>
              {!loaded && <SidebarMenuSkeleton/>}
              {waiting.map((s) => <Waiting key={s.id} session={s} onOpen={onOpenChat} onEdit={onEditChat} onAnswer={onAnswer}/>)}
              {asking.length > 0 && terminalList(asking)}
              <ChatRows sessions={running} now={now} onOpen={onOpenChat} onEdit={onEditChat}/>
              {busy.length > 0 && terminalList(busy)}
            </SidebarMenu>
          </Section>
          <Section className="home-projects" title="Projects" empty={loaded && !folders.length && 'No projects yet. Open a folder under Files and choose Add project.'}>
            <SidebarMenu>
              {!loaded && <SidebarMenuSkeleton/>}
              {hiddenCount > 0 && <li className="px-3.5"><Button variant="ghost" size="xs" className="show-hidden text-muted-foreground" aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}><EyeOff data-icon="inline-start"/>{showHidden ? 'Hide hidden projects' : `Show ${hiddenCount} hidden`}</Button></li>}
              {folders.map((p) => <Project key={p.id} project={p} latest={latest.get(p.id)} past={pastOf(p)} onArrange={onArrange} onReopen={onReopen} now={now} hostRoot={hostRoot} onLater={setLater} onStart={onNewChat} onFiles={onFiles} onOpen={openChatFor} onSay={onSay}/>)}
            </SidebarMenu>
          </Section>
          <Section className="home-scheduled" title="Scheduled" empty={loaded && !schedules.length && 'Nothing is scheduled. Use Run later on a project.'}>
            <ul className="flex flex-col">
              {[...schedules].sort((a, b) => a.at - b.at).map((sc) => <li key={sc.id} className="scheduled flex items-start gap-3 px-3.5 py-1.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{sc.chat ? `Continue ${sc.title}` : `New ${PROVIDERS[sc.provider]} chat in ${sc.title}`}</span>
                  <span className="block truncate text-xs text-muted-foreground" title={sc.text}>{sc.text}</span>
                  <span className={cn('block text-xs', sc.failed ? 'text-destructive' : 'text-muted-foreground')}>
                    {sc.failed ? `Gave up: ${sc.error}` : `${new Date(sc.at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}${sc.repeat === 'daily' ? ', every day' : ''}${sc.error ? `. Last try failed: ${sc.error}` : ''}`}
                  </span>
                </span>
                <Button variant="ghost" size="icon-xs" aria-label={`Cancel: ${sc.text.slice(0, 40)}`} title="Cancel" onClick={() => agentApi('schedules', { remove: sc.id }).then(workspace.refresh, workspace.refresh)}><X/></Button>
              </li>)}
            </ul>
            <div className="px-3.5"><Button variant="outline" size="sm" onClick={() => setLater({})}>Run later</Button></div>
          </Section>
          <Section className="home-recent" title="Recent chats" empty={loaded && chats && !quiet.length && 'No open chats. Past ones are under each project.'}>
            <SidebarMenu>
              {(!loaded || !chats) && !failed && <SidebarMenuSkeleton/>}
              <ChatRows sessions={quiet} now={now} onOpen={onOpenChat} onEdit={onEditChat} onFlag={onFlag}/>
            </SidebarMenu>
          </Section>
        </div>
        <Section title="Usage left">
          <div className="grid gap-6 px-3.5 @lg:grid-cols-2 @3xl:grid-cols-1">{METERED.map((p) => <Usage key={p} provider={p}/>)}</div>
          <UsageHistory/>
        </Section>
      </div>
    </div>
    <ScheduleDialog dialog={later} projects={projects} latest={latest} ready={workspace.ready} onDone={(made) => { setLater(null); if (made) workspace.refresh(); }}/>
  </section>;
}
