'use client';

// The phone's first tab: what is left of each plan, and every open session by what it is doing.
import { useState } from 'react';
import { Ticket } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { SidebarMenu } from '@/components/ui/sidebar';
import { Meters, useUsage } from '../usage';
import { ChatRows, Waiting } from '../projects';
import { SessionList, terminalState } from '../sessions';
import { WaitingRow } from '../session-row';
import UsageSheet from './usage-sheet';
import UsageHistory from '../usage-history';
import { METERED, PROVIDERS } from '../../../lib/chat';
import { overviewGroups } from '../../../lib/overview';
import { useWhy } from '../me';

const Label = ({ children }) => <h2 className="px-4 pt-4 pb-1.5 text-xs font-semibold text-muted-foreground">{children}</h2>;

// onEditChat, onEditTerm: rename or close from a row's menu (Shell's dialogs)
export default function OverviewTab({ workspace, terminals, onAnswer, onOpenChat, onEditChat, onOpenTerm, onGo, onEditTerm, onOpenTicket }) {
  const [sheet, setSheet] = useState(false);
  const meters = METERED.map((p) => [p, useUsage(p)]); // a fixed list, so the hooks keep their order
  // a provider that answers: loaded and not an error (Codex signed out, an older agent service)
  const usage = meters.filter(([, u]) => u.got && !u.got.error);
  const answered = meters.every(([, u]) => u.got);
  const now = Date.now();
  const groups = overviewGroups({ ...workspace, terminals: terminals.sessions }, (t) => terminalState(t).group);
  const noTerminal = useWhy('terminal');
  const quiet = workspace.loaded && (noTerminal || !terminals.error) && !groups.length; // said also under the usage, so the tab never looks unfinished
  return <div className="flex min-h-0 flex-1 flex-col">
    <header className="flex h-12 shrink-0 items-center border-b px-4"><h1 className="text-base font-bold">Overview</h1></header>
    <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-2">
      {(usage.length > 0 || answered) && <section>
        <Label>Usage</Label>
        {/* no plan to show, as with only OpenCode: the history is still here */}
        {!usage.length ? <UsageHistory/> : <button type="button" aria-label="Usage" className="w-full text-left hover:bg-accent active:bg-accent" onClick={() => setSheet(true)}>
          {usage.map(([p, u]) => <div key={p} className="px-2 pt-1"><p className="px-2 text-xs font-semibold">{PROVIDERS[p]}</p><Meters provider={p} got={u.got} now={u.now} compact/></div>)}
        </button>}
      </section>}
      {!noTerminal && terminals.error && <Alert role="status" className="mx-2.5 mt-2 w-auto"><AlertDescription>{terminals.error}</AlertDescription></Alert>}
      {groups.map((g) => <section key={g.key}>
        <Label>{g.label}</Label>
        <SidebarMenu>
          {g.key === 'needs' ? g.chats.map((s) => <Waiting key={s.id} session={s} onOpen={onOpenChat} onEdit={onEditChat} onAnswer={onAnswer}/>)
            : <ChatRows sessions={g.chats} now={now} onOpen={onOpenChat} onEdit={onEditChat}/>}
          {g.tickets.map((t) => <WaitingRow key={t.id} name={t.name} icon={Ticket} onOpen={() => onOpenTicket(t.id)} says={<><span className="sr-only">needs you: </span>Ticket</>} command={t.line}/>)}
          <SessionList sessions={g.terminals} onOpen={onOpenTerm} onGo={onGo}
            onRename={(s) => onEditTerm({ type: 'rename', name: s.name, project: s.project })} onClose={(s) => onEditTerm({ type: 'close', name: s.name })}/>
        </SidebarMenu>
      </section>)}
      {quiet && <p className="p-8 text-center text-sm text-muted-foreground">Nothing is open.</p>}
    </div>
    <UsageSheet open={sheet} onClose={() => setSheet(false)} providers={usage.map(([p]) => p)}/>
  </div>;
}
