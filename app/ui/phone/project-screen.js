'use client';

// A project on the phone (?project=): its chats and terminals, or its folder, and a box at the bottom that starts a chat in it.
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronRight } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group';
import { Skeleton } from '@/components/ui/skeleton';
import { SidebarMenu } from '@/components/ui/sidebar';
import { ChatRows, ProjectMenu, Waiting } from '../projects';
import { SessionList } from '../sessions';
import { Problem } from '../forms';
import GitBar from '../git-bar';
import { agentApi, PROVIDERS } from '../../../lib/chat';
import { tmux } from '../../../lib/terminal/api';
import { AgentMenu, SettingsControls, useAgentSettings } from '../agent-settings';
import OpencodeSetup from '../opencode-setup';
import { PhoneHeader } from './phone-shell';

const segmentOf = {}; // which segment each project was left on, so Back from a file lands on Files again

// quote: review comments made on the project's changes, added to the message
function NewChatBox({ project, ready, quote, onQuoted, onCustomize, onCreated, onTerminal }) {
  const [text, setText] = useState('');
  useEffect(() => {
    if (!quote) return;
    setText((old) => (old ? `${old}\n\n${quote}` : quote));
    onQuoted(); // or coming back from Files would add it again
  }, [quote]);
  const { provider, setProvider, settings, change, catalog, reload } = useAgentSettings({ ready, cwd: project.cwd });
  const [busy, setBusy] = useState(false);
  const sending = useRef(false); // state lags a frame: two quick taps would start two
  const [error, setError] = useState('');
  async function terminal() {
    if (sending.current) return;
    sending.current = true; setBusy(true); setError('');
    try {
      const made = await tmux('/api/sessions', { method: 'POST', body: { cwd: project.cwd, project: project.id } });
      onTerminal(made.name);
    } catch (e) { setError(e.message); }
    setBusy(false); sending.current = false;
  }
  async function send() {
    const words = text.trim();
    if (!words || sending.current) return;
    sending.current = true; setBusy(true); setError('');
    let session;
    try {
      ({ session } = await agentApi('sessions', { provider, cwd: project.cwd, project: project.id, ...settings }));
      await agentApi(`sessions/${session.id}/send`, { text: words });
    } catch (e) {
      if (session) await agentApi(`sessions/${session.id}/close`, {}).catch(() => {}); // nothing was said in it
      setError(e.message); setBusy(false); sending.current = false;
      return;
    }
    setText(''); setBusy(false); sending.current = false;
    onCreated(session.id);
  }
  return <div className="shrink-0 border-t p-2">
    <Problem>{error}</Problem>
    <OpencodeSetup provider={provider} cwd={project.cwd} onReady={reload} onCustomize={onCustomize} className="mb-2"/>
    <InputGroup className="bg-secondary has-disabled:bg-secondary has-disabled:opacity-100 dark:bg-secondary">
      <InputGroupTextarea value={text} rows={1} className="max-h-32" aria-label={`New chat in ${project.label}`} placeholder={`New ${PROVIDERS[provider]} chat in ${project.label}…`}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); send(); } }}/>
      <InputGroupAddon align="block-end" className="min-w-0 flex-wrap gap-1">
        <AgentMenu provider={provider} onAgent={setProvider} onTerminal={terminal}/>
        <SettingsControls provider={provider} {...settings} catalog={catalog} onChange={change} selectClass="max-md:data-[size=sm]:h-11"/>
        <InputGroupButton size="icon-sm" variant="default" className="ml-auto max-md:size-11" onClick={send} disabled={!text.trim() || busy} aria-label="Send"><ArrowUp/></InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  </div>;
}

