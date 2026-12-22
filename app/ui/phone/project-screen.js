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
import { AGENT_ICON, ChatRows, ProjectMenu, Waiting } from '../projects';
import { SessionList } from '../sessions';
import { Problem } from '../forms';
import { agentApi, PROVIDERS, startAgent } from '../../../lib/chat';
import OpencodeSetup from '../opencode-setup';
import { PhoneHeader } from './phone-shell';

const segmentOf = {}; // which segment each project was left on, so Back from a file lands on Files again

const lastAgent = () => { try { return localStorage.getItem('homebot-new-agent') || ''; } catch { return ''; } };

function NewChatBox({ project, ready, onCustomize, onCreated }) {
  const [text, setText] = useState('');
  const [picked, setProvider] = useState('');
  const provider = picked || startAgent(lastAgent(), ready);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false); // state lags a frame: two quick taps would start two chats
  const [error, setError] = useState('');
  const keys = Object.keys(PROVIDERS), other = keys[(keys.indexOf(provider) + 1) % keys.length];
  const Icon = AGENT_ICON[provider];
  async function send() {
    const words = text.trim();
    if (!words || sending.current) return;
    sending.current = true; setBusy(true); setError('');
    let session;
    try {
      ({ session } = await agentApi('sessions', { provider, cwd: project.cwd, project: project.id }));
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
    <OpencodeSetup provider={provider} cwd={project.cwd} onCustomize={onCustomize} className="mb-2"/>
    <InputGroup className="bg-secondary dark:bg-secondary">
      <InputGroupTextarea value={text} rows={1} className="max-h-32" aria-label={`New chat in ${project.label}`} placeholder={`New ${PROVIDERS[provider]} chat in ${project.label}…`}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); send(); } }}/>
      <InputGroupAddon align="block-end" className="gap-1">
        <InputGroupButton size="sm" onClick={() => { setProvider(other); try { localStorage.setItem('homebot-new-agent', other); } catch {} }} aria-label={`Agent: ${PROVIDERS[provider]}. Switch to ${PROVIDERS[other]}`}><Icon data-icon="inline-start"/>{PROVIDERS[provider]}</InputGroupButton>
        <InputGroupButton size="icon-sm" variant="default" className="ml-auto" onClick={send} disabled={!text.trim() || busy} aria-label="Send"><ArrowUp/></InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  </div>;
}

// id: the project's id, 'none' for chats in no project; files(cwd): the Files pane for that folder
export default function ProjectScreen({ id, workspace, terminals, files, onBack, onOpenChat, onOpenTerm, onGo, onEditChat, onEditTerm, onFlag, onAnswer, onArrange, onEditProject, onMemory, onCustomize }) {
  const [segment, setSegment] = useState(segmentOf[id] || 'chats');
  const [showParked, setShowParked] = useState(false);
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
      {[['chats', 'Chats'], ['files', 'Files']].map(([key, label]) => <Button key={key} size="sm" variant={segment === key ? 'secondary' : 'ghost'} aria-pressed={segment === key} onClick={() => pick(key)}>{label}</Button>)}
    </div>}
    {segment === 'files' && hasFiles ? <div className="split-files flex min-h-0 flex-1 flex-col">{files(project.cwd)}</div> : <>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <SidebarMenu className="py-1">
          {waiting.map((s) => <Waiting key={s.id} session={s} onOpen={onOpenChat} onEdit={onEditChat} onAnswer={onAnswer}/>)}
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
      {hasFiles && <NewChatBox project={project} ready={workspace.ready} onCustomize={onCustomize} onCreated={async (sid) => { await workspace.refresh(); onOpenChat(sid); }}/>}
    </>}
  </div>;
}
