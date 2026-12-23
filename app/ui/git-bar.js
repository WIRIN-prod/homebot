'use client';

// Above the message box: the branch you are on, what is not committed, the last commits and the pull request.
import { useCallback, useEffect, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, ChevronDown, ExternalLink, GitBranch, GitPullRequest } from 'lucide-react';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import ReviewSheet from './review';
import MergeButton from './merge-pr';
import { Problem } from './forms';
import { cn } from 'cn';
import { agentApi, ago } from '../../lib/chat';

// info: undefined while reading, null when an older agent service cannot say
export function useGit(cwd, round) {
  const [got, setGot] = useState(null);
  const load = useCallback(() => agentApi(`git?cwd=${encodeURIComponent(cwd)}`).then(
    (info) => setGot({ cwd, info }),
    (e) => setGot({ cwd, info: null, error: e.message === 'Not found.' ? '' : e.message })), [cwd]);
  useEffect(() => {
    if (!cwd) return;
    load();
    const seen = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [load, cwd, round]);
  const mine = got?.cwd === cwd ? got : null;
  return { info: mine?.info, error: mine?.error || '', setInfo: (info) => setGot({ cwd, info }), reload: load };
}

// asking GitHub takes a moment, so it is asked apart from the rest; undefined until it answers
export function usePr(cwd, info, round) {
  const [got, setGot] = useState(null);
  const key = info?.web ? `${cwd}\n${info.branch}` : '';
  useEffect(() => {
    if (!key) return;
    let stale = false;
    agentApi(`git/pr?cwd=${encodeURIComponent(cwd)}`).then((d) => { if (!stale) setGot({ key, pr: d.pr }); }, () => { if (!stale) setGot({ key, pr: null }); });
    return () => { stale = true; };
  }, [key, round]);
  return got?.key === key ? got.pr : undefined;
}

// the project's open pull requests: asked when it shows and when the page is looked at again. undefined until read, null when GitHub cannot say
export function usePulls(cwd, info) {
  const [got, setGot] = useState(null);
  const key = info?.web ? cwd : '';
  useEffect(() => {
    if (!key) return;
    let stale = false;
    const load = () => agentApi(`git/prs?cwd=${encodeURIComponent(key)}`).then((d) => d.pulls, () => null).then((pulls) => { if (!stale) setGot({ key, pulls }); });
    const seen = () => { if (!document.hidden) load(); };
    load();
    document.addEventListener('visibilitychange', seen);
    return () => { stale = true; document.removeEventListener('visibilitychange', seen); };
  }, [key]);
  return key && got?.key === key ? got.pulls : undefined;
}

export function PullList({ pulls, className }) {
  if (pulls === undefined) return null;
  if (!pulls?.length) return <p className={cn('git-pulls text-xs text-muted-foreground', className)}>{pulls ? 'No open pull requests' : 'Open pull requests could not be read'}</p>;
  return <ul className={cn('git-pulls flex min-w-0 flex-col text-xs', className)} aria-label="Open pull requests">
    {pulls.map((p) => <li key={p.number} className="flex min-w-0">
      <a href={p.url} target="_blank" rel="noopener noreferrer" title={p.headRefName} className="flex min-w-0 items-center gap-1.5 rounded-md py-0.5 hover:underline focus-visible:shadow-(--glow) max-md:min-h-11">
        <GitPullRequest className="size-3.5 shrink-0" aria-hidden/><span className="shrink-0 text-muted-foreground">#{p.number}</span><span className="truncate">{p.title}</span>
        {p.isDraft && <span className="shrink-0 text-muted-foreground">Draft</span>}
      </a>
    </li>)}
  </ul>;
}

// where a project stands against its main branch; nothing where there is nothing to compare
export function MainFacts({ info, className }) {
  const { vsMain } = info;
  if (!vsMain) return null;
  return <>
    <span className={className}>main branch: {info.main}</span>
    {(info.detached || info.branch !== info.main) && <span className={className}>{vsMain.ahead} ahead, {vsMain.behind} behind {vsMain.ref}</span>}
  </>;
}

// cwd: where it can be merged from; an open pull request then gets Merge
export function PrLink({ info, pr, cwd }) {
  const [merged, setMerged] = useState('');
  const link = (href, Icon, text, title) => <Button variant="ghost" size="xs" className="git-pr" nativeButton={false} title={title} render={<a href={href} target="_blank" rel="noopener noreferrer"/>}>
    <Icon data-icon="inline-start"/>{text}<ExternalLink data-icon="inline-end"/></Button>;
  if (pr) {
    const state = merged === pr.url ? 'MERGED' : pr.state; // GitHub is asked again on the next visit
    return <>{link(pr.url, GitPullRequest, `PR #${pr.number}${state === 'OPEN' ? '' : ` ${state.toLowerCase()}`}`, pr.title)}
      {state === 'OPEN' && cwd && <MergeButton cwd={cwd} pr={pr.url} onMerged={() => setMerged(pr.url)}/>}</>;
  }
  if (pr === undefined || !info.web || info.detached || info.branch === info.main) return null;
  if (!info.upstream) return <span className="git-pr px-2">Push the branch to open a PR</span>;
  return link(`${info.web}/compare/${encodeURIComponent(info.branch)}?expand=1`, GitPullRequest, 'Create PR', 'Opens GitHub, where you write and submit it');
}

// project: on a project's page, which also says where it stands against main and lists its open pull requests
export default function GitBar({ cwd, round, onComment, project }) {
  const { info, error, setInfo, reload } = useGit(cwd, round);
  const pr = usePr(cwd, info, round);
  const pulls = usePulls(project ? cwd : '', info);
  const [refused, setRefused] = useState('');
  const [changes, setChanges] = useState(false);
  useEffect(() => { setRefused(''); }, [cwd]);

  const [pushing, setPushing] = useState(false); // asking first
  const [busy, setBusy] = useState('');
  async function sync(what) {
    setRefused(''); setBusy(what);
    try { setInfo(await agentApi(`git/${what}`, { cwd, ...(what === 'push' ? { branch: info.branch } : {}) })); }
    catch (e) { setRefused(e.message); reload(); }
    setBusy(''); setPushing(false);
  }
  async function change(branch) {
    if (branch === info.branch) return;
    setRefused('');
    try { setInfo(await agentApi('git/switch', { cwd, branch })); }
    catch (e) { setRefused(e.message); reload(); }
  }

  if (error) return <p className="git-bar px-2 text-xs text-muted-foreground">Git details: {error}</p>;
  if (!info?.repo) return null;
  const [last] = info.commits;
  return <div className={cn('git-bar flex flex-col gap-1', project && 'max-md:[&_:is(a,button)]:min-h-11')} role="group" aria-label="Git">
    <div className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
      <DropdownMenu onOpenChange={(open) => open && reload()}>
        <DropdownMenuTrigger render={<Button variant="ghost" size="xs" className="git-branch max-w-56 text-foreground"/>} aria-label={`Branch ${info.branch}. Change branch`}>
          <GitBranch data-icon="inline-start"/><span className="truncate font-mono">{info.detached ? `at ${info.branch}` : info.branch}</span><ChevronDown data-icon="inline-end"/>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-80 w-64" align="start">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Switch branch</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={info.detached ? '' : info.branch} onValueChange={change}>
              {info.branches.map((b) => <DropdownMenuRadioItem key={b} value={b} closeOnClick><span className="truncate font-mono">{b}</span></DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {info.ahead > 0 && <span className="px-1">{info.ahead} ahead{project && ' of its remote copy'}</span>}
      {info.behind > 0 && <span className="px-1">{info.behind} behind{project && ' its remote copy'}</span>}
      {project && <MainFacts info={info} className="px-1"/>}
      {!info.detached && info.origin && (info.ahead > 0 || !info.upstream) && <Button variant="ghost" size="xs" className="git-push" disabled={!!busy} onClick={() => setPushing(true)}>{busy === 'push' ? <Spinner data-icon="inline-start"/> : <ArrowUpFromLine data-icon="inline-start"/>}Push</Button>}
      {info.behind > 0 && <Button variant="ghost" size="xs" className="git-pull" disabled={!!busy} onClick={() => sync('pull')}>{busy === 'pull' ? <Spinner data-icon="inline-start"/> : <ArrowDownToLine data-icon="inline-start"/>}Pull</Button>}
      {info.dirty > 0
        ? <Button variant="ghost" size="xs" className="git-changes text-warning" onClick={() => setChanges(true)}>{info.dirty} uncommitted</Button>
        : <Button variant="ghost" size="xs" className="git-changes" title="Review changes and recent commits" onClick={() => setChanges(true)}>Nothing uncommitted</Button>}
      {last && <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="xs" className="git-commits min-w-0 max-w-72 shrink"/>} aria-label="Recent commits" title={last.subject}>
          <span className="truncate">Last: {last.subject}</span><ChevronDown data-icon="inline-end"/>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-80 w-96 max-w-[calc(100vw-2rem)]" align="start">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Recent commits</DropdownMenuLabel>
            {info.commits.map((c) => <DropdownMenuItem key={c.hash} className="git-commit flex-col items-stretch gap-0" closeOnClick={false} title={`${c.hash} by ${c.author}`}>
              <span className="truncate">{c.subject}</span>
              <span className="flex gap-3 text-xs text-muted-foreground"><span className="font-mono">{c.hash}</span><span className="min-w-0 flex-1 truncate">{c.author}</span><span>{ago(c.at, Date.now())}</span></span>
            </DropdownMenuItem>)}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>}
      <span className="ml-auto flex items-center"><PrLink info={info} pr={pr} cwd={cwd}/></span>
    </div>
    {project && <PullList pulls={pulls} className="px-2"/>}
    <Problem>{refused}</Problem>
    <AlertDialog open={pushing} onOpenChange={setPushing}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">Push {info.branch} to origin?</AlertDialogTitle>
          <AlertDialogDescription>{info.upstream ? `${info.ahead} ${info.ahead === 1 ? 'commit goes' : 'commits go'} to GitHub.` : 'This sends the branch to GitHub for the first time.'} It is never forced: if origin has newer work, it is refused.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><Button onClick={() => sync('push')} disabled={!!busy}>Push</Button></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <ReviewSheet cwd={cwd} open={changes} info={info} onClose={() => { setChanges(false); reload(); }} onChanged={reload} onComment={(t) => onComment?.(t)}/>
  </div>;
}
