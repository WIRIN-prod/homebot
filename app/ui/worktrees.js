'use client';

// A project's worktrees: what each one is, and removing one that nothing needs any more. The branch stays.
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useIsMobile } from '@/hooks/use-mobile';
import { agentApi } from '../../lib/chat';
import { useWhy } from './me';

const size = (bytes) => (bytes == null ? '' : bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} kB` : bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`);

export default function Worktrees({ project, open, onClose }) {
  const phone = useIsMobile();
  const [list, setList] = useState(); // undefined while asking
  const [error, setError] = useState('');
  const [sure, setSure] = useState(''); // the folder waiting for your second tap
  const [busy, setBusy] = useState(false);
  const noWork = useWhy('work');
  const load = () => agentApi(`worktrees?${new URLSearchParams({ project: project.id })}`).then((d) => setList(d.worktrees), (e) => { setList([]); setError(e.message); });
  useEffect(() => { if (open) { setList(undefined); setError(''); setSure(''); load(); } }, [open, project.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [Root, Content, Header, Title, Description] = phone ? [Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription] : [Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription];
  const remove = async (t) => {
    setBusy(true); setError('');
    // whatever it says, look again: the reasons and the ignored files may have changed
    await agentApi('worktrees/remove', { project: project.id, cwd: t.dir, ignored: t.ignored, team: t.team }).catch((e) => setError(e.message));
    setSure(''); await load(); setBusy(false);
  };

  return <Root open={open} onOpenChange={(next) => !next && onClose()}>
    <Content className="worktrees max-h-[75dvh] overflow-y-auto" {...(phone ? { side: 'bottom', initialFocus: false } : {})}>
      <Header className={phone ? 'pb-0' : undefined}><Title>Worktrees of {project.label}</Title><Description>Removing one deletes its folder. Its branch is kept.</Description></Header>
      <div className={`flex min-w-0 flex-col gap-2 ${phone ? 'px-4 pb-4' : ''}`}>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        {!list && <p className="text-sm text-muted-foreground" role="status">Looking…</p>}
        {list?.length === 0 && !error && <p className="text-sm text-muted-foreground">Homebot has made none for this project.</p>}
        {list?.map((t) => <section key={`${t.team}:${t.dir}`} className="worktree flex min-w-0 flex-col gap-1 rounded-xl border p-3 text-sm" aria-label={t.branch}>
          <p className="font-mono text-xs break-all">{t.branch}</p>
          <p className="text-xs break-words text-muted-foreground">{[t.label, size(t.size), t.team ? 'team workspace' : ''].filter(Boolean).join(' · ')}</p>
          {t.why ? <p className="text-xs break-words">Stays: {t.why}</p>
            : sure !== t.dir ? <Button size="sm" variant="outline" className="self-start max-md:h-11" disabled={busy || !!noWork} title={noWork || undefined} onClick={() => { setError(''); setSure(t.dir); }}>Remove</Button>
              : <>
                {t.ignored.length > 0 ? <>
                  <p>These files are ignored by git and are deleted for good with the folder:</p>
                  <ul className="max-h-40 overflow-y-auto font-mono text-xs break-all">{t.ignored.map((f) => <li key={f}>{f}</li>)}</ul>
                </> : <p>It has no ignored files.</p>}
                <div className="flex gap-2"><Button size="sm" variant="destructive" className="max-md:h-11" disabled={busy} onClick={() => remove(t)}>Delete folder</Button><Button size="sm" variant="ghost" className="max-md:h-11" disabled={busy} onClick={() => setSure('')}>Cancel</Button></div>
              </>}
        </section>)}
      </div>
    </Content>
  </Root>;
}
