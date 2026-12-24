'use client';

// Beside the chat, as in Claude's desktop app: what is running, the plan, what changed and how full the memory is.
import { useCallback, useEffect, useState } from 'react';
import { Brain, Circle, CircleCheck, CircleDot, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { agentApi, changeCounts } from '../../lib/chat';
import { OwnCost } from './costs';

function Section({ title, extra, className = '', children }) {
  return <section className={`flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-sm ${className}`} aria-label={title}>
    <div className="flex items-center justify-between gap-2"><h3 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">{title}</h3>{extra}</div>
    {children}
  </section>;
}
const Muted = ({ children }) => <p className="text-xs text-muted-foreground">{children}</p>;
const PLAN = { completed: [CircleCheck, 'text-success'], in_progress: [CircleDot, 'text-link'] };

// round: changes when a reply finishes, so the figures are read again
export default function SessionPanel({ chatId, live, cwd, round, tasks, plan, drawTask, onReview, onCompact, onMemory, onClose }) {
  const [changes, setChanges] = useState(null);
  const [context, setContext] = useState(null);
  const load = useCallback(() => {
    if (cwd) agentApi(`changes?cwd=${encodeURIComponent(cwd)}`).then(setChanges, () => setChanges(null));
    if (live && chatId) agentApi(`chats/${chatId}/control`, { action: 'context' }).then((d) => setContext(d.result), () => setContext(null));
  }, [cwd, chatId, live]);
  useEffect(() => { load(); }, [load, round]);
  const counts = changeCounts(changes);

  return <div className="session-panel flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2">
    {onClose && <div className="flex items-center justify-between"><span className="px-1 text-sm font-medium">Session</span><Button variant="ghost" size="icon-xs" onClick={onClose} aria-label="Close session panel"><X/></Button></div>}
    <Section title="Tasks" extra={tasks.some((t) => t.status === 'running') && <span className="text-xs text-link">{tasks.filter((t) => t.status === 'running').length} running</span>}>
      {tasks.length === 0 ? <Muted>No subagents or background commands yet.</Muted> : tasks.map((t) => <div key={t.id} className="panel-task">{drawTask(t)}</div>)}
    </Section>
    {(plan.steps.length > 0 || plan.text) && <Section title="Plan">
      {plan.steps.map((s, i) => { const [Icon, tone] = PLAN[s.status] || [Circle, 'text-muted-foreground']; return <div key={i} className="panel-step flex items-start gap-2 text-xs"><Icon className={`mt-0.5 size-3.5 shrink-0 ${tone}`} aria-label={s.status.replace('_', ' ')}/><span className={s.status === 'completed' ? 'text-muted-foreground line-through' : ''}>{s.text}</span></div>; })}
      {plan.text && <pre className="max-h-60 overflow-auto font-mono text-xs whitespace-pre-wrap">{plan.text}</pre>}
    </Section>}
    <Section title="Changes" extra={counts.files > 0 && <span className="font-mono text-xs"><span className="text-success">+{counts.added}</span> <span className="text-destructive">−{counts.removed}</span></span>}>
      <Muted>{!changes ? 'Reading…' : !changes.repo ? 'Not a git repository.' : counts.files ? `${counts.files} uncommitted ${counts.files === 1 ? 'file' : 'files'}.` : 'Nothing changed since the last commit.'}</Muted>
      {counts.files > 0 && <Button variant="outline" size="xs" className="self-start" onClick={onReview}>Review changes</Button>}
    </Section>
    <Section title="Cost"><OwnCost chat={chatId} round={round}/></Section>
    {onMemory && <Button variant="outline" size="xs" className="self-start" onClick={onMemory}><Brain data-icon="inline-start"/>Memory</Button>}
    {live && <Section title="Context" extra={context && <span className="text-xs">{context.percent}%</span>}>
      {context ? <>
        <Progress value={context.percent} aria-label="Context used"/>
        {context.parts.map((p) => <div key={p.id || p.name} className="flex justify-between gap-2 text-xs text-muted-foreground"><span className="truncate">{p.name}</span><span>{p.tokens >= 1000 ? `${Math.round(p.tokens / 1000)}k` : p.tokens}</span></div>)}
        <Button variant="outline" size="xs" className="self-start" onClick={onCompact}>Compact now</Button>
      </> : <Muted>Known after the next reply.</Muted>}
    </Section>}
  </div>;
}
