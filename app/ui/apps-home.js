'use client';

// The way in to Apps: a card per app, and New app, which starts a chat that builds one.
import { useState } from 'react';
import { AppWindow, Clock, ExternalLink, History, LayoutDashboard, MessageCircle, Plus, Workflow } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { addresses } from './app-forms';
import { FLOWS, OVERVIEW, RUNS, when } from './apps';
import { Problem } from './forms';
import StatusDot from './status-dot';
import { startsBy, stateOf } from '../../lib/app-state';

const EXAMPLES = ['A shopping list my family can open on their phones', 'Every morning at 7, send me the weather as a notification', 'A page where I log my runs and see the week’s total', 'A webhook that notifies me when the washing is done'];

function NewApp({ onBuild }) {
  const [what, setWhat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const build = async (e) => {
    e.preventDefault();
    if (!what.trim() || busy) return;
    setBusy(true); setError('');
    try { await onBuild(what.trim()); } catch (err) { setError(err.message); setBusy(false); }
  };
  return <form className="new-app flex flex-col gap-3" onSubmit={build}>
    <Field><FieldLabel htmlFor="new-app-what">What should it do?</FieldLabel>
      <Textarea id="new-app-what" rows={3} value={what} onChange={(e) => setWhat(e.target.value)} placeholder="Say it in your own words"/>
      <FieldDescription>An agent builds and tests it in a chat, asks only what it must, and you approve it before it is kept.</FieldDescription></Field>
    <ul className="flex flex-col gap-1.5" aria-label="Examples">{EXAMPLES.map((x) => <li key={x}><Button type="button" variant="outline" size="sm" className="h-auto w-full justify-start py-1.5 text-left font-normal whitespace-normal" onClick={() => setWhat(x)}>{x}</Button></li>)}</ul>
    <Problem>{error}</Problem>
    <Button type="submit" className="self-start" disabled={!what.trim() || busy}>{busy && <Spinner data-icon="inline-start"/>}{busy ? 'Starting' : 'Build it'}</Button>
  </form>;
}

function AppCard({ a, onOpen, onAsk }) {
  const state = stateOf(a);
  const Icon = a.ui ? AppWindow : a.cron ? Clock : Workflow;
  const page = a.ui && addresses(a).port; // only an app on the platform has a page
  return <Card size="sm" className="app-card shadow-xs" role="group" aria-label={a.name}>
    <CardHeader><CardTitle className="flex items-center gap-2"><Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden/>
      <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => onOpen(a.id)}>{a.name}</button>
      <span className="app-state flex items-center gap-1.5 text-xs font-normal"><StatusDot state={state.tone}/>{state.word}</span></CardTitle></CardHeader>
    <CardContent className="flex flex-1 flex-col gap-1 text-xs text-muted-foreground">
      <p>{startsBy(a)}</p>
      <p>{a.last ? `Last ran ${when(a.last.at)}` : 'Has not run yet'}</p>
      {state.problem && <p className="app-problem line-clamp-2 break-words text-destructive">{state.problem}</p>}
      {a.missing?.length > 0 && <p className="text-foreground">Needs a secret: {a.missing.join(', ')}</p>}
    </CardContent>
    <CardFooter className="flex-wrap gap-2">
      {page ? <Button size="sm" className="app-open" nativeButton={false} render={<a href={page} target="_blank" rel="noopener noreferrer"/>}>Open<ExternalLink data-icon="inline-end"/></Button>
        : <Button size="sm" className="app-open" onClick={() => onOpen(a.id)}>Open</Button>}
      {state.word === 'Failed' && !a.notMoved && <Button size="sm" variant="outline" onClick={() => onAsk(`My Homebot app “${a.name}” (id ${a.id}) is failing: ${state.problem} Read it with app_get and app_logs, find the cause, fix it, test it with app_test and update the app.`)}><MessageCircle data-icon="inline-start"/>Fix with agent</Button>}
    </CardFooter>
  </Card>;
}

// title: false where the frame around it already says Apps (the phone's tab)
export default function AppsHome({ apps, error, reload, onOpen, onAsk, onBuild, nav, title = true }) {
  const [making, setMaking] = useState(false);
  return <section className="apps-home flex h-full min-h-0 flex-col" aria-label="Apps">
    <header className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2">
      {nav}{title && <h2 className="font-semibold">Apps</h2>}
      <div className="flex flex-1 flex-wrap justify-end gap-1">
        {[[OVERVIEW, 'Dashboard', LayoutDashboard], [RUNS, 'Runs', History], [FLOWS, 'Flows', Workflow]].map(([id, label, Icon]) => <Button key={id} size="sm" variant="ghost" className={id === OVERVIEW ? 'apps-dash' : undefined} onClick={() => onOpen(id)}><Icon data-icon="inline-start"/>{label}</Button>)}
        {apps?.length > 0 && <Button size="sm" onClick={() => setMaking(true)}><Plus data-icon="inline-start"/>New app</Button>}
      </div>
    </header>
    <div className="@container min-h-0 flex-1 overflow-auto p-3.5">
      <Problem onRetry={reload}>{error}</Problem>
      {!apps && <div className="grid gap-3 @lg:grid-cols-2" role="status" aria-label="Loading"><Skeleton className="h-36"/><Skeleton className="h-36"/></div>}
      {apps && !apps.length && !error && <div className="apps-none mx-auto flex max-w-lg flex-col gap-4 py-4"><div><h3 className="text-base font-semibold">No apps yet</h3><p className="text-sm text-muted-foreground">Describe one, and it gets a page and an address of its own.</p></div><NewApp onBuild={onBuild}/></div>}
      {apps?.length > 0 && <ul className="grid gap-3 @lg:grid-cols-2 @4xl:grid-cols-3">{apps.map((a) => <li key={a.id} className="flex min-w-0 *:w-full"><AppCard a={a} onOpen={onOpen} onAsk={onAsk}/></li>)}</ul>}
    </div>
    <Dialog open={making} onOpenChange={setMaking}><DialogContent className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>New app</DialogTitle><DialogDescription className="sr-only">Describe the app you want.</DialogDescription></DialogHeader>
      <NewApp onBuild={onBuild}/>
    </DialogContent></Dialog>
  </section>;
}
