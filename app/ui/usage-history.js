'use client';

// Tokens used per day, from what the agents wrote down. Counts only: what it costs depends on your plan.
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Problem } from './forms';
import { agentApi } from '../../lib/chat';

const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

export default function UsageHistory() {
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
  const top = Math.max(1, ...(got?.days || []).map((d) => d.claude + d.codex));
  return <>
    <Button variant="outline" size="sm" className="usage-history-open mx-4 w-fit" onClick={() => setOpen(true)}>Token history</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Token history</DialogTitle><DialogDescription>Tokens written and cached-written, per day, from the agents’ own records.</DialogDescription></DialogHeader>
        <ToggleGroup variant="outline" size="sm" value={[String(days)]} onValueChange={([v]) => v && setDays(Number(v))} aria-label="Period">
          {[7, 30, 90].map((n) => <ToggleGroupItem key={n} value={String(n)}>{n} days</ToggleGroupItem>)}
        </ToggleGroup>
        <Problem>{error}</Problem>
        {!got && !error && <Spinner/>}
        {got && !got.days.length && <p className="text-sm text-muted-foreground">Nothing was used in this period.</p>}
        <ul className="flex flex-col gap-1.5">
          {got?.days.slice().reverse().map((d) => <li key={d.day} className="usage-day grid grid-cols-[5rem_1fr_auto] items-center gap-2 text-xs">
            <span className="text-muted-foreground tabular-nums">{d.day.slice(5)}</span>
            <span className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <span className="bg-sidebar-primary" style={{ width: `${(d.claude / top) * 100}%` }}/><span className="bg-success" style={{ width: `${(d.codex / top) * 100}%` }}/>
            </span>
            <span className="tabular-nums text-right">Claude {fmt(d.claude)}{d.codex > 0 && `, Codex ${fmt(d.codex)}`}</span>
          </li>)}
        </ul>
      </DialogContent>
    </Dialog>
  </>;
}
