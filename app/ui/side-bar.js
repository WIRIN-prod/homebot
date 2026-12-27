'use client';

// The way around: a rail (bottom tabs on a phone) and, beside it, the list for the tab you are on.
import { useEffect } from 'react';
import { Blocks, Folder, History, House, LogOut, MessageCircle, Moon, Plus, Search, Settings, SquareTerminal, Sun, Bell, BellOff, Braces, Code2, Asterisk, FolderPlus, Workflow, SquareKanban, ShieldCheck, Palette } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Sidebar, SidebarContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarRail, useSidebar } from '@/components/ui/sidebar';
import { KindSwitches } from './agents';
import AppMenu from './app-menu';
import { useWhy } from './me';

const TABS = { chats: ['Chats', MessageCircle], files: ['Files', Folder], history: ['History', History], apps: ['Apps', Workflow], settings: ['Settings', Settings] };
// Home has the chats beside it, and so does the Board until it has a list of its own
const LIST = { home: 'chats', board: 'chats' };

// on a phone the lists close when you go somewhere
function Drawer({ signal }) {
  const { setOpenMobile } = useSidebar();
  useEffect(() => { setOpenMobile(false); }, [signal]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function RailButton({ label, short = label, icon: Icon, active, count, className, onClick }) {
  return <Button variant="ghost" onClick={onClick} aria-label={label} aria-current={active ? 'page' : undefined} title={label}
    className={cn('relative h-12 w-full flex-col gap-0.5 rounded-none text-muted-foreground before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-[image:var(--accent-gradient)] before:opacity-0 before:transition-opacity focus-visible:bg-sidebar-accent focus-visible:ring-0 max-md:h-14 max-md:flex-1 max-md:before:inset-x-3 max-md:before:inset-y-auto max-md:before:top-0 max-md:before:h-0.5 max-md:before:w-auto', active && 'text-accent-foreground before:opacity-100', className)}>
    <Icon className="size-5"/>
    <span className="text-xs md:hidden" aria-hidden="true">{short}</span>
    {count > 0 && <span className="count-pill absolute top-1.5 left-1/2 ml-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-xs font-bold text-background">{count}</span>}
  </Button>;
}

export default function SideBar({ section, go, moves, onNewChat, waiting, asking, chats, files, history, notify, theme, onTheme, look, onLook, onLock, onSearch, onCustomize, onAdmin, onStart, onTerminal, onProject, apps }) {
  const tab = LIST[section] || section;
  const noChat = useWhy('chat'), noTerminal = useWhy('terminal');
  const row = (key, label, Icon, onClick, props) => <SidebarMenuItem key={key}><SidebarMenuButton className="px-3" onClick={onClick} {...props}><Icon/><span>{label}</span></SidebarMenuButton></SidebarMenuItem>;
  const rail = (key, extra) => <RailButton key={key} label={TABS[key][0]} icon={TABS[key][1]} active={section === key} onClick={go[key]} {...extra}/>;
  return <>
    <Drawer signal={moves}/>
    <Sidebar>
      <div className="flex min-h-0 flex-1 max-md:flex-col-reverse">
        <nav className="flex w-12 shrink-0 flex-col bg-rail max-md:w-full max-md:flex-row" aria-label="Sections">
          <RailButton label="Home" icon={House} active={section === 'home'} onClick={go.home}/>
          {rail('chats', { count: waiting })}
          {rail('files')}
          {rail('history')}
          {rail('apps')}
          <RailButton label="Board" icon={SquareKanban} active={section === 'board'} count={asking} onClick={go.board}/>
          <RailButton label="Customize" icon={Blocks} className="max-md:hidden" onClick={() => onCustomize()}/>
          {onAdmin && <RailButton label="Admin" icon={ShieldCheck} className="max-md:hidden" onClick={onAdmin}/>}
          {rail('settings', { short: 'More', className: 'md:mt-auto' })}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex h-(--tabs) shrink-0 items-center gap-1 pr-2 pl-4">
            <h2 className="flex-1 text-base font-semibold tracking-tight">{TABS[tab][0]}</h2>
            {(tab === 'chats' || tab === 'files') && <Button variant="ghost" size="icon-sm" onClick={onSearch} aria-label="Search" title="Search ( / )"><Search/></Button>}
            {tab === 'chats' && <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm"/>} aria-label="New session" title="New session in this folder"><Plus/></DropdownMenuTrigger>
              <DropdownMenuContent className="w-44" align="end">
                <DropdownMenuGroup>
                  <DropdownMenuItem disabled={!!noChat} title={noChat || undefined} onClick={onNewChat}><MessageCircle/>New chat</DropdownMenuItem>
                  <DropdownMenuItem disabled={!!noChat} title={noChat || undefined} onClick={() => onStart('claude')}><Asterisk/>Claude</DropdownMenuItem>
                  <DropdownMenuItem disabled={!!noChat} title={noChat || undefined} onClick={() => onStart('codex')}><Code2/>Codex</DropdownMenuItem>
                  <DropdownMenuItem disabled={!!noChat} title={noChat || undefined} onClick={() => onStart('opencode')}><Braces/>OpenCode</DropdownMenuItem>
                  <DropdownMenuItem disabled={!!noTerminal} title={noTerminal || undefined} onClick={onTerminal}><SquareTerminal/>Terminal</DropdownMenuItem>
                  <DropdownMenuItem disabled={!!noChat} title={noChat || undefined} onClick={onProject}><FolderPlus/>New project</DropdownMenuItem>
                  {(noChat || noTerminal) && <p className="px-2 py-1.5 text-xs text-muted-foreground">{noChat || noTerminal}</p>}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>}
          </header>
          <SidebarContent className="gap-1">
            {tab === 'chats' && chats}
            {tab === 'files' && files}
            {tab === 'history' && history}
            {tab === 'apps' && apps}
            {/* always there: the Android app is told its setting when this loads */}
            <SidebarMenu className={cn(tab !== 'settings' && 'hidden')}>
              {row('notify', notify.on ? 'Notifications: on' : 'Notifications: off', notify.on ? Bell : BellOff, notify.toggle, { 'aria-label': 'Agent notifications', 'aria-pressed': notify.on })}
              <SidebarMenuItem className="flex flex-col gap-3 py-2 pr-3.5 pl-9.5"><KindSwitches notify={notify}/></SidebarMenuItem>
              <SidebarMenuItem className="md:hidden"><SidebarMenuButton className="px-3" onClick={() => onCustomize()}><Blocks/><span>Customize</span></SidebarMenuButton></SidebarMenuItem>
              {onAdmin && <SidebarMenuItem className="md:hidden"><SidebarMenuButton className="px-3" onClick={onAdmin}><ShieldCheck/><span>Admin</span></SidebarMenuButton></SidebarMenuItem>}
              <AppMenu/>
              {row('theme', theme === 'dark' ? 'Light theme' : 'Dark theme', theme === 'dark' ? Sun : Moon, onTheme)}
              {row('look', look === 'graphite' ? 'Look: Graphite' : 'Look: VS Code', Palette, () => onLook(look === 'graphite' ? 'vscode' : 'graphite'))}
              {row('lock', 'Lock library', LogOut, onLock)}
            </SidebarMenu>
          </SidebarContent>
        </div>
      </div>
      <SidebarRail/>
    </Sidebar>
  </>;
}
