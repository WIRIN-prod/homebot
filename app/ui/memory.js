'use client';

// What the agents remember and the rules they follow for a project: Claude's auto memory, and the rule files (CLAUDE.md, rules folders,
// AGENTS.md), yours and the project's. You can read, edit, add and remove them. Kept in memory only, never in localStorage (they can hold secrets).
import { useEffect, useState } from 'react';
import { Brain, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { agentApi } from '../../lib/chat';
import { saveOver, sure } from './confirm';
import { mayLeave, unsaved } from '../../lib/unsaved';
import { Problem } from './forms';
import { Preview } from './files';

const GROUPS = [['user', 'User'], ['feedback', 'Feedback'], ['project', 'Project'], ['reference', 'Reference'], ['', 'Other']];
const baseName = (p) => p.split('/').filter(Boolean).pop() || p;
const TEMPLATE = '---\nname: \ndescription: \nmetadata:\n  type: feedback\n---\n\n';

export default function MemoryPane({ cwd, nav }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null); // { key, title, body, target: { file } | { rule }, removable, exists }
  const [draft, setDraft] = useState(null); // text being edited
  const [fresh, setFresh] = useState(null); // { kind: 'memory' | 'global' | 'project', name }
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setData(null); setError(''); setOpen(null); setDraft(null); setFresh(null);
    agentApi(`memory?cwd=${encodeURIComponent(cwd)}`).then(setData, (e) => setError(e.message));
  }, [cwd]);
  const dirty = draft != null && draft !== (open.text ?? open.body);
  useEffect(() => {
    if (!dirty) return;
    unsaved(true);
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => { window.removeEventListener('beforeunload', warn); unsaved(false); };
  }, [dirty, draft]);
  const theme = typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light';

  const write = async (target, body, remove = false, was) => {
    setBusy(true);
    try { const d = await saveOver((force) => agentApi('memory', { cwd, ...target, ...(remove ? { remove: true } : { body, ...(force ? {} : { was }) }) }), 'This file'); if (d) setData(d); setError(''); return d; }
    catch (e) { setError(e.message); return null; } finally { setBusy(false); }
  };
  const save = async () => {
    const d = await write(open.target, draft, false, open.exists ? open.text ?? open.body : '');
    if (!d) return;
    const m = open.target.file ? d.memories.find((x) => x.file === open.target.file) : d.instructions.find((x) => x.id === open.target.rule);
    setOpen({ ...open, body: m?.body ?? draft, ...(open.target.file ? { text: m?.text ?? draft } : {}), exists: true }); setDraft(null);
  };
  const remove = () => sure({ title: `Remove ${open.title}?`, text: 'The file is deleted, and agents no longer read it.', action: 'Remove', run: async () => { if (await write(open.target, '', true)) { setOpen(null); setDraft(null); } } });
  const create = () => mayLeave(async () => {
    const name = fresh.name.trim().replace(/\.md$/, '') + '.md';
    const target = fresh.kind === 'memory' ? { file: name } : { rule: `rule:${fresh.kind}:${name}` };
    const body = fresh.kind === 'memory' ? TEMPLATE : '';
    if (await write(target, body)) { setFresh(null); setOpen({ key: fresh.kind + name, title: name, body, target, removable: true, exists: true }); setDraft(body); }
  });

  const row = (key, name, note, item) => <button key={key} type="button" aria-pressed={open?.key === key} onClick={() => mayLeave(() => { setOpen({ key, title: name, ...item }); setDraft(null); })}
    className={`flex min-h-[var(--row)] w-full items-baseline gap-2 rounded-lg px-3 py-1.5 text-left transition-colors hover:bg-accent ${open?.key === key ? 'bg-accent' : ''}`}>
    <span className="shrink-0 font-medium">{name}</span><span className="min-w-0 truncate text-muted-foreground">{note}</span></button>;
  const heading = (label, action, what) => <div className="flex items-center gap-2 px-3 pb-1 pt-2"><div className="min-w-0 flex-1"><h3 className="text-sm font-medium">{label}</h3><p className="text-xs text-muted-foreground">{what}</p></div>{action}</div>;
  const addButton = (kind, label) => <Button size="icon-xs" variant="ghost" onClick={() => setFresh({ kind, name: '' })} aria-label={label} title={label}><Plus/></Button>;

  return <section className="flex h-full min-h-0 flex-col" aria-label="Memory">
    <header className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
      {nav}<Brain className="size-4 text-muted-foreground"/>
      <h2 className="font-semibold">Memory and rules · {baseName(cwd)}</h2>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={cwd}>{cwd}</span>
    </header>
    <div className="memory-layout min-h-0 flex-1 overflow-auto p-4">
      <Problem>{error}</Problem>
      {!data ? !error && <p className="p-2 text-muted-foreground">Reading…</p> : <>
        {fresh && <form className="mb-4 flex items-center gap-2 rounded-xl border bg-card p-3" onSubmit={(e) => { e.preventDefault(); create(); }}>
          <span className="shrink-0 text-xs text-muted-foreground">{fresh.kind === 'memory' ? 'New memory file' : `New ${fresh.kind === 'global' ? 'global' : 'project'} rule file`}</span>
          <Input autoFocus aria-label="File name" className="h-8" placeholder="name.md" value={fresh.name} onChange={(e) => setFresh({ ...fresh, name: e.target.value })}/>
          <Button size="sm" type="submit" disabled={busy || !fresh.name.trim()}>Create</Button><Button size="sm" type="button" variant="ghost" onClick={() => setFresh(null)}>Cancel</Button>
        </form>}
        <div className="rule-index">
        {['Global', 'Project'].map((scope) => <div key={scope} className="mb-4 rounded-xl border bg-card p-1 shadow-xs">
          {heading(`${scope === 'Global' ? 'Your rules (every project)' : 'Project rules'}`, addButton(scope.toLowerCase(), `New ${scope.toLowerCase()} rule file`),
            `${scope === 'Global' ? 'Read at the start of every chat, in every project' : 'Read at the start of every chat in this project'}: CLAUDE.md and rules by Claude, AGENTS.md by Codex and OpenCode.`)}
          {data.instructions.filter((i) => i.scope === scope).map((i) => row(i.id, i.label, i.exists ? i.path : 'not created yet', { body: i.body, target: { rule: i.id }, removable: i.id.startsWith('rule:'), exists: i.exists, note: i.note }))}
        </div>)}
        {heading('Claude’s memory for this project', addButton('memory', 'New memory file'), 'Notes Claude made while working. Claude reads them in its chats here; the other agents do not.')}
        {data.memories.length === 0 && <p className="px-2 text-muted-foreground">Claude hasn't saved anything for this project yet.</p>}
        {GROUPS.map(([type, label]) => { const list = data.memories.filter((m) => (m.type || '') === type); return list.length > 0 && <div key={label} className="mb-2 pl-2">
          <h4 className="px-2 text-xs text-muted-foreground">{label}</h4>
          {list.map((m) => row(m.file, m.name || m.file, m.description, { body: m.body, text: m.text, target: { file: m.file }, removable: true, exists: true, cut: m.cut }))}
        </div>; })}
        </div>
        {open && <div className="rule-editor flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4">
          <div className="flex items-center gap-2">
            <h3 className="min-w-0 flex-1 truncate font-semibold">{open.title}</h3>
            {draft == null && !open.cut && <Button size="sm" variant="ghost" onClick={() => setDraft(open.text ?? open.body)}><Pencil/>{open.exists ? 'Edit' : 'Create'}</Button>}
            {open.removable && draft == null && <Button size="sm" variant="ghost" onClick={remove} disabled={busy}><Trash2/>Remove</Button>}
          </div>
          {open.note && <p className="text-xs text-muted-foreground">{open.note}</p>}
          {open.cut && <p className="text-xs text-muted-foreground">Over 256 KB: shown cut, so it can’t be edited here.</p>}
          {draft != null ? <>
            <Textarea aria-label={`Edit ${open.title}`} className="min-h-80 font-mono text-xs" value={draft} onChange={(e) => setDraft(e.target.value)}/>
            <p className="text-xs text-muted-foreground">Agents read this at the start of each chat; running chats keep what they read.</p>
            <div className="flex gap-2"><Button size="sm" onClick={save} disabled={busy}>Save</Button><Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button></div>
          </> : open.exists ? <Preview file={{ path: '', content: open.body }} onOpenFile={() => {}} theme={theme}/> : <p className="text-muted-foreground">This file doesn’t exist yet. Create it to give the agents rules.</p>}
        </div>}
      </>}
    </div>
  </section>;
}
