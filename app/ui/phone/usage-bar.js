'use client';

// The phone chat's thin 5-hour bar: its red fill is the share of the window LEFT (full = all left, none = nothing left).
import { useUsage, windowsOf } from '../usage';

const at = (t) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

// nothing at all until the window is known: not loaded, errored, or no 5-hour window for this provider
export default function FiveHourBar({ provider, turn }) {
  const { got, now } = useUsage(provider, turn);
  const w = got && !got.error && windowsOf(got, now).find((x) => x.label === '5 hours');
  if (!w || !Number.isFinite(w.left)) return null;
  return <div className="five-hour-bar flex shrink-0 flex-col" role="meter" aria-label="5-hour usage left" aria-valuemin={0} aria-valuemax={100} aria-valuenow={w.left}>
    <div className="five-hour-track h-[3px] w-full overflow-hidden bg-border"><div className="five-hour-fill h-full bg-gradient-to-r from-red-700 to-red-400" style={{ width: `${w.left}%` }}/></div>
    <p className="five-hour-label self-end px-3 pt-0.5 text-[11px] text-muted-foreground tabular-nums">5h {w.left}% left{w.resets > now && ` · resets ${at(w.resets)}`}</p>
  </div>;
}
