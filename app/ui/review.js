'use client';

// Review what changed, line by line, then commit, push and open a pull request. Comments go into the message box.
// On a ticket it only reads and comments: see TicketChanges.
import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, GitCommitHorizontal, MessageSquarePlus, Sparkles } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { Problem } from './forms';
import { agentApi } from '../../lib/chat';
import { commentsText, parseDiff } from '../../lib/diff';

const TONE = { add: 'bg-success/10 text-success', del: 'bg-destructive/10 text-destructive', hunk: 'text-muted-foreground', ctx: '' };

// without onComment the lines are only read
function FileDiff({ file, open, comments, onComment, onRemove }) {
  const [editing, setEditing] = useState(null); // the line being commented on
  const [text, setText] = useState('');
  const mark = (l) => l.k === 'del' ? `-${l.o}` : `${l.n}`;
  const Line = onComment ? 'button' : 'div';
  return <details open={open} className="review-file rounded-md border">
    <summary className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm"><span className="min-w-0 flex-1 truncate font-mono">{file.name}</span>
      {file.fresh && <span className="text-xs text-muted-foreground">new</span>}<span className="text-xs text-success">+{file.add}</span><span className="text-xs text-destructive">-{file.del}</span></summary>
    <div className="overflow-x-auto font-mono text-xs">
      {file.lines.map((l, i) => {
        const here = comments.filter((c) => c.file === file.name && c.line === (l.k === 'del' ? l.o : l.n) && c.k === l.k);
        return <div key={i}>
          {l.k === 'hunk' ? <div className={cn('px-3 py-0.5', TONE.hunk)}>{l.text}</div>
            : <Line className={cn('review-line flex w-full gap-2 px-3 text-left whitespace-pre', onComment && 'cursor-pointer hover:bg-muted focus-visible:shadow-(--glow)', TONE[l.k])}
              {...(onComment && { type: 'button', 'aria-label': `Comment on ${file.name} line ${mark(l)}`, onClick: () => { setEditing(i); setText(''); } })}>
              <span className="w-8 shrink-0 text-right text-muted-foreground select-none">{mark(l)}</span><span>{l.text || ' '}</span></Line>}
          {here.map((c, j) => <p key={j} className="review-comment border-l-2 border-warning bg-warning/10 px-3 py-1 font-sans text-sm whitespace-pre-wrap">{c.text}{onRemove && <Button type="button" size="xs" variant="ghost" className="ml-2" aria-label={`Remove comment on ${file.name} line ${mark(l)}`} onClick={() => onRemove(c)}>Remove</Button>}</p>)}
          {editing === i && <form className="flex gap-2 p-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) onComment({ file: file.name, k: l.k, line: l.k === 'del' ? l.o : l.n, code: l.text, text }); setEditing(null); }}>
            <Input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Your comment on this line" aria-label="Your comment on this line"/>
            <Button type="submit" size="sm">Add</Button><Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
          </form>}
        </div>;
      })}
    </div>
  </details>;
}

