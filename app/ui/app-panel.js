'use client';

// One trigger or step of an app, opened from its canvas: beside it on a desktop, a sheet on a phone.
import { appOutput } from '../../lib/app-state';
import { useEffect, useState } from 'react';
import { MessageCircle, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { useIsMobile } from '../../hooks/use-mobile';
import { Problem } from './forms';
import { addresses, Schedule, SettingsForm, UsedSecrets, Webhook } from './app-forms';
import { agentApi } from '../../lib/chat';
import { took } from '../../lib/canvas';
import { when } from './apps';

const plain = (name) => name.replace(/_/g, ' ');
const BAD = ['FAILED', 'CRASHED'];
const TITLE = { page: 'Page click', schedule: 'Schedule', webhook: 'Webhook', job: 'Background job', hand: 'By hand' };
const shown = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

function Value({ title, step, field, className }) {
  return <section className={`${className} flex min-w-0 flex-col gap-1`} aria-label={title}><h3 className="text-sm font-medium">{title}</h3>
    <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs break-words whitespace-pre-wrap">{step && field in step ? shown(step[field]) : 'Nothing recorded.'}</pre></section>;
}

// sel: { path, trigger } or { path, node, step }; at: which of the run's steps were this node
function Body({ app, graph, run, sel, path, at, onAsk, act, busy }) {
  const step = sel.step ? graph.steps[sel.step] : null;
  const trigger = step ? null : path.triggers.find((t) => t.type === sel.trigger);
  const ran = run && (step ? at.length > 0 : run.name === path.name && run.trigger === sel.trigger);
  const [detail, setDetail] = useState(null);
  const wanted = step && ran ? run.run : '';
  const progress = wanted ? run.steps.map((s) => s.status).join() : '';
  useEffect(() => {
    setDetail(null);
    if (!wanted) return;
    let stale = false;
    agentApi(`apps/${app.id}/runs/${wanted}`).then((d) => { if (!stale) setDetail(d); }, () => { if (!stale) setDetail({ steps: [] }); });
    return () => { stale = true; };
  }, [app.id, wanted, progress]);
  // a step run more than once shows the time it failed, else the last
  const mine = at.map((i) => detail?.steps[i]).filter(Boolean);
  const one = mine.find((s) => BAD.includes(s.state)) || mine.at(-1);
  const error = step ? one?.error : ran ? run.error : '';
  const ms = step ? one?.ms : ran && run.ended ? run.ended - run.started : 0;

  const current = graph.version === app.version; // settings and code are the running version's
  const source = step || path;
  const code = current && source.lines && app.files[source.file]?.split('\n').slice(source.lines[0] - 1, source.lines[1]).join('\n');
  // a flow's arguments are set at its triggers, a step's at the step
  const owner = step ? step.name : path.type === 'flow' ? path.name : '';
  const items = (owner && graph.steps[owner]?.settings || []).map((s) => ({ group: owner, name: s.name, spec: s }));
  const secrets = source.secrets || [];
  const ask = () => {
    const where = step ? `the step “${plain(step.name)}” (function ${step.name} in ${step.file}, line ${step.lines[0]})` : `the trigger “${TITLE[sel.trigger]}” of ${path.name} (in ${path.file})`;
    const why = run && (step ? BAD.includes(one?.state) : ran && BAD.includes(run.state)) ? ` It failed in the run ${run.run} on ${when(run.started)}.${error ? appOutput(error) : ' '}Read that run with app_logs.` : '';
    onAsk(`Change my Homebot app “${app.name}” (id ${app.id}), ${where}.${why} First read it with app_get, test your change with app_test, then app_update. What I want changed: `);
  };

  return <div className="app-panel-body flex flex-col gap-4">
    <p className="text-sm text-muted-foreground">{step ? step.description : path.description}</p>
    {!current && <p className="panel-old text-sm text-warning">This is version {graph.version}, as it was then. Show the newest run to see its code and change it.</p>}

    {trigger?.type === 'page' && <section className="flex flex-col gap-1 text-sm" aria-label="Page call"><h3 className="font-medium">Page call</h3>
      <p className="font-mono text-xs">{trigger.method} {trigger.path}</p>
      {app.ui && Object.values(addresses(app)).filter(Boolean).map((url) => <p key={url} className="font-mono text-xs break-all text-muted-foreground">{url}{trigger.path.slice(1)}</p>)}</section>}
    {sel.trigger === 'schedule' && <Schedule key={app.schedules?.[path.name]?.cron || ''} app={app} flow={path.name} title="Schedule" busy={busy} act={act}/>}
    {sel.trigger === 'webhook' && <Webhook app={app} busy={busy} act={act}/>}
    {sel.trigger === 'job' && <p className="text-sm">Started by {trigger?.from.join(', ')}.</p>}
    {sel.trigger === 'hand' && <p className="text-sm">Started with Run, at the top of this screen.</p>}

    <p className="panel-run text-sm">{!run ? 'No run shown.' : !ran ? 'It did not run in the run shown.' : `${BAD.includes(step ? one?.state : run.state) ? 'Failed' : (step ? one?.state : run.state) === 'RUNNING' ? 'Running' : 'Ran'}${ms ? ` in ${took(ms)}` : ''}${at.length > 1 ? `, ${at.length} times` : ''} on ${when(run.started)}.`}</p>
    {error && <p className="panel-error text-sm break-words text-destructive">{error}</p>}
    {step && ran && <div className="@container"><div className="grid gap-2 @sm:grid-cols-2"><Value className="panel-input" title="Input" step={one} field="input"/><Value className="panel-output" title="Output" step={one} field="output"/></div></div>}

    {current && items.length > 0 && <SettingsForm key={owner} app={app} items={items} busy={busy} act={act}/>}
    {secrets.length > 0 && <UsedSecrets app={app} names={secrets} busy={busy} act={act}/>}
    {code && <section className="panel-code flex flex-col gap-1" aria-label="Code"><h3 className="text-sm font-medium">Code<span className="font-mono text-xs font-normal text-muted-foreground"> {source.file}</span></h3>
      <pre className="max-h-80 overflow-auto rounded-md bg-muted p-2 text-xs">{code}</pre></section>}
    <Button className="w-fit" size="sm" variant="outline" onClick={ask}><MessageCircle data-icon="inline-start"/>Change with agent</Button>
  </div>;
}

export default function AppPanel({ app, onSaved, onClose, ...props }) {
  const phone = useIsMobile();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const act = async (name, fn) => { setBusy(name); setError(''); try { await fn(); await onSaved(); } catch (e) { setError(e.message); } finally { setBusy(''); } };
  const { sel } = props;
  const title = sel.step ? plain(sel.step) : `${TITLE[sel.trigger]}: ${props.path.name}`;
  const body = <><Problem>{error}</Problem><Body app={app} act={act} busy={busy} {...props}/></>;
  if (phone) return <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
    <SheetContent side="bottom" className="app-panel max-h-[85dvh] gap-3 p-4">
      <SheetTitle className="pr-8">{title}</SheetTitle>
      <div className="flex min-h-0 flex-col gap-3 overflow-auto">{body}</div>
    </SheetContent>
  </Sheet>;
  return <aside className="app-panel relative w-[28rem] max-w-[55%] shrink-0 border-l" aria-label={title} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
    <div className="absolute inset-0 flex flex-col gap-3 overflow-auto p-3.5">
      <header className="flex items-center gap-2"><h2 className="min-w-0 flex-1 truncate font-semibold">{title}</h2>
        <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}><X/></Button></header>
      {body}
    </div>
  </aside>;
}
