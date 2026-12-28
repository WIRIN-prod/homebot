'use client';

// Tokens used per day, from what the agents wrote down. A cost only for OpenCode: what Claude and Codex cost depends on your plan.
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Problem, Rows } from './forms';
import { CostsButton } from './costs';
import { agentApi, PROVIDERS } from '../../lib/chat';
import { useWhy } from './me';

const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const AGENTS = [['claude', 'bg-sidebar-primary'], ['codex', 'bg-success'], ['opencode', 'bg-chart-3']];
const total = (d) => AGENTS.reduce((t, [a]) => t + (d[a] || 0), 0);
const money = (n) => (n < 0.01 ? 'under $0.01' : `$${n.toFixed(2)}`);
const costOf = (d) => (!d.opencode ? '' : !d.cost ? ', cost not known' : `, cost ${money(d.cost)}${d.unpriced ? ' plus some not known' : ''}`);

export default function UsageHistory() {
  const why = useWhy('cost.all'); // Token history is the whole server's, terminals included
  return <div className="flex flex-wrap gap-2 px-4"><CostsButton/>{!why && <History/>}</div>;
}

function History() {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState(7);
  const [got, setGot] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    let stale = false;
    setGot(null); setError('');
    agentApi(`usage/history?days=${days}`).then((d) => { if (!stale) setGot(d); }, (e) => { if (!stale) setError(e.message); });
    return () => { stale = true; };
  }, [open, days]);
  const top = Math.max(1, ...(got?.days || []).map(total));
  return <>
    <Button variant="outline" size="sm" className="usage-history-open w-fit" onClick={() => setOpen(true)}>Token history</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Token history</DialogTitle><DialogDescription>Tokens per day from the agents’ own records, cached reads left out. OpenCode’s cost is worked out from model prices.</DialogDescription></DialogHeader>
        <ToggleGroup variant="outline" size="sm" value={[String(days)]} onValueChange={([v]) => v && setDays(Number(v))} aria-label="Period">
          {[7, 30, 90].map((n) => <ToggleGroupItem key={n} value={String(n)}>{n} days</ToggleGroupItem>)}
        </ToggleGroup>
        <Problem>{error || got?.problem}</Problem>
        {!got && !error && <Rows/>}
        {got && !got.days.length && <p className="text-sm text-muted-foreground">Nothing was used in this period.</p>}
        <ul className="flex flex-col gap-1.5">
          {got?.days.slice().reverse().map((d) => <li key={d.day} className="usage-day grid grid-cols-[3rem_1fr] items-center gap-x-2 gap-y-0.5 text-xs">
            <span className="text-muted-foreground tabular-nums">{d.day.slice(5)}</span>
            <span className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              {AGENTS.map(([a, color]) => <span key={a} className={color} style={{ width: `${((d[a] || 0) / top) * 100}%` }}/>)}
            </span>
            <span className="col-start-2 text-right tabular-nums">{AGENTS.filter(([a]) => d[a] > 0).map(([a]) => `${PROVIDERS[a]} ${fmt(d[a])}`).join(', ')}{costOf(d)}</span>
          </li>)}
        </ul>
      </DialogContent>
    </Dialog>
  </>;
}
