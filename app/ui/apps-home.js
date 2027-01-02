'use client';

// The way in to Apps: a card per app, and New app, which starts a chat that builds one.
import { useEffect, useState } from 'react';
import { AppWindow, CalendarClock, Clock, ExternalLink, History, LayoutDashboard, MessageCircle, Plus, Workflow } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { AppCards } from './placeholders';
import { Textarea } from '@/components/ui/textarea';
import { addresses } from './app-forms';
import { PROVIDERS } from '../../lib/chat';
import { dropDraft, keepDraft, readDraft } from '../../lib/drafts';
import { AgentMenu, SettingsControls, useAgentSettings } from './agent-settings';
import { FLOWS, OVERVIEW, RUNS, when } from './apps';
import { Problem } from './forms';
import OpencodeSetup from './opencode-setup';
import StatusDot from './status-dot';
import { startsBy, stateOf, appOutput } from '../../lib/app-state';

const EXAMPLES = ['A shopping list my family can open on their phones', 'Every morning at 7, send me the weather as a notification', 'A page where I log my runs and see the week’s total', 'A webhook that notifies me when the washing is done'];

// ready: the agents that are set up; undefined while nobody has said, which blocks no one
function NewApp({ hostRoot, ready, onBuild, onCustomize }) {
  const { provider, setProvider, settings, change, catalog, reload } = useAgentSettings({ ready, cwd: hostRoot });
  const off = ready ? Object.keys(PROVIDERS).filter((p) => !ready.includes(p)) : [];
  const blocked = off.includes(provider);
  // kept: the way to Provider settings closes the dialog this is in
  const [what, setWhat] = useState(() => readDraft('new-app'));
  useEffect(() => keepDraft('new-app', what), [what]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const build = async (e) => {
    e.preventDefault();
    if (!what.trim() || busy || blocked) return;
    setBusy(true); setError('');
    try { await onBuild(what.trim(), { provider, ...settings }); dropDraft('new-app'); } catch (err) { setError(err.message); setBusy(false); }
  };
  return <form className="new-app flex flex-col gap-3" onSubmit={build}>
    <Field><FieldLabel htmlFor="new-app-what">What should it do?</FieldLabel>
      <Textarea id="new-app-what" rows={3} value={what} onChange={(e) => setWhat(e.target.value)} placeholder="Say it in your own words"/>
      <FieldDescription>An agent builds and tests it in a chat, asks only what it must, and you approve it before it is kept.</FieldDescription></Field>
    <ul className="flex flex-col gap-1.5" aria-label="Examples">{EXAMPLES.map((x) => <li key={x}><Button type="button" variant="outline" size="sm" className="h-auto w-full justify-start py-1.5 max-md:min-h-11 text-left font-normal whitespace-normal" onClick={() => setWhat(x)}>{x}</Button></li>)}</ul>
    <div role="group" aria-label="Agent and settings" className="flex flex-wrap items-center gap-1">
      <AgentMenu provider={provider} onAgent={setProvider} disabled={off}/>
      <SettingsControls provider={provider} {...settings} catalog={catalog} onChange={change} selectClass="max-md:data-[size=sm]:h-11"/>
    </div>
    <OpencodeSetup provider={provider} cwd={hostRoot} onReady={reload} onCustomize={onCustomize}/>
    {blocked && <p className="flex flex-wrap items-center gap-2 text-sm" role="status">
      {ready.length ? `${PROVIDERS[provider]} is not set up. Choose another agent.` : 'No agent is set up yet.'}
      {!ready.length && <Button type="button" size="sm" variant="outline" className="max-md:h-11" onClick={() => onCustomize('providers')}>Provider settings</Button>}
    </p>}
    <Problem>{error}</Problem>
    <Button busy={busy} type="submit" className="self-start max-md:h-11" disabled={!what.trim() || busy || blocked}>Build it</Button>
  </form>;
}

function AppCard({ a, onOpen, onAsk }) {
  const state = stateOf(a);
  const Icon = a.ui ? AppWindow : a.cron ? Clock : Workflow;
  const page = a.ui && addresses(a).port; // only an app on the platform has a page
  return <Card size="sm" className="app-card shadow-xs" role="group" aria-label={a.name}>
    <CardHeader><CardTitle className="flex min-w-0 items-center gap-2"><Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden/>
      <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => onOpen(a.id)}>{a.name}</button>
      <span className="app-state flex items-center gap-1.5 text-xs font-normal"><StatusDot state={state.tone}/>{state.word}</span></CardTitle></CardHeader>
    <CardContent className="flex flex-1 flex-col gap-1 text-xs text-muted-foreground">
      <p>{startsBy(a)}</p>
      {a.last ? <p>Last ran {when(a.last.at)}</p> : a.ui && <p>Has not run yet</p>}
      {state.problem && <p className="app-problem line-clamp-2 break-words text-destructive">{state.problem}</p>}
      {a.missing?.length > 0 && <p className="text-foreground">Needs a secret: {a.missing.join(', ')}</p>}
    </CardContent>
    <CardFooter className="flex-wrap gap-2">
      {page ? <Button size="sm" className="app-open" nativeButton={false} render={<a href={page} target="_blank" rel="noopener noreferrer"/>}>Open<ExternalLink data-icon="inline-end"/></Button>
        : <Button size="sm" className="app-open" onClick={() => onOpen(a.id)}>Open</Button>}
      {state.word === 'Failed' && !a.notMoved && <Button size="sm" variant="outline" onClick={() => onAsk(`My Homebot app “${a.name}” (id ${a.id}) is failing.${appOutput(state.problem)}Read it with app_get and app_logs, find the cause, fix it, test it with app_test and update the app.`)}><MessageCircle data-icon="inline-start"/>Fix with agent</Button>}
    </CardFooter>
  </Card>;
}

