'use client';

import { useCallback, useEffect, useState } from 'react';
import { SquareTerminal } from 'lucide-react';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import SessionRow, { WaitingRow } from './session-row';
import { Problem, ProjectSelect, useLast } from './forms';
import { tmux } from '../../lib/terminal/api';
import { same } from '../../lib/same';
import { wantsHiddenUpdates } from './agents';
import { listAgents, STATE_LABEL } from '../../lib/terminal/agents';

// The session list, polled while the page is visible, or hidden too when it has to notify you. The last list stays on screen through an outage.
export function useSessions() {
  const [state, setState] = useState({ sessions: [], loaded: false, error: '' });
  const refresh = useCallback(async () => {
    try { const next = { sessions: await tmux('/api/sessions'), loaded: true, error: '' }; setState((old) => same(old, next)); }
    catch (e) { setState((old) => same(old, { ...old, error: e.message })); }
  }, []);
  useEffect(() => {
    refresh();
    const timer = setInterval(() => { if (!document.hidden || wantsHiddenUpdates()) refresh(); }, 3000);
    return () => clearInterval(timer);
  }, [refresh]);
  return { ...state, refresh };
}

const folderName = (cwd = '') => cwd.split('/').filter(Boolean).pop() || '/';

// whether terminals are in a workspace of your own, which sleeps when nothing runs in it
export function useWorkspaceTerminals() {
  const [on, setOn] = useState(false);
  useEffect(() => { tmux('/api/workspace').then((r) => setOn(r.workspace), () => {}); }, []);
  return on;
}
export const SLEEPS = 'With no terminal open and nothing running, your workspace sleeps after 30 minutes. Idle terminals then close, and you are offered to reopen them.';

// What a sleep closed, offered back. Shown only where the person is using a terminal anyway: asking wakes the workspace.
export function ClosedTerminals({ className = '', onReopened }) {
  const [closed, setClosed] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { tmux('/api/restore').then((r) => setClosed(r?.sessions?.length ? r.sessions : null), () => {}); }, []);
  async function answer(reopen) {
    setBusy(true); setError('');
    try {
      await tmux('/api/restore', reopen ? { method: 'POST', body: {} } : { method: 'DELETE' });
      setClosed(null);
      if (reopen) onReopened?.();
    } catch (e) { setError(e.message); }
    setBusy(false);
  }
  return closed && <div className={`flex flex-wrap items-center gap-2 text-sm ${className}`} role="status">
    <span className="min-w-40 flex-1 wrap-anywhere">Closed when your workspace slept: {closed.map((s) => s.name).join(', ')}</span>
    <Button type="button" size="sm" variant="ghost" onClick={() => answer(false)} disabled={busy}>Dismiss</Button>
    <Button type="button" size="sm" variant="secondary" onClick={() => answer(true)} disabled={busy}>Reopen</Button>
    <Problem>{error}</Problem>
  </div>;
}

// which group of the list a terminal belongs in, and the agent inside it that says so
export function terminalState(s) {
  const agents = listAgents([s]); // an agent inside says more than the program name
  const agent = agents.find((a) => a.state === 'blocked') || agents[0];
  const group = agent?.state === 'blocked' ? 'needs' : agent?.state === 'working' || s.windows.some((w) => w.running) ? 'working' : 'quiet';
  return { agent, group };
}

export function SessionList({ sessions, active, onOpen, onGo, onRename, onClose }) {
  const list = [...sessions].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })); // a stable order
  return list.map((s) => {
    const win = s.windows.find((w) => w.active) || s.windows[0];
    const { agent, group } = terminalState(s);
    const said = agent && `${agent.agent} ${agent.state === 'blocked' ? 'needs you' : agent.state === 'done' ? 'is done' : `is ${STATE_LABEL[agent.state]}`}`;
    const open = () => (group === 'needs' && onGo ? onGo(agent) : onOpen(s.name)); // a tap goes to the one that is asking
    const common = { key: s.name, name: s.name, icon: SquareTerminal, tone: 'text-shell!', onOpen: open, onRename: () => onRename(s), onClose: () => onClose(s) };
    if (group === 'needs') return <WaitingRow {...common} says={said} command={agent.line}/>;
    return <SessionRow {...common} active={active === s.name} says={agent ? undefined : group === 'working' ? 'working:' : 'idle:'} state={group === 'working' ? 'running' : agent?.state === 'done' ? 'finished' : ''}>
      {agent ? agent.line || said : win?.running ? win.cmd : `Terminal in ${folderName(win?.cwd)}`}
      {agent?.line && <span className="sr-only"> {said}</span>}
    </SessionRow>;
  });
}

