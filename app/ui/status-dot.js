import { cn } from 'cn';

// each state has its own shape as well as its colour
const TONE = {
  running: 'animate-spin border-2 border-sidebar-primary border-t-transparent', // open ring, turning
  asking: 'size-2.5 rounded-none bg-warning [clip-path:polygon(50%_0,100%_50%,50%_100%,0_50%)]', // diamond
  finished: 'size-2.5 rounded-none bg-success [clip-path:polygon(0_55%,18%_37%,38%_57%,82%_12%,100%_30%,38%_92%)]', // tick
  failed: 'size-2.5 rounded-none bg-destructive [clip-path:polygon(20%_0,50%_30%,80%_0,100%_20%,70%_50%,100%_80%,80%_100%,50%_70%,20%_100%,0_80%,30%_50%,0_20%)]', // cross
  scheduled: 'bg-transparent ring-1 ring-muted-foreground',
};
const WORDS = { running: 'Running', asking: 'Needs you', finished: 'Finished', failed: 'Failed', scheduled: 'Scheduled' };

// said: the dot is the only sign of the state here, so it says it
export default function StatusDot({ state = '', said, className, ...props }) {
  const label = props['aria-label'] ?? (said ? WORDS[state] : undefined);
  return <span key={state} className={cn('session-dot size-2 shrink-0 rounded-full', !TONE[state] && 'bg-muted-foreground/40', state, TONE[state], className)} {...props} aria-label={label} role={label ? 'img' : props.role}/>;
}
