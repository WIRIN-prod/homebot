'use client';

// Merge beside an open pull request: what GitHub says about it, the ways the repository allows, and a confirm that names the action.
import { useState } from 'react';
import { GitMerge } from 'lucide-react';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Problem, Rows } from './forms';
import { agentApi } from '../../lib/chat';

const METHODS = { squash: 'Squash and merge', rebase: 'Rebase and merge', merge: 'Merge commit' };
const ACT = { squash: 'Squash and merge', rebase: 'Rebase and merge', merge: 'Merge' };
const REVIEW = { APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested', REVIEW_REQUIRED: 'Needs a review' };

function checksLine({ passed, failed, pending }) {
  const parts = [failed && `${failed} failing`, pending && `${pending} running`, passed && `${passed} passed`].filter(Boolean);
  return parts.length ? parts.join(', ') : 'None';
}
function canMerge(d) {
  if (d.mergeable === 'CONFLICTING') return d.why || 'It has conflicts with its target.';
  if (d.mergeable === 'UNKNOWN') return 'GitHub is still working it out.';
  return d.why ? `Maybe not: ${d.why}` : 'Yes';
}

// pr: the link, for a ticket; none means the folder's current branch. onMerged gets the merged pull request.
export default function MergeButton({ cwd, pr = '', onMerged, main = false }) { // main: it is what the screen is for
  const [open, setOpen] = useState(false);
  const [d, setD] = useState(null);
  const [method, setMethod] = useState('');
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  async function show() {
    setOpen(true); setD(null); setProblem('');
    try {
      const got = await agentApi(`git/pr/detail?cwd=${encodeURIComponent(cwd)}${pr ? `&pr=${encodeURIComponent(pr)}` : ''}`);
      setD(got); setMethod(got.methods.includes('squash') ? 'squash' : got.methods[0] || ''); setRemove(got.deleteBranch); // as the repository is set up on GitHub
    } catch (e) { setProblem(e.message); }
  }
  async function merge() {
    setBusy(true); setProblem('');
    try { const done = await agentApi('git/pr/merge', { cwd, pr: d.url, method, deleteBranch: remove, sha: d.sha, base: d.base }); setOpen(false); onMerged?.(done); }
    catch (e) { setProblem(e.message); } // GitHub's own words
    setBusy(false);
  }
  const live = d?.state === 'OPEN';
  return <>
    <Button variant={main ? 'default' : 'ghost'} size={main ? 'sm' : 'xs'} className={`merge-pr ${main ? 'max-md:h-11' : ''}`} onClick={show}><GitMerge data-icon="inline-start"/>Merge</Button>
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent className="merge-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">{d ? `Merge PR #${d.number} into ${d.base}?` : 'Merge pull request'}</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">{d ? <><a className="underline" href={d.url} target="_blank" rel="noopener noreferrer">{d.title}</a>{` · from ${d.head}`}</> : !problem && 'Asking GitHub…'}</AlertDialogDescription>
        </AlertDialogHeader>
        {!d && !problem && <Rows/>}
        {d && <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">State</dt><dd>{d.draft ? 'Draft' : d.state.toLowerCase()}</dd>
          <dt className="text-muted-foreground">Checks</dt><dd className={d.checks.failed ? 'text-destructive' : ''}>{checksLine(d.checks)}</dd>
          {d.review && <><dt className="text-muted-foreground">Review</dt><dd>{REVIEW[d.review] || d.review}</dd></>}
          {live && <><dt className="text-muted-foreground">Can merge</dt><dd className={d.mergeable === 'MERGEABLE' && !d.why ? 'text-success' : 'text-warning'}>{canMerge(d)}</dd></>}
        </dl>}
        {live && (d.methods.length
          ? <ToggleGroup variant="outline" size="sm" className="flex-wrap" value={[method]} onValueChange={([next]) => next && setMethod(next)} aria-label="How to merge">
            {d.methods.map((m) => <ToggleGroupItem key={m} value={m} className="aria-pressed:border-sidebar-primary">{METHODS[m]}</ToggleGroupItem>)}
          </ToggleGroup>
          : <p className="text-sm text-warning">GitHub did not say which ways this repository merges.</p>)}
        {live && !d.fork && <label htmlFor="merge-delete" className="flex items-center gap-2 text-sm"><Switch id="merge-delete" size="sm" checked={remove} onCheckedChange={setRemove}/>Delete the branch afterwards</label>}
        {live && d.pipeline && <p className="merge-pipeline text-sm">Merging starts the pipeline of {d.pipeline}: build and test, then it waits for your OK to deploy.</p>}
        <Problem>{problem}</Problem>
        <AlertDialogFooter>
          <AlertDialogCancel>{live ? 'Cancel' : 'Close'}</AlertDialogCancel>
          {live && <Button busy={busy} onClick={merge} disabled={busy || !method}>{`${ACT[method] || 'Merge'} into ${d.base}`}</Button>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}
