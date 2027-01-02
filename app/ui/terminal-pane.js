'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Maximize2, X, Zap } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useIsMobile } from '@/hooks/use-mobile';
import StatusDot from './status-dot';
import KeyBar from './key-bar';
import QuickCommands, { useQuick } from './quick-commands';
import { tmux, W } from '../../lib/terminal/api';
import { oneLine } from '../../lib/quick';
import { Refused, useWhy } from './me';
import { ClosedTerminals, SLEEPS, useWorkspaceTerminals } from './sessions';

const asks = (p) => p.prompt || p.agent?.state === 'blocked';
const dotOf = (windows = []) => (windows.some((w) => (w.panes || []).some(asks)) ? 'asking' : windows.some((w) => w.running) ? 'running' : '');

// goto: { window, pane } to show once connected, from the agent list or a notification
// tabs: the open terminals' names, for a switcher where there is no workbench tab strip (phones); null hides it
export default function Terminal(props) {
  const why = useWhy('terminal');
  return why ? <section className="flex size-full min-w-0 flex-col bg-background" aria-label="Terminal"><header className="flex min-h-12 items-center border-b px-2">{props.nav}</header><Refused>{why}</Refused></section> : <TerminalPane {...props}/>;
}

function TerminalPane({ session, autoFocus = true, data, sessions, tabs, onSwitch, onCloseTab, goto, onWent, refresh, onGone, toast, onShowFiles, onFullWidth, nav }) {
  const sleeps = useWorkspaceTerminals(), phone = useIsMobile(); // a phone has its own way back, in nav
  const host = useRef(null);
  const engine = useRef(null);
  const view = useRef(null);
  const latest = useRef({});
  const [conn, setConn] = useState('wait');
  const [history, setHistory] = useState(false);
  const [tries, setTries] = useState(0);
  const [mods, setMods] = useState({ ctrl: false, alt: false });
  const [viewName, setViewName] = useState(null);

  // the window this pane shows: the one its tmux view is on, else the session's active one
  const index = view.current && data ? data.views[view.current] : undefined;
  const win = data?.windows.find((w) => w.index === index) || data?.windows.find((w) => w.active) || data?.windows[0] || null;
  latest.current = { win, refresh, onGone, toast };

  // quick commands, of the project the window's folder is in; `commands` says which way the list was opened
  const { quick, load } = useQuick(win?.cwd);
  const [commands, setCommands] = useState('');
  const openCommands = (how) => load().then(() => setCommands(how), (e) => toast(e.message));
  const type = (text) => {
    if (!oneLine(text)) return toast('Not typed: a terminal command is one line, without control characters.'); // checked again: Enter must stay yours
    engine.current?.paste(text);
    if (commands === 'header') setTimeout(() => engine.current?.focus()); // once the dialog is gone
  };

  useEffect(() => {
    let disposed = false;
    setConn('wait'); setHistory(false); setMods({ ctrl: false, alt: false }); view.current = null; setViewName(null);
    import('../../lib/terminal/engine').then(({ createTerminal }) => {
      if (disposed) return;
      engine.current = createTerminal(host.current, {
        session,
        focus: autoFocus,
        fontSize: Number(localStorage.getItem('homebot-term-font')) || 13,
        getWindow: () => latest.current.win,
        onState: (state, retry = 0) => { setConn(state); setTries(retry); },
        onView: (name) => { view.current = name; setViewName(name); },
        onScrollback: setHistory,
        onMods: setMods,
        onGone: () => latest.current.onGone(),
        refresh: () => latest.current.refresh(),
        toast: (message) => latest.current.toast(message),
      });
    });
    return () => { disposed = true; engine.current?.dispose(); engine.current = null; };
  }, [session]);

  useEffect(() => { if (win && !win.inMode) setHistory(false); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  // switches only this view: other devices looking at the session keep their window
  const show = (target) => tmux(`${W(view.current, target)}/select`, { method: 'POST' }).then(refresh, (e) => toast(e.message));
  useEffect(() => {
    if (!goto || !viewName) return;
    show(`${goto.window}.${goto.pane}`).finally(onWent);
  }, [goto, viewName]); // eslint-disable-line react-hooks/exhaustive-deps

  // a question anywhere in this session: say so, and offer the way there when it is not on screen
  const askWindow = win?.panes?.some(asks) ? win : data?.windows.find((w) => w.panes?.some(asks));
  const asking = askWindow?.panes.find(asks);

  return <section className="term-pane flex size-full min-h-0 min-w-0 flex-col bg-(--term-pane)" aria-label={`Terminal ${session}`}>
    <header className="term-head flex h-12 shrink-0 md:h-10 items-center gap-2 border-b bg-background px-2">
      <h1 className="sr-only">Terminal {session}</h1>
      {nav}
      {onShowFiles && !phone && <Button variant="outline" size="sm" onClick={onShowFiles}><ArrowLeft data-icon="inline-start"/>Files</Button>}
      {tabs && <Tabs value={session} onValueChange={(name) => onSwitch(name)} className="min-w-0 flex-1 items-center gap-1 data-horizontal:flex-row">
        <TabsList className="term-tabs min-w-0 shrink justify-start overflow-x-auto no-scrollbar" aria-label="Open sessions">
          {tabs.map((name) => {
            const s = sessions.find((x) => x.name === name), on = name === session;
            return <span className="term-tab flex shrink-0 items-center" key={name} ref={on ? (el) => el?.scrollIntoView({ inline: 'nearest', block: 'nearest' }) : undefined}>
              <TabsTrigger value={name} title={s?.windows.find((w) => w.active)?.cwd || name}><StatusDot state={dotOf(s?.windows)} said/>{name}</TabsTrigger>
            </span>;
          })}
        </TabsList>
        <Button variant="ghost" size="icon-xs" className="shrink-0" onClick={() => onCloseTab(session)} aria-label={`Close tab ${session}`}><X/></Button>
      </Tabs>}
      <Badge variant="outline" className={`term-conn ${conn} ml-auto gap-1.5`} role="status"><StatusDot state={conn === 'ok' ? 'running' : 'asking'} className="animate-none"/><span className="max-sm:sr-only">{conn === 'ok' ? 'Connected' : conn === 'wait' ? 'Connecting…' : 'Offline'}</span></Badge>
      <Button variant="ghost" size="sm" className="term-commands" onClick={() => openCommands('header')}><Zap data-icon="inline-start"/>Commands</Button>
      {onFullWidth && <Button variant="ghost" size="icon-sm" onClick={onFullWidth} aria-label="Terminal full width" title="Terminal full width"><Maximize2/></Button>}
    </header>
    {data?.windows.length > 1 && <Tabs value={String(win?.index)} onValueChange={(index) => viewName && show(Number(index))} className="shrink-0 border-b bg-background px-2 py-1">
      <TabsList variant="line" className="window-tabs max-w-full justify-start overflow-x-auto no-scrollbar" aria-label="Windows">
        {data.windows.map((w) => <TabsTrigger key={w.index} value={String(w.index)} title={w.cwd}><StatusDot state={dotOf([w])} said/><span className="text-muted-foreground">{w.index}</span>{w.name}</TabsTrigger>)}
      </TabsList>
    </Tabs>}
    {sleeps && <>
      <p className="shrink-0 border-b bg-background px-3 py-1 text-xs text-muted-foreground">{SLEEPS}</p>
      <ClosedTerminals className="shrink-0 border-b bg-background px-3 py-2" onReopened={refresh}/>
    </>}
    {asking && <div className="term-ask flex shrink-0 items-center gap-3 border-b bg-background px-3 py-2 text-sm" role="status">
      <StatusDot state="asking"/>
      <span className="min-w-0 flex-1 truncate">{askWindow !== win && <b>{askWindow.name} </b>}{asking.prompt?.question || asking.status?.last || 'Waiting for you'}</span>
      {askWindow !== win ? <Button size="sm" onClick={() => viewName && show(`${askWindow.index}.${asking.index}`)}>Go</Button> : <small className="text-muted-foreground">answer below</small>}
    </div>}
    <div className="relative min-h-0 flex-1">
      <div className="term-host absolute inset-2 overflow-hidden rounded-lg" ref={host}/>
      {conn === '' && <div className="term-banner absolute top-3 left-1/2 flex w-max max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-3 rounded-xl border bg-popover py-1.5 pr-1.5 pl-3 text-xs shadow-lg">{tries > 2 ? 'Can’t reach the terminal server. Retrying…' : 'Reconnecting…'}<Button variant="secondary" size="xs" onClick={() => engine.current?.reconnect()}>Retry now</Button></div>}
      {history && <div className="term-history absolute bottom-3 left-1/2 flex w-max max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-3 rounded-xl border bg-popover py-1.5 pr-1.5 pl-3 text-xs shadow-lg">History · scroll down to return<Button variant="secondary" size="xs" onClick={() => engine.current?.exitHistory()}>Exit</Button></div>}
    </div>
    <KeyBar engine={engine} mods={mods} onCommands={() => openCommands('keys')}/>
    <QuickCommands open={!!commands} onClose={() => setCommands('')} phone={commands === 'keys'} quick={quick} load={load} onType={type}/>
  </section>;
}
