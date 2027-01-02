'use client';

// What the agent did: one compact row per tool, and a long run of them folded into one line.
import { useEffect, useRef, useState } from 'react';
import { Bot, Brain, Check, ChevronRight, Download, FilePen, FileText, Globe, ListTodo, Plug, Search, SquareTerminal, Wrench, X } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from '@/components/ui/trace';
import { Diff } from './chat-controls';
import { agentStats, shortened, toolKind } from '../../lib/chat';

const KINDS = {
  shell: [SquareTerminal, 'text-shell'], edit: [FilePen, 'text-codex'], read: [FileText, 'text-link'], search: [Search, 'text-[var(--syn-control)]'],
  web: [Globe, 'text-codex'], task: [ListTodo, 'text-claude'], mcp: [Plug, 'text-codex'], other: [Wrench, 'text-muted-foreground'],
};
const folderName = (p) => p.split('/').filter(Boolean).pop() || p;
const ROW = 'w-full gap-2 border bg-card px-2.5 py-1.5 font-mono text-xs hover:bg-accent';

function Status({ status }) {
  if (status === 'running') return <Spinner className="size-3.5"/>;
  return status === 'error' ? <X className="size-3.5 text-destructive" aria-label="Failed"/> : <Check className="size-3.5 text-success" aria-label="Done"/>;
}

// the agent's own bookkeeping tools, said as what they did
const PLAIN = { TodoWrite: 'Updated the plan', TaskCreate: 'Added a task', TaskUpdate: 'Updated a task', ExitPlanMode: 'Proposed a plan' };
// Homebot's UI tools, by tool name (Claude says mcp__homebot__show_table, Codex "homebot: show_table")
const SHOWED = { show_image: 'Showed pictures', show_diagram: 'Showed a diagram', show_table: 'Showed a table', show_chart: 'Showed a chart', show_card: 'Showed a card',
  ask_choice: 'Asked you to choose', ask_confirm: 'Asked you to confirm', ask_form: 'Asked you to fill in a form' };

export function Tool({ item, cwd, onFile, relFor }) {
  const [Icon, tone] = KINDS[toolKind(item.name)];
  const plain = PLAIN[item.name] || SHOWED[item.ui?.tool];
  return <Trace className={`msg-tool ${item.status}`}>
    <TraceCollapsible>
      <TraceCollapsibleTrigger className={ROW}>
        <TraceLine status={item.status === 'running' ? 'running' : undefined} className="min-w-0 flex-1 text-xs">
          <TraceIcon className={tone}><Icon/></TraceIcon>
          <TraceTitle>{plain ? <b className="font-semibold text-accent-foreground">{plain}</b> : <><b className="font-semibold text-accent-foreground">{item.name}</b> <span title={item.summary}>{shortened(item.summary, cwd)}</span></>}</TraceTitle>
        </TraceLine>
        <Status status={item.status}/>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        {item.diff && <Diff text={item.diff} className="max-h-72"/>}
        {(item.output || !item.diff) && <pre className="max-h-72 overflow-auto font-mono text-xs whitespace-pre-wrap">{item.output || (item.status === 'running' ? 'Running…' : 'No output.')}</pre>}
      </TraceCollapsibleContent>
    </TraceCollapsible>
    {item.files.map((f) => { const open = onFile(f); if (open && item.status === 'ok' && toolKind(item.name) === 'edit') return <FileChip key={f} path={f} open={open} download={relFor(f)}/>;
      return open && <Button key={f} variant="outline" size="xs" className="tool-file w-fit font-mono" onClick={open}><FileText data-icon="inline-start"/>{folderName(f)}</Button>; })}
  </Trace>;
}

export function Thinking({ item }) {
  return <Trace className="msg-thinking"><TraceCollapsible>
    <TraceCollapsibleTrigger className="text-xs"><TraceLine className="text-xs italic"><TraceIcon><Brain/></TraceIcon><TraceTitle>Thinking</TraceTitle></TraceLine></TraceCollapsibleTrigger>
    <TraceCollapsibleContent><p className="text-sm whitespace-pre-wrap">{item.text}</p></TraceCollapsibleContent>
  </TraceCollapsible></Trace>;
}

