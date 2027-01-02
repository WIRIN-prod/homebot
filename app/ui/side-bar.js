'use client';

// The way around: a rail (bottom tabs on a phone) and, beside it, the list for the tab you are on.
import { arrows } from '../../lib/arrows';
import { useEffect, useState } from 'react';
import { CalendarClock, PanelsTopLeft, Folder, House, LogOut, MessageCircle, Plug, Plus, Search, Settings, SquareTerminal, FolderPlus, Workflow, SquareKanban } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Sidebar, SidebarContent, SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarRail, useSidebar } from '@/components/ui/sidebar';
import { keptScroll } from '../../lib/keep';
import { useSpace } from './space-switch';
import { useSpaces, useWhy } from './me';
import Boundary from './boundary';
import { CONNECTOR_PARTS, useSettingsGroups } from './settings';

const TABS = { chats: ['Chats', MessageCircle], files: ['Files', Folder], apps: ['Apps', Workflow], board: ['Board', SquareKanban], connectors: ['Connectors', Plug], settings: ['Settings', Settings] };
// Home has the chats beside it
const LIST = { home: 'chats' };

// on a phone the lists close when you go somewhere
function Drawer({ signal }) {
  const { setOpenMobile } = useSidebar();
  useEffect(() => { setOpenMobile(false); }, [signal]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function RailButton({ label, short = label, icon: Icon, active, count, className, onClick }) {
  return <Button variant="ghost" onClick={onClick} aria-label={count > 0 ? `${label}, ${count} waiting` : label} aria-current={active ? 'page' : undefined} title={label}
    className={cn('relative h-12 w-full flex-col gap-0.5 rounded-none text-muted-foreground before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-[image:var(--accent-gradient)] before:opacity-0 before:transition-opacity focus-visible:bg-sidebar-accent focus-visible:ring-0 max-md:h-14 max-md:flex-1 max-md:before:inset-x-3 max-md:before:inset-y-auto max-md:before:top-0 max-md:before:h-0.5 max-md:before:w-auto', active && 'text-accent-foreground before:opacity-100', className)}>
    <Icon className="size-5"/>
    <span className="rail-label" aria-hidden="true">{label}</span>
    {count > 0 && <span className="count-pill absolute top-1.5 left-1/2 ml-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-xs font-bold text-background" aria-hidden="true">{count}</span>}
  </Button>;
}

export default function SideBar({ section, go, moves, onNewChat, waiting, asking, chats, files, screen, onScreen, onLock, onSearch, onTerminal, onProject, apps, board, listRef }) {
  const [filter, setFilter] = useState('');
  const tab = LIST[section] || section;
  const space = useSpace();
  const spaces = useSpaces();
  const workspace = spaces?.find(s => s.id === space)?.label || 'Personal';
  const noChat = useWhy('chat'), noTerminal = useWhy('terminal');
  // Connectors has its own button, so it is not a row here
  const groups = useSettingsGroups();
  const canSeeWorkspaces = groups.some(([, rows]) => rows.some(([id]) => id === "workspaces"));
  const settings = groups.map(([label, rows]) => [label, rows.filter(([id, name]) => id !== 'connectors' && name.toLowerCase().includes(filter.trim().toLowerCase()))]).filter(([, rows]) => rows.length);
  const row = (key, label, Icon, onClick, props) => <SidebarMenuItem key={key}><SidebarMenuButton className="px-4" onClick={onClick} {...props}><Icon/><span>{label}</span></SidebarMenuButton></SidebarMenuItem>;
  const rail = (key, extra) => <RailButton key={key} label={TABS[key][0]} icon={TABS[key][1]} active={section === key} onClick={go[key]} {...extra}/>;
  return <>
    <Drawer signal={moves}/>
    <Sidebar>
      <div className="flex min-h-0 flex-1 max-md:flex-col-reverse">
        <nav className="flex w-12 shrink-0 flex-col bg-rail max-md:w-full max-md:flex-row" aria-label="Sections">
          <div className="brand"><PanelsTopLeft aria-hidden/>Homebot</div>
          {spaces?.length > 0 && canSeeWorkspaces && <button className="rail-workspace" title="Workspace settings" onClick={() => onScreen('workspaces')}>
            <span className="truncate">{workspace}</span><span className="text-xs text-muted-foreground">Workspace</span>
          </button>}
          <Button className="rail-search" size="sm" variant="outline" onClick={onSearch}><Search/>Search <kbd aria-hidden="true">Ctrl K</kbd></Button>
          <RailButton label="Home" icon={House} active={section === 'home'} onClick={go.home}/>
          {rail('chats', { count: waiting })}

          <RailButton label="Board" icon={SquareKanban} active={section === 'board'} count={asking} onClick={go.board}/>
          {rail('files')}
          {rail('apps')}
          <RailButton label="Scheduled" icon={CalendarClock} onClick={go.scheduled}/>
          {rail('connectors', { className: 'md:mt-auto' })}
          {rail('settings', { short: 'More' })}
        </nav>
        <aside ref={listRef} onKeyDown={arrows('[data-sidebar="menu-button"]')} aria-label={`${TABS[tab][0]} list`} className="context-list flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex h-(--tabs) shrink-0 items-center gap-1 pr-2 pl-4">
            <h2 className="flex-1 text-base font-semibold tracking-tight">{TABS[tab][0]}</h2>
            {(tab === 'chats' || tab === 'files') && <Button variant="ghost" size="icon-sm" onClick={onSearch} aria-label="Search" title="Search ( / )"><Search/></Button>}
            {tab === 'chats' && <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm"/>} aria-label="New session" title="New session in this folder"><Plus/></DropdownMenuTrigger>
              <DropdownMenuContent className="w-44" align="end">
                <DropdownMenuGroup>
                  <DropdownMenuItem disabled={!!noChat} title={noChat || undefined} onClick={onNewChat}><MessageCircle/>New chat</DropdownMenuItem>
                  <DropdownMenuItem disabled={!!noTerminal} title={noTerminal || undefined} onClick={onTerminal}><SquareTerminal/>Terminal</DropdownMenuItem>
                  <DropdownMenuItem disabled={!!noChat} title={noChat || undefined} onClick={onProject}><FolderPlus/>New project</DropdownMenuItem>
                  {(noChat || noTerminal) && <p className="px-2 py-1.5 text-xs text-muted-foreground">{noChat || noTerminal}</p>}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>}
          </header>
          {tab === 'settings' && <div className="px-3 pb-2"><input className="workspace-search" type="search" placeholder="Find a setting" aria-label="Find a setting" value={filter} onChange={e => setFilter(e.target.value)}/>{!settings.length && <p role="status" className="p-2 text-sm">No matching settings</p>}</div>}
          <SidebarContent ref={keptScroll(`list:${tab}`)} className="gap-1">
            <Boundary key={tab}>
            {tab === 'chats' && chats}
            {tab === 'files' && files}
            {tab === 'apps' && apps}
            {tab === 'board' && board}
            {tab === 'connectors' && <SidebarMenu>{CONNECTOR_PARTS.map(([id, title, Icon]) => row(id, title, Icon, () => onScreen(id), { isActive: screen === id, 'aria-current': screen === id ? 'page' : undefined }))}</SidebarMenu>}
            {tab === 'settings' && <>
              {settings.map(([label, rows]) => <SidebarGroup key={label} className="px-0 py-0.5">
                <SidebarGroupLabel className="h-(--row) px-4 text-xs font-medium text-muted-foreground">{label}</SidebarGroupLabel>
                <SidebarMenu>{rows.map(([id, title, Icon]) => row(id, title, Icon, () => onScreen(id), { isActive: screen === id, 'aria-current': screen === id ? 'page' : undefined }))}</SidebarMenu>
              </SidebarGroup>)}
              <SidebarMenu>{row('lock', 'Lock', LogOut, onLock)}</SidebarMenu>
            </>}
            </Boundary>
          </SidebarContent>
        </aside>
      </div>
      <SidebarRail/>
    </Sidebar>
  </>;
}