// title: false where the frame around it already says Apps (the phone's tab)
export default function AppsHome({ apps, error, reload, onOpen, onAsk, onBuild, nav, title = true, hostRoot, ready, onCustomize }) {
  const [query, setQuery] = useState('');
  const visible = apps?.filter(app => app.name.toLowerCase().includes(query.trim().toLowerCase()));
  const [making, setMaking] = useState(false);
  // the dialog closes first: two dialogs beside each other would close one another
  const form = <NewApp hostRoot={hostRoot} ready={ready} onBuild={onBuild} onCustomize={(tab) => { setMaking(false); onCustomize(tab); }}/>;
  return <section className="apps-home flex h-full min-h-0 flex-col" aria-label={title ? 'Apps' : undefined}>
    <header className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2">
      {nav}{title && <h1 className="font-semibold">Apps</h1>}
      <div className="flex flex-1 flex-wrap justify-end gap-1">
        {[[OVERVIEW, 'Dashboard', LayoutDashboard], [RUNS, 'Runs', History], [FLOWS, 'Schedule', CalendarClock]].map(([id, label, Icon]) => <Button key={id} size="sm" variant="ghost" className={id === OVERVIEW ? 'apps-dash' : undefined} onClick={() => onOpen(id)}><Icon data-icon="inline-start"/>{label}</Button>)}
        {apps?.length > 0 && <Button size="sm" onClick={() => setMaking(true)}><Plus data-icon="inline-start"/>New app</Button>}
      </div>
    </header>
    <div className="@container min-h-0 flex-1 overflow-auto p-3.5">
      <Problem onRetry={reload}>{error}</Problem>
      {!apps && <div role="status" aria-label="Loading"><AppCards/></div>}
      {apps && !apps.length && !error && <div className="apps-none mx-auto flex max-w-xl flex-col gap-5 rounded-xl border bg-card p-6 shadow-sm"><div><h2 className="text-base font-semibold">Build your first app</h2><p className="text-sm text-muted-foreground">Describe one, and it gets a page and an address of its own.</p></div>{form}</div>}
      {apps?.length > 0 && <div className="mb-5 flex flex-wrap items-center gap-3">
        <h2 className="flex-1 whitespace-nowrap text-lg font-semibold">Your apps <span className="font-mono text-sm text-muted-foreground">{visible.length}</span></h2>
        <input type="search" className="workspace-search max-w-64" value={query} onChange={e => setQuery(e.target.value)} aria-label="Search apps" placeholder="Search apps"/>
      </div>}
      {apps?.length > 0 && !visible.length && <p role="status">No matching apps</p>}
      {apps?.length > 0 && <ul className="grid gap-3 @lg:grid-cols-2 @4xl:grid-cols-3">{visible.map((a) => <li key={a.id} className="flex min-w-0 *:w-full"><AppCard a={a} onOpen={onOpen} onAsk={onAsk}/></li>)}</ul>}
    </div>
    <Dialog open={making} onOpenChange={setMaking}><DialogContent className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>New app</DialogTitle><DialogDescription className="sr-only">Describe the app you want.</DialogDescription></DialogHeader>
      {form}
    </DialogContent></Dialog>
  </section>;
}
