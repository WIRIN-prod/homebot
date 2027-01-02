'use client';

// The phone's first tab: what is left of each plan, and every open session by what it is doing.
import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Meters, useUsage } from '../usage';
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

const Label = ({ children }) => <h2 className="px-4 pt-4 pb-1.5 text-xs font-semibold text-muted-foreground">{children}</h2>;

// onEditChat, onEditTerm: rename or close from a row's menu (Shell's dialogs)
export default function OverviewTab({ workspace, terminals, onAnswer, onOpenChat, onEditChat, onOpenTerm, onGo, onEditTerm, onOpenTicket }) {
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
    <header className="flex h-12 shrink-0 items-center border-b px-4"><h1 className="text-base font-bold">Home</h1><button className="ml-auto min-h-11 text-sm font-semibold text-primary" onClick={() => setLater({})}>Run later</button></header>
    <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-2">
      {!noTerminal && terminals.error && <Alert role="status" className="mx-2.5 mt-2 w-auto"><AlertDescription>{terminals.error}</AlertDescription></Alert>}
      <Inbox groups={groups} now={now} onAnswer={onAnswer} onOpenChat={onOpenChat} onEditChat={onEditChat} onOpenTerm={onOpenTerm} onGo={onGo} onEditTerm={onEditTerm} onOpenTicket={onOpenTicket}/>
      {quiet && <p className="p-8 text-center text-sm text-muted-foreground">Nothing is open.</p>}
      {(usage.length > 0 || answered) && <section>
        <Label>Usage</Label>
        {/* no plan to show, as with only OpenCode: the history is still here */}
        {!usage.length ? <UsageHistory/> : <button type="button" aria-label="Usage" className="w-full text-left hover:bg-accent active:bg-accent" onClick={() => setSheet(true)}>
          {usage.map(([p, u]) => <div key={p} className="px-2 pt-1"><p className="px-2 text-xs font-semibold">{PROVIDERS[p]}</p><Meters provider={p} got={u.got} now={u.now} compact/></div>)}
        </button>}
      </section>}
      <section className="overview-scheduled">
        <Label>Scheduled</Label>
        <ScheduleList workspace={workspace} onLater={() => setLater({})}/>
      </section>
    </div>
    <ScheduleDialog dialog={later} projects={workspace.projects} latest={latestByProject(workspace.projects, chats || [])} ready={workspace.ready} onDone={(made) => { setLater(null); if (made) workspace.refresh(); }}/>
    <UsageSheet open={sheet} onClose={() => setSheet(false)} providers={usage.map(([p]) => p)}/>
  </div>;
}
