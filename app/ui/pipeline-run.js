'use client';

// One pipeline run: its live view, the log of the step you choose, and what you can do with it. Only the OK here starts a deploy.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, Check, CircleAlert, Clock, LoaderCircle, X } from 'lucide-react';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Problem, Rows } from './forms';
import LiveView from './live-view';
import { agentApi } from '../../lib/chat';
import { failureIn, RUN_STATES, runGraph, took } from '../../lib/pipeline';

const LOOK = { waiting: [Clock, 'text-muted-foreground'], working: [LoaderCircle, 'text-primary'], needs: [CircleAlert, 'text-warning'], done: [Check, 'text-success'], failed: [X, 'text-destructive'] };
const ACTIVE = ['queued', 'preparing', 'checking', 'quiet', 'deploying']; // something runs, and can be stopped
const tall = 'max-md:min-h-11';

export function RunState({ state }) {
  const [word, look] = RUN_STATES[state] || [state, 'waiting'];
  const [Icon, tone] = LOOK[look];
  return <span className={`run-state flex items-center gap-1 font-medium ${tone}`}><Icon className={`size-3.5 shrink-0 ${look === 'working' ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true"/>{word}</span>;
}

// follows the end while you are there; scroll up and it stays put
function Log({ name, text }) {
  const ref = useRef(null), stuck = useRef(true);
  const [away, setAway] = useState(false);
  useEffect(() => { if (stuck.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [text]);
  const end = () => { ref.current.scrollTop = ref.current.scrollHeight; };
  return <div className="relative"><pre ref={ref} tabIndex={0} role="log" aria-live="off" aria-label={`Log of ${name}`} onScroll={(e) => { const el = e.currentTarget; stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; setAway(!stuck.current); }}
    className="run-log max-h-64 overflow-auto rounded-lg border bg-muted/40 p-2 font-mono text-xs break-words whitespace-pre-wrap outline-none focus-visible:ring-3 focus-visible:ring-ring">{text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '') || 'Nothing written yet.'}</pre>
    {away && <Button size="sm" variant="secondary" className={`log-latest absolute right-3 bottom-3 border shadow-sm ${tall}`} onClick={end}><ArrowDown/>Latest</Button>}</div>;
}

// what a failed step says went wrong, marked, and the way to the rest
function Excerpt({ step, onFull }) {
  const { lines, at, cut } = failureIn(step.log);
  return <><pre tabIndex={0} role="log" aria-live="off" aria-label={`Log of ${step.name}`} className="run-log max-h-64 overflow-auto rounded-lg border bg-muted/40 p-2 font-mono text-xs break-words whitespace-pre-wrap outline-none focus-visible:ring-3 focus-visible:ring-ring">
    {step.log.trim() ? lines.map((l, i) => <span key={i} className={i === at ? 'run-wrong -mx-2 block bg-destructive/10 px-2 font-semibold text-destructive' : 'block'}>{l || ' '}</span>) : 'Nothing written.'}</pre>
    {cut && <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><span>{at < 0 ? 'The last lines of its log.' : 'From where its log first shows a failure.'}</span><Button size="sm" variant="outline" className={tall} onClick={onFull}>Show full log</Button></div>}</>;
}

// the OK, as Merge asks: what goes out, and a button that names it
function DeployDialog({ id, open, onOpenChange, onDone }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    if (!open) return;
    setD(null); setProblem('');
    agentApi(`pipelines/${id}?ok=1`).then(setD, (e) => setProblem(e.message));
  }, [open, id]);
  const give = async (when) => {
    setBusy(true); setProblem('');
    try { await agentApi(`pipelines/${id}/ok`, { when }); onOpenChange(false); }
    catch (e) { setProblem(e.message); }
    setBusy(false); onDone();
  };
  const live = d?.state === 'waiting';
  return <AlertDialog open={open} onOpenChange={onOpenChange}>
    <AlertDialogContent className="deploy-dialog max-h-[90dvh] overflow-y-auto">
      <AlertDialogHeader>
        <AlertDialogTitle className="wrap-anywhere">{d ? `Deploy ${d.label}?` : 'Deploy'}</AlertDialogTitle>
        <AlertDialogDescription className="wrap-anywhere">{d ? <>Commit <code>{d.sha.slice(0, 7)}</code>, built and tested.</> : !problem && 'Reading the run…'}</AlertDialogDescription>
      </AlertDialogHeader>
      {!d && !problem && <Rows/>}
      {d && !live && <p className="text-sm">This run is not waiting for your OK any more.</p>}
      {live && <div className="flex min-w-0 flex-col gap-3 text-sm">
        <div><h4 className="text-xs font-semibold text-muted-foreground">Pull requests since the last deploy</h4>
          {d.prs.length ? <ul>{d.prs.map((p) => <li key={p.pr} className="wrap-anywhere"><a className="underline" href={p.pr} target="_blank" rel="noopener noreferrer">{p.n ? `#${p.n} ` : ''}{p.title}</a></li>)}</ul> : <p>None recorded.</p>}</div>
        <div><h4 className="text-xs font-semibold text-muted-foreground">It runs, in the project’s folder</h4>
          <ol className="flex flex-col gap-1">{d.deploy.map((s, i) => <li key={i}>{s.name}<pre className="max-h-24 overflow-auto rounded bg-muted/40 p-1 font-mono text-xs break-words whitespace-pre-wrap">{s.command}</pre></li>)}</ol></div>
        {d.warnings.map((w) => <p key={w} className="flex gap-1 wrap-anywhere text-warning"><CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true"/>{w}</p>)}
        {d.restarts && <div><h4 className="text-xs font-semibold text-muted-foreground">This restarts Homebot</h4>
          {d.working.length ? <><p>Working now, and stopped by a restart:</p><ul className="list-disc pl-4">{d.working.map((w, i) => <li key={i} className="wrap-anywhere">{w}</li>)}</ul></> : <p>Nothing is working now. It still waits if something starts before the restart.</p>}</div>}
        {d.line && <p className="wrap-anywhere text-warning">{d.line}</p>}
      </div>}
      <Problem>{problem}</Problem>
      <AlertDialogFooter>
        <AlertDialogCancel>{live ? 'Cancel' : 'Close'}</AlertDialogCancel>
        {live && d.working.length > 0 && <Button variant="outline" onClick={() => give('now')} disabled={busy} className="h-auto min-h-8 whitespace-normal">Deploy now</Button>}
        {live && <Button busy={busy} onClick={() => give('quiet')} disabled={busy} className="h-auto min-h-8 whitespace-normal">{d.working.length ? 'Deploy when they are quiet' : `Deploy ${d.label}`}</Button>}
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

// onOpen(ticket id): where a newer run's ticket is
export default function RunView({ id, onOpen, onChanged }) {
  const [shown, setShown] = useState(id); // a newer run can be looked at in place
  const [run, setRun] = useState(null);
  const [chosen, setChosen] = useState('');
  const [asking, setAsking] = useState(''); // '' | 'ok' | 'stop'
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const load = useCallback(() => agentApi(`pipelines/${shown}${chosen ? `?step=${chosen}` : ''}`).then((r) => { setRun(r); setError(''); }, (e) => setError(e.message)), [shown, chosen]);
  const active = !run || ACTIVE.includes(run.state);
  useEffect(() => { load(); const t = setInterval(load, active ? 2000 : 5000); return () => clearInterval(t); }, [load, active]);
  useEffect(() => { if (!active) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [active]);
  if (!run || run.id !== shown) return error ? <Problem onRetry={load}>{error}</Problem> : <Rows n={2} className="h-10"/>;

  const act = async (what) => {
    setBusy(true); setError('');
    try {
      const { run: after } = await agentApi(`pipelines/${run.id}/${what === 'now' ? 'ok' : what}`, what === 'now' ? { when: 'now' } : {});
      if (what === 'again') { setShown(after.id); setChosen(''); } else await load();
      onChanged?.();
    } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const graph = runGraph(run, Math.max(now, run.created));
  const pick = (n) => (n.step ? () => setChosen(chosen === n.step ? '' : n.step) : n.id === 'ok' && run.state === 'waiting' ? () => setAsking('ok') : undefined);
  const nodes = graph.nodes.map((n) => ({ ...n, onOpen: pick(n), selected: n.step ? chosen === n.step : undefined }));
  const step = run.steps.find((s) => s.id === chosen);
  const failed = run.steps.filter((s) => s.state === 'failed' && s.id !== chosen);
  const total = run.steps.reduce((ms, s) => ms + (s.started ? (s.ended || Math.max(now, s.started)) - s.started : 0), 0);
  // a deploy that waits for quiet before its restart has already changed things
  const deploying = run.state === 'deploying' || (run.state === 'quiet' && run.steps.some((s) => s.group === 'deploy' && s.state === 'done'));

  return <div className="run-view flex min-w-0 flex-col gap-2">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span role="status"><RunState state={run.state}/></span>
      {total > 0 && <span className="text-xs text-muted-foreground tabular-nums">{took(total)}</span>}
      {run.pr && <a className="text-xs text-primary underline" href={run.pr} target="_blank" rel="noopener noreferrer">Pull request of this run</a>}
      <span className="flex-1"/>
      {run.state === 'waiting' && <Button size="sm" className={tall} onClick={() => setAsking('ok')}>Deploy…</Button>}
      {run.state === 'quiet' && <Button size="sm" className={tall} disabled={busy} onClick={() => act('now')}>Deploy now</Button>}
      {ACTIVE.includes(run.state) && <Button size="sm" variant="outline" className={tall} disabled={busy} onClick={() => (deploying ? setAsking('stop') : act('stop'))}>Stop</Button>}
      {['failed', 'stopped'].includes(run.state) && <Button size="sm" variant="outline" className={tall} disabled={busy} onClick={() => act('again')}>Run again</Button>}
    </div>
    {shown !== id && <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">Showing the newer run{run.n ? `, #${run.n} ${run.title}` : ''}.<Button size="xs" variant="ghost" className={tall} onClick={() => { setShown(id); setChosen(''); }}>Back</Button></p>}
    {run.line && <p className="text-sm break-words text-muted-foreground">{run.line}</p>}
    {run.next && <p className="flex flex-wrap items-center gap-2 text-sm"><Button size="sm" variant="outline" className={tall} onClick={() => { setShown(run.next.id); setChosen(''); }}>See the newer run</Button>
      {run.next.ticket && onOpen && <Button size="sm" variant="ghost" className={tall} onClick={() => onOpen(run.next.ticket)}>Open #{run.next.n}</Button>}</p>}
    <Problem>{error}</Problem>
    <LiveView nodes={nodes} links={graph.links} label="Pipeline run"/>
    {failed.map((s) => <div key={s.id} className="flex flex-col gap-1"><p className="text-sm break-words text-destructive">{s.line || `${s.name} failed.`}</p>
      <Excerpt step={s} onFull={() => setChosen(s.id)}/></div>)}
    {step && <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2"><h3 className="min-w-0 flex-1 truncate text-xs font-semibold">{step.name}</h3><Button size="xs" variant="ghost" className={tall} onClick={() => setChosen('')}>Close log</Button></div>
      {step.state === 'failed' && step.line && <p className="text-sm break-words text-destructive">{step.line}</p>}
      <Log key={step.id} name={step.name} text={step.log}/></div>}
    <DeployDialog id={run.id} open={asking === 'ok'} onOpenChange={(o) => !o && setAsking('')} onDone={() => { load(); onChanged?.(); }}/>
    <AlertDialog open={asking === 'stop'} onOpenChange={(o) => !o && setAsking('')}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Stop the deploy?</AlertDialogTitle><AlertDialogDescription>It may leave {run.label} half deployed.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Keep going</AlertDialogCancel><Button variant="destructive" onClick={() => { setAsking(''); act('stop'); }}>Stop the deploy</Button></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}