// id: the project's id, 'none' for chats in no project; files(cwd): the Files pane for that folder
export default function ProjectScreen({ id, workspace, terminals, files, onBack, onOpenChat, onOpenTerm, onTermMade, onGo, onEditChat, onEditTerm, onFlag, onAnswer, onArrange, onEditProject, onMemory, onCustomize }) {
  const [segment, setSegment] = useState(segmentOf[id] || 'chats');
  const [showParked, setShowParked] = useState(false);
  const [quote, setQuote] = useState('');
  const pick = (to) => { segmentOf[id] = to; setSegment(to); };
  const now = Date.now();
  const { projects, loaded } = workspace;
  const known = new Set(projects.map((p) => p.id));
  const project = id === 'none' ? { id, label: 'Other chats', cwd: '' } : projects.find((p) => p.id === id);
  if (!project) return <div className="project-screen flex min-h-0 flex-1 flex-col">
    <PhoneHeader title={loaded ? 'Project' : ''} onBack={onBack}/>
    {loaded ? <Empty className="flex-1"><EmptyHeader><EmptyTitle>That project is gone.</EmptyTitle></EmptyHeader><EmptyContent><Button variant="outline" onClick={onBack}>Back</Button></EmptyContent></Empty>
      : <div className="flex flex-col gap-2 p-4"><Skeleton className="h-10"/><Skeleton className="h-10"/></div>}
  </div>;

  const mine = (s) => (id === 'none' ? !known.has(s.project) : s.project === id);
  const parked = (s) => s.settled || s.snooze > now;
  const chats = workspace.sessions.filter(mine);
  const waiting = chats.filter((s) => s.state === 'needs');
  const list = chats.filter((s) => s.state !== 'needs' && !parked(s)).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.updated || b.created || 0) - (a.updated || a.created || 0));
  const resting = chats.filter((s) => s.state !== 'needs' && parked(s));
  const shells = terminals.filter(mine);
  const hasFiles = !!project.cwd;
  const rows = (sessions) => <ChatRows sessions={sessions} now={now} onOpen={onOpenChat} onEdit={onEditChat} onFlag={onFlag}/>;
  return <div className="project-screen flex min-h-0 flex-1 flex-col">
    <PhoneHeader title={project.label} sub={project.cwd} onBack={onBack}
      menu={id !== 'none' && <ProjectMenu project={project} onArrange={onArrange} onEdit={onEditProject} onMemory={onMemory}/>}/>
    {hasFiles && <div role="group" aria-label="View" className="grid shrink-0 grid-cols-2 gap-1 border-b p-1.5">
      {[['chats', 'Chats'], ['files', 'Files']].map(([key, label]) => <Button key={key} size="sm" variant={segment === key ? 'secondary' : 'ghost'} aria-pressed={segment === key} onClick={() => pick(key)} className="h-11">{label}</Button>)}
    </div>}
    {segment === 'files' && hasFiles ? <div className="split-files flex min-h-0 flex-1 flex-col">{files(project.cwd)}</div> : <>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        {hasFiles && <div className="project-git px-2 pt-1.5 empty:hidden"><GitBar cwd={project.cwd} project onComment={setQuote}/></div>}
        <SidebarMenu className="py-1">
          {waiting.map((s) => <Waiting key={s.id} session={s} projects={projects} onOpen={onOpenChat} onEdit={onEditChat} onAnswer={onAnswer}/>)}
          {rows(list)}
          <SessionList sessions={shells} onOpen={onOpenTerm} onGo={onGo}
            onRename={(s) => onEditTerm({ type: 'rename', name: s.name, project: s.project })} onClose={(s) => onEditTerm({ type: 'close', name: s.name })}/>
          {!loaded && <li className="p-4"><Skeleton className="h-10"/></li>}
          {loaded && !chats.length && !shells.length && <li className="px-4 py-3 text-sm text-muted-foreground">No chats yet. Start one below.</li>}
          {resting.length > 0 && <li><button type="button" aria-expanded={showParked} onClick={() => setShowParked(!showParked)} className="flex h-11 w-full items-center gap-2 px-4 text-left text-sm text-muted-foreground hover:bg-accent">
            <span className="flex-1">Parked ({resting.length})</span><ChevronRight className={cn('size-4', showParked && 'rotate-90')} aria-hidden/>
          </button></li>}
          {showParked && rows(resting.sort((a, b) => (b.updated || 0) - (a.updated || 0)))}
        </SidebarMenu>
      </div>
      {hasFiles && <NewChatBox project={project} ready={workspace.ready} quote={quote} onQuoted={() => setQuote('')} onCustomize={onCustomize} onCreated={async (sid) => { await workspace.refresh(); onOpenChat(sid); }}
        onTerminal={(name) => { onTermMade(); onOpenTerm(name); }}/>}
    </>}
  </div>;
}
