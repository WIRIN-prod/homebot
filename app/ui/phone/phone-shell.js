'use client';

// The phone below 1000px: five tabs in a bottom bar over a swipeable pager, and pushed screens on top that Back pops.
// The route (the URL) says which tab and which screen; Shell owns it and builds what goes in them.
import { useCallback } from 'react';
import { ChevronLeft, MessageCircle, LayoutGrid, Ellipsis, SquareKanban, Workflow } from 'lucide-react';
import { Button } from '@/components/ui/button';
import Pager from './pager';
import Stack from './stack';
import { keptScroll } from '../../../lib/keep';

export const TABS = ['overview', 'projects', 'board', 'apps', 'settings'];
const LABEL = { projects: 'Chats', overview: 'Home', board: 'Board', apps: 'Apps', settings: 'More' };
const ICON = { projects: MessageCircle, overview: LayoutGrid, board: SquareKanban, apps: Workflow, settings: Ellipsis };
const PUSHED = ['s', 'file', 'term', 'path', 'chat', 'app', 'new', 'memory', 'project', 'set'];

// a screen opened with no tab named sits on the tab that owns it
export const phoneTab = (route) => (TABS.includes(route.tab) ? route.tab : route.app ? 'apps' : route.set && route.set !== 'history' ? 'settings' : 'projects');
// the tab on show in the pager, as the URL writes it; null where there is no pager or it is locked under a screen
export const tabInView = () => {
  const el = document.querySelector('.phone-pager');
  if (!el?.clientWidth || el.inert) return null;
  const id = TABS[Math.round(el.scrollLeft / el.clientWidth)];
  return id === 'projects' ? '' : id || null;
};
export const isPushed = (route) => PUSHED.some((key) => (key === 'path' ? route.path != null : key === 'set' ? !!route.set && route.set !== 'history' : !!route[key]));

// the header of every pushed screen: back, a title, a small line under it, a ⋯ menu
export function PhoneHeader({ title, sub, onBack, menu }) {
  return <header className="flex h-(--tabs) shrink-0 items-center gap-1 border-b pr-2 pl-1 [&>button]:size-11">
    <BackButton onBack={onBack}/>
    <div className="min-w-0 flex-1">
      <h1 className="truncate text-sm font-semibold">{title}</h1>
      {sub && <p className="truncate text-xs text-muted-foreground">{sub}</p>}
    </div>
    {menu}
  </header>;
}

// a tab's page: its title bar, and a scroller that never scrolls sideways (that would hold the tab swipe)
export const TabPage = ({ title, children }) => <div className="flex min-h-0 flex-1 flex-col">
  <header className="flex h-(--tabs) shrink-0 items-center border-b px-4"><h1 className="text-base font-semibold tracking-tight">{title}</h1></header>
  <div ref={keptScroll(`tab:${title}`)} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-2">{children}</div>
</div>;

export const BackButton =({ onBack }) => <Button variant="ghost" size="icon-sm" className="shrink-0" onClick={onBack} aria-label="Back"><ChevronLeft/></Button>;

export default function PhoneShell({ route, navigate, tabs, screen, screenKey }) { // onBack is Shell's, for the screens it builds
  const tab = phoneTab(route);
  const pushed = !!screen;
  // a tab change replaces the entry, so Back never walks through tabs
  // stay: a swipe already moved the pager; declining to leave unsaved text puts it back
  const go = useCallback((to) => {
    if (!to || to === phoneTab(route)) return;
    const stay = () => { const box = document.querySelector('.phone-pager'); box.scrollTo({ left: TABS.indexOf(phoneTab(route)) * box.clientWidth }); };
    navigate({ tab: to === 'projects' ? '' : to, ...(route.set === 'history' && { set: '' }) }, { replace: true, stay });
  }, [route, navigate]);
  return <div className="phone relative flex h-dvh w-full flex-col overflow-hidden bg-background">
    {/* the page you are on is the main part: a tab, or the screen over it */}
    <div role={pushed ? undefined : 'main'} className="flex min-h-0 flex-1 flex-col"><Pager pages={TABS.map((id) => ({ id, label: LABEL[id], node: tabs[id] }))} active={tab} onSettle={go} locked={pushed}/></div>
    <nav aria-label="Tabs" className={`grid h-[calc(64px+env(safe-area-inset-bottom))] shrink-0 grid-cols-5 gap-1 border-t bg-sidebar px-2 pt-1.5 pb-[env(safe-area-inset-bottom)] ${pushed ? 'invisible' : ''}`}>
      {TABS.map((id) => { const Icon = ICON[id], on = id === tab; return <button key={id} type="button" onClick={() => go(id)} aria-current={on ? 'page' : undefined}
        className={`flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-xl text-xs transition-[color,background-color,opacity] active:opacity-80 ${on ? 'bg-sidebar-primary/12 font-semibold text-sidebar-primary' : 'text-muted-foreground'}`}>
        <Icon className="size-5" aria-hidden/>{LABEL[id]}
      </button>; })}
    </nav>
    <Stack screen={screen} screenKey={screen ? screenKey : ''} back={route.back}/>
  </div>;
}
