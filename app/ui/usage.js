'use client';

// How much of your plan is left: a line in the status bar that opens the meters.
import { useEffect, useState } from 'react';
import { cn } from 'cn';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Progress, ProgressLabel } from '@/components/ui/progress';
import { agentApi, METERED, PROVIDERS, resetsIn } from '../../lib/chat';

const clock = (at) => new Date(at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const tone = (left) => (left <= 20 ? '**:data-[slot=progress-indicator]:bg-destructive' : '**:data-[slot=progress-indicator]:bg-sidebar-primary');
// in a narrow pane the meters take their own line under the title; in a middling one they shorten, to leave the chat's name room
const STRIP = 'usage flex items-center gap-x-4 gap-y-1 text-xs text-muted-foreground @max-4xl:order-last @max-4xl:w-full @max-4xl:flex-wrap';

// past its reset time a window is empty again, even before the next answer says so
export const windowsOf = (got, now) => (got.windows || []).map((w) => ({ ...w, left: w.resets && w.resets <= now ? 100 : Math.max(0, 100 - w.used) }));

// got: null until it answers, and when the agent service is too old to say
export function useUsage(provider, turn) {
  const [got, setGot] = useState(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    let stale = false;
    const look = () => {
      setNow(Date.now());
      if (document.hidden) return;
      agentApi(`usage?provider=${provider}`).then((d) => { if (!stale) setGot({ provider, windows: d.windows }); },
        (e) => { if (!stale) setGot(e.message === 'Not found.' ? null : { provider, error: e.message }); }); // an older agent service has no usage
    };
    look();
    const timer = setInterval(look, 60_000);
    return () => { stale = true; clearInterval(timer); };
  }, [provider, turn]);

  return { got: got?.provider === provider ? got : null, now };
}

// onSignIn: where Codex is signed in again, offered when that is what is wrong
export const UsageProblem = ({ error, onSignIn }) => {
  const signedOut = onSignIn && /codex login/.test(error);
  return <div className="flex flex-col items-start gap-2"><p className="text-sm text-muted-foreground wrap-anywhere">{signedOut ? 'You are signed out of Codex.' : error}</p>
    {signedOut && <Button size="sm" variant="outline" className="max-md:min-h-11" onClick={onSignIn}>Sign in to Codex</Button>}</div>;
};

// a window as the status bar says it
export const leftOf = (w) => `${w.left}% left ${{ '5 hours': 'these 5 hours', Week: 'this week' }[w.label] || `(${w.label})`}`;

// the meters themselves: one per window, with how much is left and when it resets
export function Meters({ provider, got, now, compact }) {
  const windows = windowsOf(got, now);
  return <aside className={compact ? 'usage flex flex-col gap-2 p-2 text-xs text-muted-foreground' : STRIP} aria-label={`${PROVIDERS[provider]} usage`}>
    {got.error ? <p className="min-w-0 truncate" title={got.error}>{got.error}</p>
      : !windows.length ? <p>This account reports no limits.</p>
        : windows.map((w) => <div key={w.label} className="usage-window" title={w.resets ? `Resets in ${resetsIn(w.resets, now)}, ${clock(w.resets)}` : undefined}>
          <Progress value={w.left} className={cn('flex-nowrap items-center gap-2 whitespace-nowrap **:data-[slot=progress-track]:order-2 **:data-[slot=progress-track]:w-14', !compact && '@max-6xl:**:data-[slot=progress-track]:hidden', tone(w.left))} aria-valuetext={`${w.left}% left`}>
            <ProgressLabel className="order-1 text-xs font-normal">{w.label}</ProgressLabel>
            <span className="order-3 tabular-nums">{w.left}% left{w.resets > now && <span className={compact ? '' : '@4xl:@max-6xl:hidden'}>, resets in {resetsIn(w.resets, now)}</span>}</span>
          </Progress>
        </div>)}
  </aside>;
}

// turn: changes when a reply finishes, which is when the numbers move. compact: one line ("Claude: 15% left this week", the window nearest its end) that opens the meters.
export default function UsageBar({ provider, turn, compact }) {
  const { got, now } = useUsage(provider, turn);
  if (!got || !METERED.includes(provider)) return null;
  const windows = windowsOf(got, now);
  const meters = <Meters provider={provider} got={got} now={now} compact={compact}/>;
  if (!compact) return meters;
  const tightest = windows.reduce((a, b) => (b.left < a.left ? b : a), windows[0]);
  return <DropdownMenu>
    <DropdownMenuTrigger render={<button type="button"/>} className={cn('usage-compact flex h-full items-center gap-1 px-1.5 tabular-nums hover:bg-accent')} title={windows.map((w) => `${w.label}: ${w.left}% left`).join(', ')}>
      {PROVIDERS[provider]}: {got.error ? 'usage unavailable' : tightest ? <span className={cn(tightest.left <= 20 && 'text-destructive')}>{leftOf(tightest)}</span> : 'no limits'}
    </DropdownMenuTrigger>
    <DropdownMenuContent className="w-auto" align="start" side="top">{meters}</DropdownMenuContent>
  </DropdownMenu>;
}
