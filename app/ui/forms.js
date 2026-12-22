'use client';

// What the project, chat and terminal dialogs share.
import { useRef } from 'react';
import { CircleAlert, RefreshCw } from 'lucide-react';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

export function ProjectSelect({ id, value, onChange, projects }) {
  const items = [{ value: 'none', label: 'No project' }, ...projects.map((p) => ({ value: p.id, label: p.label }))];
  return <Select value={value || 'none'} onValueChange={(v) => onChange(v === 'none' ? '' : v)} items={items}>
    <SelectTrigger id={id} className="w-full"><SelectValue/></SelectTrigger>
    <SelectContent><SelectGroup>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}

// Keeps what a dialog was showing while it animates away.
export function useLast(value) {
  const last = useRef(value);
  if (value) last.current = value;
  return last.current;
}

// A short message shows as is; a long or multi-line one (a stack, a server dump) folds under a friendly line. onRetry adds a Retry button.
export const isLong = (m) => typeof m === 'string' && (m.length > 120 || m.includes('\n'));
export const Problem = ({ children, onRetry }) => {
  if (!children) return null;
  const long = isLong(children);
  return <Alert variant="destructive" className="form-error">
    <CircleAlert/>
    {long ? <><AlertTitle>Something went wrong</AlertTitle><AlertDescription><details><summary className="cursor-pointer text-xs opacity-80">Details</summary><pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">{children}</pre></details></AlertDescription></>
      : <AlertDescription>{children}</AlertDescription>}
    {onRetry && <AlertAction><Button size="xs" variant="outline" onClick={onRetry}><RefreshCw data-icon="inline-start"/>Retry</Button></AlertAction>}
  </Alert>;
};

// a line of a settings list, and the small print under one
export const Row = ({ className = '', children }) => <div className={`flex min-h-11 items-center gap-3 rounded-xl border bg-card px-4 py-2 text-sm shadow-xs ${className}`}>{children}</div>;
export const Muted = ({ children }) => <p className="text-sm text-muted-foreground">{children}</p>;

// Placeholder shaped like a list of rows, so the content swaps in without the page jumping.
export const Rows = ({ n = 3, className = 'h-8' }) => <div className="flex flex-col gap-2" role="status" aria-label="Loading">{Array.from({ length: n }, (_, i) => <Skeleton key={i} className={className}/>)}</div>;
