'use client';

// Scheduled: a message sent at a time you choose, once or on repeat, to a new chat or the project's latest one.
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Problem, useLast } from './forms';
import useAutoConfirm from './auto-confirm';
import { useWhy } from './me';
import OpencodeSetup from './opencode-setup';
import { cn } from 'cn';
import { agentApi, modesFor, PROVIDERS, startAgent } from '../../lib/chat';
import { dropDraft, keepDraft, readDraft } from '../../lib/drafts';

const pad = (n) => String(n).padStart(2, '0');
// what a datetime-local box holds: the next whole hour, local time
const inBox = (at, minutes) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${minutes ?? pad(d.getMinutes())}`; };
const nextHour = () => inBox(Date.now() + 3_600_000, '00');
const DRAFT = 'schedule'; // the unsent message, kept as a chat's is (lib/drafts.js)
const REPEATS = { once: 'Once', daily: 'Every day', weekdays: 'Weekdays', weekly: 'Every week' };
const pick = (items) => ({ items, content: <SelectContent><SelectGroup>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent> });

const timeOf = (at) => new Date(at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const nextOf = (sc) => {
  const skipped = sc.skipped && `Skipped ${timeOf(sc.skipped.at)}: ${sc.skipped.why}`;
  if (sc.failed) return `Gave up: ${sc.error}`;
  if (sc.repeat === 'once' && skipped) return skipped;
  return [`${timeOf(sc.at)}${sc.repeat === 'once' ? '' : `, ${REPEATS[sc.repeat].toLowerCase()}`}${sc.moved ? ' (moved from the weekend)' : ''}`, skipped, sc.error && `Last try failed: ${sc.error}`].filter(Boolean).join('. ');
};

// what is waiting to be sent: the same list on Home and the phone's Overview. onLater({ edit }): one of them, to change it
export function ScheduleList({ workspace, onLater }) {
  const { schedules = [], loaded } = workspace;
  return <>
    {loaded && !schedules.length && <p className="px-3.5 py-1 text-muted-foreground">Nothing is scheduled.</p>}
    <ul className="flex flex-col">
      {[...schedules].sort((a, b) => a.at - b.at).map((sc) => <li key={sc.id} className="scheduled flex items-start gap-3 px-3.5 py-1.5">
        <button type="button" className="min-w-0 flex-1 cursor-pointer rounded-md text-left hover:underline max-md:min-h-11" aria-label={`Change: ${sc.text.slice(0, 80)}`} onClick={() => onLater({ edit: sc })}>
          <span className="line-clamp-2 text-sm font-semibold wrap-anywhere">{sc.text}</span>
          <span className="block truncate text-xs text-muted-foreground">{sc.chat ? `In the chat “${sc.title}”` : `New ${PROVIDERS[sc.provider]} chat in ${sc.title}`}</span>
          <span className={cn('block text-xs', sc.failed ? 'text-destructive' : 'text-muted-foreground')}>{nextOf(sc)}</span>
          {sc.check && <span className="block text-xs text-muted-foreground wrap-anywhere">Sends only if <code className="font-mono">{sc.check}</code> succeeds</span>}
        </button>
        <Button variant="ghost" size="icon-xs" aria-label={`Cancel: ${sc.text.slice(0, 40)}`} title="Cancel" onClick={() => agentApi('schedules', { remove: sc.id }).then(workspace.refresh, workspace.refresh)}><X/></Button>
      </li>)}
    </ul>
    <div className="px-3.5"><Button variant="outline" size="sm" onClick={() => onLater()}>Schedule a message</Button></div>
  </>;
}

// dialog: { project } to start from one, { edit } to change one, or null. latest: each project's newest chat, by project id
export default function ScheduleDialog({ dialog, projects, latest, ready, onDone }) {
  const [guard, confirmAuto] = useAutoConfirm();
  const shown = useLast(dialog);
  const opener = useRef(null); // gets the keyboard back
  const folders = projects.filter((p) => p.cwd);
  const [project, setProject] = useState('');
  const [target, setTarget] = useState('new');
  const [provider, setProvider] = useState('claude');
  const [mode, setMode] = useState('ask');
  const [text, setText] = useState('');
  const [when, setWhen] = useState(nextHour);
  const [repeat, setRepeat] = useState('once');
  const [check, setCheck] = useState('');
  const noTerminal = useWhy('terminal');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!dialog) { opener.current?.focus(); opener.current = null; return; }
    opener.current = document.activeElement;
    const { edit } = dialog;
    if (edit) {
      setProject(edit.project || folders[0]?.id || ''); setTarget(edit.chat ? 'latest' : 'new'); setText(edit.text); setWhen(inBox(Math.max(edit.at, Date.now() + 60_000))); setRepeat(edit.repeat); setCheck(edit.check || ''); setError(''); setBusy(false);
      setProvider(edit.provider); setMode(edit.mode || 'ask');
      return;
    }
    const first = dialog.project || folders[0]?.id || '';
    setProject(first); setTarget(latest.get(first) ? 'latest' : 'new'); setText(readDraft(DRAFT)); setWhen(nextHour()); setRepeat('once'); setCheck(''); setError(''); setBusy(false);
    setProvider(startAgent('', ready)); setMode('ask');
  }, [dialog]); // eslint-disable-line react-hooks/exhaustive-deps
  // the chat it already goes to stays, also when another has become the project's latest
  const chat = shown?.edit?.chat && shown.edit.project === project ? { id: shown.edit.chat } : latest.get(project);
  const projectItems = pick(folders.map((p) => ({ value: p.id, label: p.label })));
  const modes = pick(modesFor(provider).map(([value, label]) => ({ value, label })));

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await agentApi('schedules', { project, text, at: new Date(when).getTime(), repeat, zone: Intl.DateTimeFormat().resolvedOptions().timeZone, check, ...(dialog.edit ? { replaces: dialog.edit.id } : {}), ...(target === 'latest' && chat ? { chat: chat.id } : { provider, mode }) });
      if (!dialog.edit) dropDraft(DRAFT);
      onDone(true);
    } catch (err) { setError(err.message); setBusy(false); }
  }
  return <Dialog open={!!dialog} onOpenChange={(open) => !open && onDone(null)}>
    <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-md">
      <DialogHeader><DialogTitle>{shown?.edit ? 'Change a scheduled message' : 'Schedule a message'}</DialogTitle><DialogDescription>Sends a message at that time. If the agent needs permission, it waits for you.</DialogDescription></DialogHeader>
      {shown && <form onSubmit={submit}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="later-project">Project</FieldLabel>
            <Select value={project} onValueChange={(id) => { setProject(id); if (!latest.get(id)) setTarget('new'); }} items={projectItems.items}>
              <SelectTrigger id="later-project" className="w-full"><SelectValue/></SelectTrigger>{projectItems.content}
            </Select>
          </Field>
          <Field>
            <FieldLabel>Send to</FieldLabel>
            <ToggleGroup variant="outline" size="sm" value={[target]} onValueChange={([next]) => next && setTarget(next)} aria-label="Send to">
              <ToggleGroupItem value="latest" disabled={!chat} className="aria-pressed:border-sidebar-primary">Its latest chat</ToggleGroupItem>
              <ToggleGroupItem value="new" className="aria-pressed:border-sidebar-primary">A new chat</ToggleGroupItem>
            </ToggleGroup>
          </Field>
          {target === 'new' && <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel>Agent</FieldLabel>
              <Select value={provider} onValueChange={(next) => { setProvider(next); setMode('ask'); }} items={Object.entries(PROVIDERS).map(([value, label]) => ({ value, label }))}>
                <SelectTrigger className="w-full" aria-label="Agent"><SelectValue/></SelectTrigger>
                <SelectContent><SelectGroup>{Object.entries(PROVIDERS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectGroup></SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel>Permissions</FieldLabel>
              <Select value={mode} onValueChange={(next) => guard(provider, next, () => setMode(next))} items={modes.items}><SelectTrigger className="w-full" aria-label="Permissions"><SelectValue/></SelectTrigger>{modes.content}</Select>
            </Field>
          </div>}
          {target === 'new' && <OpencodeSetup provider={provider} cwd={folders.find((p) => p.id === project)?.cwd}/>}
          <Field><FieldLabel htmlFor="later-text">Message</FieldLabel><Textarea id="later-text" value={text} onChange={(e) => { setText(e.target.value); if (!dialog?.edit) keepDraft(DRAFT, e.target.value); }} rows={3} maxLength={4000} required autoFocus/></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field><FieldLabel htmlFor="later-when">When</FieldLabel><Input id="later-when" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} required/></Field>
            <Field>
              <FieldLabel>Repeat</FieldLabel>
              <Select value={repeat} onValueChange={setRepeat} items={Object.entries(REPEATS).map(([value, label]) => ({ value, label }))}>
                <SelectTrigger className="w-full" aria-label="Repeat"><SelectValue/></SelectTrigger>
                <SelectContent><SelectGroup>{Object.entries(REPEATS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectGroup></SelectContent>
              </Select>
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="later-check">Check command (optional)</FieldLabel>
            <Input id="later-check" value={check} onChange={(e) => setCheck(e.target.value)} maxLength={500} disabled={!!noTerminal} autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-describedby="later-check-help"/>
            <FieldDescription id="later-check-help">{noTerminal || 'Sends only if this command succeeds. It runs in the project’s folder, for up to 60 seconds.'}</FieldDescription>
          </Field>
          <Problem>{error}</Problem>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onDone(null)}>Cancel</Button><Button type="submit" busy={busy} disabled={!project}>{shown?.edit ? 'Save' : 'Schedule'}</Button></DialogFooter>
        </FieldGroup>
      </form>}
      {confirmAuto}
    </DialogContent>
  </Dialog>;
}
