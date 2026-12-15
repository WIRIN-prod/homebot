'use client';

// What Claude has saved for a project (its auto memory) and the CLAUDE.md files it reads. Read-only; kept in memory only, never in localStorage.
import { useEffect, useState } from 'react';
import { Brain } from 'lucide-react';
import { agentApi } from '../../lib/chat';
import { Preview } from './files';

const GROUPS = [['user', 'User'], ['feedback', 'Feedback'], ['project', 'Project'], ['reference', 'Reference'], ['', 'Other']];
const baseName = (p) => p.split('/').filter(Boolean).pop() || p;

export default function MemoryPane({ cwd, nav }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null); // { key, body }
  useEffect(() => {
    setData(null); setError(''); setOpen(null);
    agentApi(`memory?cwd=${encodeURIComponent(cwd)}`).then(setData, (e) => setError(e.message));
  }, [cwd]);
  const theme = typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  const row = (key, name, note, body) => <button key={key} type="button" aria-pressed={open?.key === key} onClick={() => setOpen({ key, body })}
    className={`flex min-h-[22px] w-full items-baseline gap-2 rounded px-2 py-0.5 text-left hover:bg-accent ${open?.key === key ? 'bg-accent' : ''}`}>
    <span className="shrink-0 font-medium">{name}</span><span className="min-w-0 truncate text-muted-foreground">{note}</span></button>;

  return <section className="flex h-full min-h-0 flex-col" aria-label="Memory">
    <header className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
      {nav}<Brain className="size-4 text-muted-foreground"/>
      <h2 className="font-semibold">Memory · {baseName(cwd)}</h2>
      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground" title={cwd}>{cwd}</span>
    </header>
    <div className="min-h-0 flex-1 overflow-auto p-2">
      {error ? <p role="alert" className="p-2 text-destructive">{error}</p> : !data ? <p className="p-2 text-muted-foreground">Reading…</p> : <>
        {data.memories.length === 0 && <p className="p-2 text-muted-foreground">Claude hasn't saved anything for this project yet.</p>}
        {GROUPS.map(([type, label]) => { const list = data.memories.filter((m) => (m.type || '') === type); return list.length > 0 && <div key={label} className="mb-2">
          <h3 className="px-2 pb-0.5 text-[11px] font-medium text-muted-foreground">{label}</h3>
          {list.map((m) => row(m.file, m.name, m.description, m.body))}
          {list.some((m) => m.cut) && open && list.some((m) => m.file === open.key && m.cut) && <p className="px-2 text-[11px] text-muted-foreground">Cut at 256 KB</p>}
        </div>; })}
        {data.instructions.length > 0 && <div className="mb-2">
          <h3 className="px-2 pb-0.5 text-[11px] font-medium text-muted-foreground">Instructions</h3>
          {data.instructions.map((i) => row(i.path, i.label, i.path, i.body))}
        </div>}
        {open && <div className="mt-2 border-t pt-2"><Preview file={{ path: '', content: open.body }} onOpenFile={() => {}} theme={theme}/></div>}
      </>}
    </div>
  </section>;
}
