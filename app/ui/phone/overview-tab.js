'use client';

// The phone's first tab: what is left of each plan, and every open session by what it is doing.
import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Meters, UsageProblem, useUsage } from '../usage';
import Inbox from '../inbox';
import { terminalState } from '../sessions';
import UsageSheet from './usage-sheet';
import UsageHistory from '../usage-history';
import { latestByProject, METERED, PROVIDERS } from '../../../lib/chat';
import { overviewGroups } from '../../../lib/overview';
import { loadSeen } from '../../../lib/seen';
import { useWhy } from '../me';
import ScheduleDialog, { ScheduleList } from '../schedule-dialog';
import { useChats } from '../projects';
import { Problem, Rows } from '../forms';
import { FirstProject } from '../welcome';

const Label = ({ children }) => <h2 className="px-4 pt-4 pb-1.5 text-xs font-semibold text-muted-foreground">{children}</h2>;

// onEditChat, onEditTerm: rename or close from a row's menu (Shell's dialogs)
export default function OverviewTab({ workspace, terminals, onAnswer, onOpenChat, onEditChat, onOpenTerm, onGo, onEditTerm, onOpenTicket, onNewChat, onAddProject, onCodexSignIn }) {
  const [sheet, setSheet] = useState(false);
  const [later, setLater] = useState(null);
  const { chats } = useChats(workspace.sessions.map((s) => s.chat).filter(Boolean));
  const meters = METERED.map((p) => [p, useUsage(p)]); // a fixed list, so the hooks keep their order
  // a provider that answers: loaded and not an error (Codex signed out, an older agent service)
  const usage = meters.filter(([, u]) => u.got && !u.got.error);
  const answered = meters.every(([, u]) => u.got);
  const now = Date.now();
  const groups = overviewGroups({ ...workspace, terminals: terminals.sessions }, (t) => terminalState(t).group, { seen: loadSeen(), now });
  const noTerminal = useWhy('terminal');
  const quiet = workspace.loaded && (noTerminal || !terminals.error) && !groups.length; // said also under the usage, so the tab never looks unfinished
  return <div className="phone-overview flex min-h-0 flex-1 flex-col">
    <header className="flex h-12 shrink-0 items-center border-b px-4"><h1 className="text-base font-bold">Home</h1><Button className="ml-auto h-11" onClick={() => onNewChat()}>New chat</Button></header>
    <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-2">
      <Problem className="mx-2.5 mt-2 w-auto" onRetry={workspace.refresh}>{workspace.error}</Problem>
      {!workspace.loaded && !workspace.error && <div className="p-4"><Rows n={4} className="h-11"/></div>}
      {workspace.loaded && !workspace.projects.length && <div className="m-3"><FirstProject onAdd={onAddProject}/></div>}
      {!noTerminal && !workspace.error && terminals.error && <Alert role="status" className="mx-2.5 mt-2 w-auto"><AlertDescription>{terminals.error}</AlertDescription></Alert>}
      <Inbox projects={workspace.projects} groups={groups} now={now} onAnswer={onAnswer} onOpenChat={onOpenChat} onEditChat={onEditChat} onOpenTerm={onOpenTerm} onGo={onGo} onEditTerm={onEditTerm} onOpenTicket={onOpenTicket}/>
      {quiet && workspace.projects.length > 0 && <p className="p-8 text-center text-sm text-muted-foreground">All caught up. New requests and running agents will appear here.</p>}
      {/* Scheduled stands above the meters, which answer last, so nothing below moves as they come */}
      {(workspace.loaded || workspace.error) && <section className="overview-scheduled">
        <Label>Scheduled</Label>
        <ScheduleList workspace={workspace} onLater={(edit) => setLater(edit || {})}/>
      </section>}
      {(workspace.loaded || workspace.error) && (usage.length > 0 || answered) && <section>
        <Label>Usage</Label>
        {/* no plan to show, as with only OpenCode: the history is still here */}
        {!usage.length ? <UsageHistory/> : <button type="button" aria-label="Usage" className="w-full text-left hover:bg-accent active:bg-accent" onClick={() => setSheet(true)}>
          {usage.map(([p, u]) => <div key={p} className="px-2 pt-1"><p className="px-2 text-xs font-semibold">{PROVIDERS[p]}</p><Meters provider={p} got={u.got} now={u.now} compact/></div>)}
        </button>}
        {meters.filter(([, u]) => /codex login/.test(u.got?.error)).map(([p, u]) => <div key={p} className="px-4 pt-3"><p className="pb-1 text-xs font-semibold">{PROVIDERS[p]}</p><UsageProblem error={u.got.error} onSignIn={onCodexSignIn}/></div>)}
      </section>}
    </div>
    <ScheduleDialog dialog={later} projects={workspace.projects} latest={latestByProject(workspace.projects, chats || [])} ready={workspace.ready} onDone={(made) => { setLater(null); if (made) workspace.refresh(); }}/>
    <UsageSheet open={sheet} onClose={() => setSheet(false)} providers={usage.map(([p]) => p)}/>
  </div>;
}