// ticket: read and comment only. onComment returns why it did not take the comments, which are then kept; leave it out to only read.
// `into`: where a ticket's comments go.
export default function ReviewSheet({ cwd, open, info, ticket, into = 'the note', onClose, onComment, onChanged }) {
  const [source, setSource] = useState(ticket ? 'branch' : 'uncommitted');
  const [data, setData] = useState(undefined);
  const [error, setError] = useState('');
  const [comments, setComments] = useState([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const [prUrl, setPrUrl] = useState('');
  const load = useCallback(() => {
    setData(undefined); setError('');
    const [kind, sha] = source.split(':');
    return agentApi(`diff?cwd=${encodeURIComponent(cwd)}&source=${kind}${sha ? `&sha=${sha}` : ''}`).then(setData, (e) => setError(e.message));
  }, [cwd, source]);
  useEffect(() => { if (open) load(); }, [open, load]);
  useEffect(() => { if (open) { if (!ticket) setComments([]); setPrUrl(''); } }, [open, cwd, ticket]);
  const files = data ? parseDiff(data.diff) : [];
  // changed files the text does not reach: they are committed too, so they are named
  const missing = (data?.files || []).filter((name) => !files.some((f) => f.name === name));
  const run = async (what, fn) => { setBusy(what); setError(''); try { await fn(); } catch (e) { setError(e.message); } setBusy(''); };
  const items = [{ value: 'uncommitted', label: `Uncommitted (${info.dirty})` }, { value: 'branch', label: `Whole branch against ${info.main}` }, ...info.commits.slice(0, 20).map((c) => ({ value: `commit:${c.hash}`, label: `${c.hash} ${c.subject}`.slice(0, 60) }))];
  return <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
    <SheetContent className="review data-[side=right]:w-full data-[side=right]:sm:max-w-3xl">
      <SheetHeader><SheetTitle>Review changes</SheetTitle><SheetDescription className="wrap-anywhere">{info.branch} in {cwd}.{onComment && ' Tap a line to comment on it.'}</SheetDescription></SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 pb-4">
        <Select value={source} onValueChange={setSource} items={items}>
          <SelectTrigger size="sm" className="w-full" aria-label="What to review"><SelectValue/></SelectTrigger>
          <SelectContent><SelectGroup>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
        </Select>
        {!(ticket && comments.length > 0) && <Problem>{error}</Problem>}
        {data === undefined && !error && <Spinner/>}
        {missing.length > 0 && <div role="alert" className="review-missing shrink-0 rounded-md border border-warning p-2 text-xs">
          <p>{missing.length} changed {missing.length === 1 ? 'file is' : 'files are'} not shown below.{!ticket && ` Commit all includes ${missing.length === 1 ? 'it' : 'them'}.`}</p>
          <ul className="max-h-32 overflow-auto font-mono">{missing.map((name) => <li key={name} className="wrap-anywhere whitespace-pre-wrap">{name}</li>)}</ul>
        </div>}
        {data && !files.length && <p className="text-sm text-muted-foreground">Nothing to show here.</p>}
        {files.map((f, i) => <FileDiff key={`${source}:${f.name}`} file={f} open={i < 5} comments={comments} onComment={onComment && ((c) => { setError(''); setComments((old) => [...old, c]); })} onRemove={onComment && ((c) => { setError(''); setComments((old) => old.filter((x) => x !== c)); })}/>)}
        {data?.cut && <p className="text-xs text-muted-foreground">A very large diff, cut short.</p>}
      </div>
      <div className="flex flex-col gap-2 border-t p-4 empty:hidden">
        {ticket && comments.length > 0 && <Problem>{error}</Problem>}
        {onComment && comments.length > 0 && <Button onClick={() => { const why = onComment(commentsText(comments), comments); if (why) return setError(why); setComments([]); onClose(); }}><MessageSquarePlus data-icon="inline-start"/>Add {comments.length} {comments.length === 1 ? 'comment' : 'comments'} to {ticket ? into : 'my message'}</Button>}
        {!ticket && source === 'uncommitted' && info.dirty > 0 && <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run('commit', async () => { try { await agentApi('git/commit', { cwd, message, state: data.state }); } catch (e) { await load(); throw e; } setMessage(''); onChanged(); await load(); }); }}>
          <Input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Commit message" aria-label="Commit message"/>
          <Button type="button" variant="outline" size="icon-sm" disabled={!!busy} aria-label="Write the message for me" title="Write the message for me" onClick={() => run('suggest', async () => setMessage((await agentApi('git/message', { cwd })).message))}>{busy === 'suggest' ? <Spinner/> : <Sparkles/>}</Button>
          <Button type="submit" disabled={!!busy || !data?.state || !message.trim()}>{busy === 'commit' ? <Spinner data-icon="inline-start"/> : <GitCommitHorizontal data-icon="inline-start"/>}Commit all</Button>
        </form>}
        {!ticket && <div className="flex flex-wrap gap-2">
          {info.origin && !info.detached && (info.ahead > 0 || !info.upstream) && <Button variant="outline" size="sm" disabled={!!busy} onClick={() => run('push', async () => { await agentApi('git/push', { cwd, branch: info.branch }); onChanged(); })}>{busy === 'push' && <Spinner data-icon="inline-start"/>}Push</Button>}
          {info.web && !info.detached && info.branch !== info.main && info.ahead + (info.upstream ? 0 : 1) > 0 && <Button variant="outline" size="sm" disabled={!!busy} onClick={() => run('pr', async () => { const { url } = await agentApi('git/pr/create', { cwd, branch: info.branch }); setPrUrl(url); onChanged(); })}>{busy === 'pr' && <Spinner data-icon="inline-start"/>}Open pull request</Button>}
          {prUrl && <Button variant="ghost" size="sm" nativeButton={false} render={<a href={prUrl} target="_blank" rel="noopener noreferrer"/>}>View it<ExternalLink data-icon="inline-end"/></Button>}
        </div>}
      </div>
    </SheetContent>
  </Sheet>;
}
