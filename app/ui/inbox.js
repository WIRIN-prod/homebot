'use client';

// The "Needs you", "Finished" and "Running" list, the same on desktop Home and the phone's Overview. Fed by overviewGroups (lib/overview.js).
import { Ticket } from 'lucide-react';
import { SidebarMenu } from '@/components/ui/sidebar';
import { ChatRows, Waiting } from './projects';
import { SessionList } from './sessions';
import SessionRow, { WaitingRow } from './session-row';
import StatusDot from './status-dot';
import { ago } from '../../lib/chat';

// onEditChat, onEditTerm: rename or close from a row's menu (Shell's dialogs)
export default function Inbox({ groups, projects, now, onAnswer, onOpenChat, onEditChat, onOpenTerm, onGo, onEditTerm, onOpenTicket }) {
  return groups.map((g) => <section data-inbox={g.key} key={g.key} aria-label={g.label}>
    <h2 className="px-4 pt-4 pb-1.5 text-xs font-semibold text-muted-foreground">{g.label}<span className="ml-2 rounded-md bg-muted px-2 py-0.5 font-mono tabular-nums">{g.chats.length + g.tickets.length + g.rows.length + g.terminals.length}</span></h2>
    <SidebarMenu>
      {g.key === 'needs' ? g.chats.map((s) => <Waiting key={s.id} session={s} projects={projects} onOpen={onOpenChat} onEdit={onEditChat} onAnswer={onAnswer}/>)
        : <ChatRows sessions={g.chats} now={now} onOpen={onOpenChat} onEdit={onEditChat}/>}
      {g.key === 'needs' && g.tickets.map((t) => <WaitingRow key={t.id} className="ticket-row" name={t.name} icon={Ticket} onOpen={() => onOpenTicket(t.id)}
        says={<><StatusDot state={t.failed ? 'failed' : 'asking'} className="mr-1.5 inline-block" said/>Ticket</>} command={t.line}/>)}
      {g.key === 'working' && g.tickets.map((t) => <SessionRow key={t.id} className="ticket-row" name={t.name} icon={Ticket} state="running" onOpen={() => onOpenTicket(t.id)}>{t.line || 'Running'}</SessionRow>)}
      {g.rows.map(({ id, at, unread, chat, ticket }) => (chat ? <ChatRows key={id} sessions={[chat]} beside={g.rows.flatMap((r) => r.chat || [])} unread={unread} now={now} onOpen={onOpenChat} onEdit={onEditChat}/>
        : <SessionRow key={id} className="ticket-row" name={ticket.name} icon={Ticket} state="finished" bold={unread} time={ago(at, now)} onOpen={() => onOpenTicket(id)}>{ticket.line || 'Finished'}</SessionRow>))}
      <SessionList sessions={g.terminals} onOpen={onOpenTerm} onGo={onGo}
        onRename={(s) => onEditTerm({ type: 'rename', name: s.name, project: s.project })} onClose={(s) => onEditTerm({ type: 'close', name: s.name })}/>
    </SidebarMenu>
  </section>);
}