// dialog: { type: 'new', cwd?, project? } | { type: 'rename' | 'close', name, project? } | null
export function SessionDialog({ dialog, hostRoot, projects, onDone }) {
  const [name, setName] = useState('');
  const [cwd, setCwd] = useState('');
  const [cmd, setCmd] = useState('');
  const [project, setProject] = useState('');
  const [presets, setPresets] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sleeps = useWorkspaceTerminals();

  useEffect(() => {
    if (!dialog) return;
    setName(dialog.type === 'rename' ? dialog.name : ''); setCwd(dialog.cwd || (sleeps ? '~' : hostRoot)); setCmd(dialog.cmd || ''); setProject(dialog.project || ''); setError(''); setBusy(false);
    if (dialog.type === 'new') tmux('/api/presets').then(setPresets, (e) => setError(e.message));
  }, [dialog, hostRoot, sleeps]);

  async function submit(event) {
    event?.preventDefault();
    setBusy(true); setError('');
    const session = `/api/sessions/${encodeURIComponent(dialog.name || '')}`;
    try {
      if (dialog.type === 'new') {
        const made = await tmux('/api/sessions', { method: 'POST', body: { name: name || undefined, cwd, cmd, project: project || undefined } });
        onDone({ type: 'new', name: made.name });
      } else if (dialog.type === 'rename') {
        if (project !== (dialog.project || '')) await tmux(`${session}/project`, { method: 'POST', body: { project } });
        if (name !== dialog.name) await tmux(`${session}/rename`, { method: 'POST', body: { to: name } });
        onDone({ type: 'rename', from: dialog.name, name });
      } else {
        await tmux(session, { method: 'DELETE' });
        onDone({ type: 'close', from: dialog.name });
      }
    } catch (e) { setError(e.message); setBusy(false); }
  }

  const shown = useLast(dialog);
  const type = shown?.type;
  const cancel = (open) => { if (!open) onDone(null); };
  if (type === 'close') return <AlertDialog open={!!dialog} onOpenChange={cancel}>
    <AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle className="wrap-anywhere">Close {shown.name}?</AlertDialogTitle><AlertDialogDescription>Programs running in this session will stop.</AlertDialogDescription></AlertDialogHeader>
      <Problem>{error}</Problem>
      <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><Button variant="destructive" onClick={submit} disabled={busy}>Close session</Button></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
  const run = [...(shown?.cmd ? [{ value: shown.cmd, label: shown.cmd }] : []), ...(presets.some((p) => p.cmd === '') ? [] : [{ value: 'shell', label: 'Shell' }]), ...presets.map((p) => ({ value: p.cmd || 'shell', label: p.label }))];
  return <Dialog open={!!dialog} onOpenChange={cancel}>
    <DialogContent>
      <DialogHeader><DialogTitle>{type === 'rename' ? 'Rename session' : 'New session'}</DialogTitle></DialogHeader>
      <form onSubmit={submit}>
        <FieldGroup>
          <Field><FieldLabel htmlFor="term-name">Name</FieldLabel><Input id="term-name" value={name} onChange={(e) => setName(e.target.value)} pattern="[\w.\-]{0,64}" required={type === 'rename'} autoFocus
            title="Letters, digits, dot, dash and underscore" placeholder={type === 'new' ? 'Named after the folder' : ''}/></Field>
          {type === 'new' && <>
            <Field><FieldLabel htmlFor="term-folder">Folder</FieldLabel><Input id="term-folder" value={cwd} onChange={(e) => setCwd(e.target.value)} required/></Field>
            <Field><FieldLabel htmlFor="term-run">Run</FieldLabel>
              <Select value={cmd || 'shell'} onValueChange={(v) => setCmd(v === 'shell' ? '' : v)} items={run}>
                <SelectTrigger id="term-run" className="w-full"><SelectValue/></SelectTrigger>
                <SelectContent><SelectGroup>{run.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectGroup></SelectContent>
              </Select>
            </Field>
          </>}
          <Field><FieldLabel htmlFor="term-project">Project</FieldLabel><ProjectSelect id="term-project" value={project} onChange={setProject} projects={projects}/></Field>
          {type === 'new' && sleeps && <p className="text-xs text-muted-foreground">{SLEEPS}</p>}
          {type === 'new' && sleeps && <ClosedTerminals className="rounded-lg border p-2" onReopened={() => onDone(null)}/>}
          <Problem>{error}</Problem>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onDone(null)}>Cancel</Button><Button type="submit" disabled={busy}>{type === 'rename' ? 'Rename' : 'Start session'}</Button></DialogFooter>
        </FieldGroup>
      </form>
    </DialogContent>
  </Dialog>;
}
