'use client';

// A project's pipeline, set up beside the board's workflows: what is built and tested once a pull request is merged, what is
// deployed after your OK, and its last runs. Nothing counts until Save.
import { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowDownUp, ArrowUp, ChevronRight, Play, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Muted, Problem, Rows } from './forms';
import { when } from './apps';
import { Field, Pick, Toggle } from './workflow-editor';
import RunView, { RunState } from './pipeline-run';
import { agentApi } from '../../lib/chat';
import { mayLeave, unsaved } from '../../lib/unsaved';
import { addStep, cannotRun, moveStep, setStep, switchGroup } from '../../lib/pipeline';

const GROUPS = [
  ['check', 'Build and test', 'Runs by itself after a merge, in a clean copy of main. Your project’s folder is not touched.'],
  ['deploy', 'Deploy (after your OK)', 'Runs in the project’s own folder, on main, at exactly the tested commit.'],
];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const tall = 'max-md:min-h-11';
const icon = 'max-md:size-11';

function Editor({ project, onOpen }) {
  const [shown, setShown] = useState('');
  const [s, setS] = useState(null); // { saved, draft, runs }; nothing can be saved over a pipeline that was not read
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState(); // the steps: shown first only while there are none
  const load = useCallback(() => agentApi(`pipelines?project=${encodeURIComponent(project.id)}`).then((d) => {
    // your unsaved edits stay; otherwise a change made elsewhere shows
    setS((now) => ({ saved: d.steps, draft: now && !same(now.draft, now.saved) ? now.draft : d.steps, runs: d.runs, workspaces: !!d.workspaces, server: !!d.server }));
    setOpen((is) => is ?? !d.steps.length);
    setLoadError('');
  }, (e) => setLoadError(e.message)), [project.id]);
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);
  const dirty = !!s && !same(s.draft, s.saved);
  useEffect(() => {
    unsaved(dirty);
    if (!dirty) return;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => { window.removeEventListener('beforeunload', warn); unsaved(false); };
  }, [dirty, s?.draft]);
  if (!s) return loadError ? <Problem onRetry={load}>{loadError}</Problem> : <Rows n={3} className="h-20"/>;

  const { draft, runs, workspaces, server } = s;
  const edit = (change) => setS((now) => ({ ...now, draft: change(now.draft) }));
  const act = async (what, call) => {
    setBusy(what); setError('');
    try { await call(); } catch (e) { setError(e.message); }
    setBusy('');
  };
  const save = () => act('save', async () => {
    const { steps } = await agentApi('pipelines', { project: project.id, steps: draft });
    setS((now) => ({ ...now, saved: steps, draft: same(now.draft, draft) ? steps : now.draft }));
  });
  const run = () => act('run', async () => { await agentApi('pipelines/start', { project: project.id }); await load(); });

  return <div className="flex flex-col gap-4">
    <section aria-label="Last runs" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2"><h3 className="flex-1 font-semibold">Last runs</h3>
        <Button size="sm" variant="outline" className={tall} disabled={dirty || !s.saved.length || !!busy} title={dirty ? 'Save your changes first' : !s.saved.length ? 'Add a step first' : undefined} onClick={run}><Play/>Run now</Button></div>
      <Problem>{error}</Problem>
      {loadError && <Problem onRetry={load}>{loadError}</Problem>}
      {!runs.length && <Muted>None yet.</Muted>}
      <ul className="flex flex-col gap-1">{runs.map((r) => <li key={r.id} className="pipeline-run rounded-lg bg-muted/40 text-sm">
        <button type="button" aria-expanded={shown === r.id} onClick={() => setShown(shown === r.id ? '' : r.id)} className="flex min-h-[var(--row)] w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-3 py-2 text-left hover:bg-accent max-md:min-h-11">
          <RunState state={r.state}/>
          <span className="min-w-0 flex-1 truncate max-md:order-last max-md:basis-full">{r.n ? `#${r.n} ` : ''}{r.title}</span>
          {r.sha && <code className="text-xs">{r.sha.slice(0, 7)}</code>}
          <time className="text-xs text-muted-foreground max-md:ml-auto" dateTime={new Date(r.created).toISOString()}>{when(r.created)}</time>
          {r.line && <span className="basis-full break-words text-xs text-muted-foreground">{r.line}</span>}
        </button>
        {shown === r.id && <div className="p-2"><RunView id={r.id} onOpen={onOpen}/></div>}
      </li>)}</ul>
    </section>
    <Collapsible className="pipeline-edit rounded-xl border" open={open || dirty} onOpenChange={setOpen}>
    <CollapsibleTrigger render={<Button variant="ghost" className="h-11 w-full justify-start [&[data-panel-open]>svg]:rotate-90"/>}><ChevronRight className="transition-transform motion-reduce:transition-none" aria-hidden="true"/>{server ? 'Steps' : 'Edit pipeline'}
      <span className="font-normal text-muted-foreground">{draft.length} {draft.length === 1 ? 'step' : 'steps'}{dirty ? ', not saved yet' : ''}</span></CollapsibleTrigger>
    <CollapsibleContent className="flex flex-col gap-4 p-3">
    {server && <Muted><strong>Runs on the server</strong>, in the folder Homebot runs from. The commands are locked: take HOMEBOT_SERVER_PIPELINE out of agents.env there, restart, save, and put it back.</Muted>}
    {!server && !draft.length && <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed p-3">
      <Muted>A pipeline builds and tests {project.label} once a ticket’s pull request is merged, then waits for your OK to deploy it.</Muted>
      {project.test && <Button size="sm" variant="outline" className={`h-auto min-h-7 max-w-full whitespace-normal break-all text-left ${tall}`} onClick={() => edit((d) => addStep(d, 'check', 'Tests', project.test))}><Plus/>Add its test command, {project.test}, as the first step</Button>}
    </div>}
    {!server && <Muted>{workspaces ? 'Commands run in this project’s workspace, with the project’s secrets as variables. It has no Docker, systemd or sudo, and cannot reach this server.' : 'Commands run on this machine with your rights.'}</Muted>}
    {GROUPS.map(([group, title, where]) => {
      const steps = draft.filter((x) => x.group === group);
      return <section key={group} aria-label={title} className="flex flex-col gap-2">
        <h3 className="font-semibold">{title}</h3>
        <p className="text-xs text-muted-foreground">{server && group === 'deploy' ? 'Runs in the folder Homebot runs from, on main, at exactly the tested commit.' : where}</p>
        {server ? <ol className="flex flex-col gap-2">{steps.map((x) => <li key={x.id} className="pipeline-step flex flex-col gap-1 rounded-lg border p-2 text-sm">
          <span className="font-medium">{x.name}{x.restarts && <span className="font-normal text-muted-foreground"> · restarts Homebot</span>}</span>
          <code className="whitespace-pre-wrap break-all text-xs">{x.command}</code>
        </li>)}</ol> : <><ol className="flex flex-col gap-2">{steps.map((x, i) => {
          const label = x.name || `step ${i + 1}`;
          const set = (change) => edit((d) => setStep(d, x.id, change));
          return <li key={x.id} className="pipeline-step flex flex-col gap-2 rounded-lg border p-2">
            <div className="flex flex-wrap items-end gap-2">
              <Field id={`pl-name-${x.id}`} label="Name" className="min-w-40 flex-1"><Input id={`pl-name-${x.id}`} className={tall} value={x.name} maxLength={40} onChange={(e) => set({ name: e.target.value })}/></Field>
              <div className="flex gap-1">
                <Button size="icon-sm" variant="ghost" className={icon} aria-label={`Move ${label} up`} title="Move up" disabled={!i} onClick={() => edit((d) => moveStep(d, x.id, -1))}><ArrowUp/></Button>
                <Button size="icon-sm" variant="ghost" className={icon} aria-label={`Move ${label} down`} title="Move down" disabled={i === steps.length - 1} onClick={() => edit((d) => moveStep(d, x.id, 1))}><ArrowDown/></Button>
                <Button size="icon-sm" variant="ghost" className={icon} aria-label={`Move ${label} to ${GROUPS.find((g) => g[0] !== group)[1]}`} title="Move to the other group" onClick={() => edit((d) => switchGroup(d, x.id))}><ArrowDownUp/></Button>
                <Button size="icon-sm" variant="ghost" className={icon} aria-label={`Remove ${label}`} title="Remove" onClick={() => edit((d) => d.filter((y) => y.id !== x.id))}><Trash2/></Button>
              </div>
            </div>
            <Field id={`pl-command-${x.id}`} label="Command"><Textarea id={`pl-command-${x.id}`} className="min-h-9 font-mono" rows={1} value={x.command} maxLength={4000} spellCheck={false} autoCapitalize="none" autoCorrect="off" onChange={(e) => set({ command: e.target.value })}/></Field>
            {workspaces && cannotRun(x.command) && <Problem>{cannotRun(x.command)}</Problem>}
            {group === 'deploy' && <Toggle id={`pl-restarts-${x.id}`} label="This restarts Homebot" checked={x.restarts} onChange={(restarts) => set({ restarts })}/>}
          </li>;
        })}</ol>
        <div><Button size="sm" variant="outline" className={tall} disabled={draft.length >= 20} onClick={() => edit((d) => addStep(d, group))}><Plus/>Add {group === 'check' ? 'a build or test' : 'a deploy'} step</Button></div></>}
      </section>;
    })}
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {!server && <Button className={tall} disabled={!dirty || !!busy} onClick={save}>Save</Button>}
        <span role="status" className="text-xs text-muted-foreground">{server ? '' : dirty ? 'Not saved yet.' : s.saved.length ? 'Saved.' : ''}</span>
      </div>
    </div>
    </CollapsibleContent></Collapsible>
  </div>;
}

// run: the one a notice linked to
export default function Pipelines({ projects, initial, run = '', onOpen }) {
  const all = projects.filter((p) => p.cwd);
  const [chosen, setChosen] = useState(initial);
  const project = all.find((p) => p.id === chosen) || all[0];
  if (!project) return <Muted>A pipeline belongs to a project with a folder. Add one first.</Muted>;
  return <div className="pipelines mx-auto flex max-w-3xl flex-col gap-4">
    {run && <RunView key={run} id={run} onOpen={onOpen}/>}
    <Field id="pl-project" label="Project" className="max-w-xs"><Pick id="pl-project" value={project.id} onChange={(id) => mayLeave(() => setChosen(id))} items={all.map((p) => [p.id, p.label])}/></Field>
    <Editor key={project.id} project={project} onOpen={onOpen}/>
  </div>;
}
