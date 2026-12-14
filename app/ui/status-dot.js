import { cn } from 'cn';

const TONE = { running: 'bg-sidebar-primary', asking: 'bg-warning ring-3 ring-warning/25', finished: 'bg-success', failed: 'bg-destructive', scheduled: 'bg-transparent ring-1 ring-muted-foreground' };

export default function StatusDot({ state = '', className, ...props }) {
  return <span className={cn('session-dot size-2 shrink-0 rounded-full bg-muted-foreground/40', state, TONE[state], className)} {...props}/>;
}
