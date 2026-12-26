'use client';

// Quick commands: the saved list, on the server so phone and desktop share it. A tap types one and never presses Enter.
import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { agentApi } from '../../lib/chat';
import { quickProblem } from '../../lib/quick';

export function useQuick(cwd, project) {
  const [quick, setQuick] = useState({ mine: [], project: null });
  const load = () => agentApi(`quick?${new URLSearchParams({ cwd: cwd || '', project: project || '' })}`).then(setQuick);
  return { quick, load, all: [...(quick.project?.commands || []), ...quick.mine] };
}

const hold = (e) => e.preventDefault(); // a tap on the list leaves focus, and so the phone keyboard, where it is

// onType(text): puts a terminal command on the terminal's line
export default function QuickCommands({ open, onClose, phone, quick, load, onType }) {
  const [form, setForm] = useState(null); // { id?, label, kind, text, project }
  const [error, setError] = useState('');
  const [sure, setSure] = useState(''); // the id whose remove was tapped once
  const [Root, Content, Header, Title, Description] = phone ? [Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription] : [Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription];
  const close = () => { setForm(null); setError(''); setSure(''); onClose(); };
  const change = (body) => agentApi('quick', body).then(load).then(() => { setForm(null); setError(''); setSure(''); }, (e) => setError(e.message));
  const set = (field) => (value) => setForm((f) => ({ ...f, [field]: value }));
  function save(e) {
    e.preventDefault();
    const wrong = quickProblem(form);
    if (wrong) setError(wrong); else change(form);
  }

  const groups = [
    quick.project && { title: `Project: ${quick.project.label}`, project: quick.project.id, list: quick.project.commands, canEdit: quick.project.canEdit },
    { title: 'All my projects', project: '', list: quick.mine, canEdit: true },
  ].filter(Boolean);
  const choice = (field, value, label) => <Button type="button" size="sm" variant={form[field] === value ? 'default' : 'outline'} aria-pressed={form[field] === value} onClick={() => set(field)(value)}>{label}</Button>;

  return <Root open={open} onOpenChange={(next) => !next && close()}>
    <Content className="quick-commands max-h-[75dvh] overflow-y-auto" {...(phone ? { side: 'bottom', initialFocus: false } : {})} finalFocus={false}>
      <Header className={phone ? 'pb-0' : undefined}><Title>Quick commands</Title><Description>A tap types a command into the terminal. You press Enter.</Description></Header>
      <div className={`flex min-w-0 flex-col gap-3 ${phone ? 'px-4 pb-4' : ''}`}>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        {form ? <form className="flex flex-col gap-2" onSubmit={save}>
          <Input aria-label="Label" placeholder="Label" value={form.label} maxLength={40} onChange={(e) => set('label')(e.target.value)}/>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Kind">{choice('kind', 'terminal', 'Terminal command')}{choice('kind', 'chat', 'Chat message')}</div>
          {form.kind === 'chat'
            ? <Textarea aria-label="Text" placeholder="Message" value={form.text} maxLength={1000} onChange={(e) => set('text')(e.target.value)}/>
            : <Input aria-label="Text" placeholder="Command" className="font-mono" value={form.text} maxLength={1000} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => set('text')(e.target.value)}/>}
          {!form.id && quick.project?.canEdit && <div className="flex flex-wrap gap-2" role="group" aria-label="Where">{choice('project', quick.project.id, 'This project')}{choice('project', '', 'All my projects')}</div>}
          <p className="text-xs text-muted-foreground">Do not store passwords or keys here.{form.project ? ' Everyone who can see the project sees it.' : ''}</p>
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => { setForm(null); setError(''); }}>Cancel</Button><Button type="submit">Save</Button></div>
        </form> : <>
          {groups.map((g) => g.list.length > 0 && <section key={g.project} className="flex flex-col gap-1">
            <h3 className="text-xs text-muted-foreground">{g.title}</h3>
            {g.list.map((c) => <div key={c.id} className="flex items-center gap-1">
              <Button variant="outline" className="h-auto min-h-11 min-w-0 flex-1 flex-col items-start gap-0 py-1.5 text-left md:min-h-9" disabled={c.kind !== 'terminal'} onPointerDown={hold} onClick={() => { close(); onType(c.text); }}>
                <span className="max-w-full truncate">{c.label}</span>
                <span className="max-w-full truncate font-mono text-xs font-normal text-muted-foreground">{c.kind === 'chat' ? `Chat message: type / in a chat` : c.text}</span>
              </Button>
              {g.canEdit && <Button variant="ghost" size="icon-sm" aria-label={`Edit ${c.label}`} onClick={() => setForm({ ...c, project: g.project })}><Pencil/></Button>}
              {g.canEdit && <Button variant={sure === c.id ? 'destructive' : 'ghost'} size={sure === c.id ? 'sm' : 'icon-sm'} aria-label={`Remove ${c.label}`} onClick={() => (sure === c.id ? change({ remove: c.id, project: g.project }) : setSure(c.id))}>{sure === c.id ? 'Remove?' : <Trash2/>}</Button>}
            </div>)}
          </section>)}
          {!groups.some((g) => g.list.length) && <p className="text-sm text-muted-foreground">Nothing saved yet.</p>}
          <Button variant="secondary" onClick={() => { setError(''); setForm({ label: '', kind: 'terminal', text: '', project: quick.project?.canEdit ? quick.project.id : '' }); }}><Plus data-icon="inline-start"/>Add command</Button>
        </>}
      </div>
    </Content>
  </Root>;
}
