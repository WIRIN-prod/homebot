'use client';

// The phone's second tab: what is left of each plan, what needs you, and what finished in the last day.
import { useState } from 'react';
import { SidebarMenu } from '@/components/ui/sidebar';
import { Meters, useUsage } from '../usage';
import { ChatRows, Waiting } from '../projects';
import UsageSheet from './usage-sheet';
import UsageHistory from '../usage-history';
import { METERED, PROVIDERS } from '../../../lib/chat';

const DAY = 86_400_000;
const Label = ({ children }) => <h2 className="px-4 pt-4 pb-1.5 text-xs font-semibold text-muted-foreground">{children}</h2>;

// onEditChat: rename or close from a row's menu (Shell's chat dialog)
export default function OverviewTab({ workspace, onAnswer, onOpenChat, onEditChat }) {
  const [sheet, setSheet] = useState(false);
  const meters = METERED.map((p) => [p, useUsage(p)]); // a fixed list, so the hooks keep their order
  // a provider that answers: loaded and not an error (Codex signed out, an older agent service)
  const usage = meters.filter(([, u]) => u.got && !u.got.error);
  const answered = meters.every(([, u]) => u.got);
  const now = Date.now();
  const needs = workspace.sessions.filter((s) => s.state === 'needs');
  const finished = workspace.sessions.filter((s) => s.state === 'done' && now - (s.updated || 0) < DAY)
    .sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, 10);
  const quiet = workspace.loaded && !needs.length && !finished.length; // said also under the usage, so the tab never looks unfinished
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
      {needs.length > 0 && <section>
        <Label>Needs you</Label>
        <SidebarMenu>{needs.map((s) => <Waiting key={s.id} session={s} onOpen={onOpenChat} onEdit={onEditChat} onAnswer={onAnswer}/>)}</SidebarMenu>
      </section>}
      {finished.length > 0 && <section>
        <Label>Finished</Label>
        <SidebarMenu><ChatRows sessions={finished} now={now} onOpen={onOpenChat} onEdit={onEditChat}/></SidebarMenu>
      </section>}
      {quiet && <p className="p-8 text-center text-sm text-muted-foreground">All quiet: nothing needs you, and nothing finished in the last day.</p>}
    </div>
    <UsageSheet open={sheet} onClose={() => setSheet(false)} providers={usage.map(([p]) => p)}/>
  </div>;
}