// a file the reply changed: read it here or take a copy
function FileChip({ path, open, download }) {
  return <div className="file-chip flex w-fit max-w-full items-center gap-3 rounded-lg border bg-muted/40 px-3 py-1.5 text-sm">
    <FileText className="size-4 shrink-0" aria-hidden="true"/>
    <b className="truncate font-semibold">{folderName(path)}</b>
    <button type="button" className="shrink-0 cursor-pointer text-link hover:underline" onClick={open}>Open</button>
    <a className="shrink-0 text-link hover:underline" href={`/api/raw?path=${encodeURIComponent(download)}&download=1`} download={folderName(path)}>Download</a>
  </div>;
}

// open while it is happening, folded once the reply has moved on
export function Steps({ items, live, summary, onFile, relFor, children }) {
  const [chosen, setChosen] = useState(null);
  const open = chosen ?? live;
  const box = useRef(null);
  // unfolds this and the first step that failed, and goes there
  const showFailed = () => {
    setChosen(true);
    requestAnimationFrame(() => {
      const step = box.current?.querySelector('.msg-tool.error'), head = step?.querySelector('button');
      if (head?.getAttribute('aria-expanded') === 'false') head.click();
      head?.focus({ preventScroll: true }); step?.scrollIntoView({ block: 'nearest' });
    });
  };
  const failed = items.filter((i) => i.status === 'error').length;
  const changed = [...new Set(items.filter((i) => i.kind === 'tool' && i.status === 'ok' && toolKind(i.name) === 'edit').flatMap((i) => i.files || []))]
    .map((path) => ({ path, open: onFile(path), download: relFor(path) })).filter((f) => f.open);
  return <div ref={box} className="msg-steps flex flex-col gap-1.5">
    <div className="flex max-w-full flex-wrap items-center gap-x-1"><Button variant="ghost" size="sm" className="w-fit max-w-full justify-start text-muted-foreground" aria-expanded={open} onClick={() => setChosen(!open)}>
      <ChevronRight data-icon="inline-start" className={cn('transition-transform', open && 'rotate-90')}/>
      <span className="truncate">{summary}</span>
    </Button>{failed > 0 && <Button variant="ghost" size="sm" className="steps-failed text-destructive underline underline-offset-4 hover:text-destructive" onClick={showFailed}>{failed} failed</Button>}</div>
    {open && <div className="flex flex-col gap-1.5 border-l pl-3">{children}</div>}
    {!open && changed.map((f) => <FileChip key={f.path} {...f}/>)}
  </div>;
}

// a subagent: what it was asked, what it is doing, every step it took and what it answered
export function AgentCard({ item, inside, draw, onStop, onLoad }) {
  const [open, setOpen] = useState(false);
  // what it did is not sent until the card is opened (and again after a reconnect)
  const missing = !!item.inside && !item.inside.loaded;
  useEffect(() => { if (open && missing) onLoad(item.id); }, [open, missing]); // eslint-disable-line react-hooks/exhaustive-deps
  const running = item.status === 'running';
  const answered = inside.some((i) => i.kind === 'assistant');
  return <Trace className={`msg-agentcall ${item.status} rounded-lg border border-l-2 border-l-claude bg-muted/40`}>
    <TraceCollapsible open={open} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger className="w-full gap-2 px-2.5 py-2 text-left font-mono text-xs hover:bg-accent">
        <Bot className="size-4 shrink-0 text-claude" aria-hidden="true"/>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate"><b className="font-semibold text-accent-foreground">{item.agent.type}</b> {item.summary}</span>
          <span className={cn('truncate text-muted-foreground', running && item.agent.activity && 'text-link')}>{[agentStats(item, inside), running ? item.agent.activity || 'working' : ''].filter(Boolean).join(' · ')}</span>
        </span>
        <Status status={item.status}/>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <div className="flex flex-col gap-1.5 px-2.5 pb-2.5">
          {item.agent.prompt && <pre className="agent-prompt max-h-32 overflow-auto rounded-md border border-dashed p-2 font-mono text-xs whitespace-pre-wrap text-muted-foreground">{item.agent.prompt}</pre>}
          {missing && <p className="text-xs text-muted-foreground" role="status">Loading what it did…</p>}
          {inside.map((i) => <div key={i.id}>{draw(i)}</div>)}
          {!answered && item.output && <pre className="max-h-72 overflow-auto font-mono text-xs whitespace-pre-wrap">{item.output}</pre>}
          {!missing && !inside.length && !item.output && <p className="text-xs text-muted-foreground">Nothing to show yet.</p>}
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
    {running && item.agent.task && onStop && <Button variant="outline" size="xs" className="mx-2.5 mb-2 w-fit" onClick={() => onStop(item.agent.task)}>Stop subagent</Button>}
  </Trace>;
}
