'use client';

// The line along the bottom: connection, branch, usage left, the terminal panel, notifications and theme. On a phone, only the first and the usage.
import { Bell, BellOff, GitBranch, Moon, SquareTerminal, Sun } from 'lucide-react';
import StatusDot from './status-dot';
import UsageBar from './usage';

const ICON = 'flex h-full items-center gap-1 px-1.5 hover:bg-accent';

export default function StatusBar({ connected, branch, provider, narrow, theme, onTheme, notify, panel, onPanel }) {
  return <footer aria-label="Status" className="status-bar flex h-[calc(22px+env(safe-area-inset-bottom))] shrink-0 pb-[env(safe-area-inset-bottom)] items-center gap-1 border-t bg-sidebar px-2 text-[11px] text-muted-foreground">
    <span className="flex items-center gap-1.5 px-1" role="status"><StatusDot state={connected ? 'finished' : 'failed'}/><span className={narrow ? 'sr-only' : ''}>{connected ? 'Connected' : 'Offline'}</span></span>
    {!narrow && branch && <span className="flex items-center gap-1 px-1" title="Branch"><GitBranch className="size-3"/>{branch}</span>}
    <UsageBar compact provider={provider || 'claude'}/>
    {!narrow && <span className="ml-auto flex h-full items-center">
      <button type="button" className={ICON} onClick={onPanel} aria-pressed={!!panel} aria-label="Toggle panel" title="Terminal panel (Ctrl+`)"><SquareTerminal className="size-3"/></button>
      <button type="button" className={ICON} onClick={notify.toggle} aria-pressed={notify.on} aria-label="Notifications" title={notify.on ? 'Notifications on' : 'Notifications off'}>{notify.on ? <Bell className="size-3"/> : <BellOff className="size-3"/>}</button>
      <button type="button" className={ICON} onClick={onTheme} aria-label="Toggle theme" title={theme === 'dark' ? 'Light theme' : 'Dark theme'}>{theme === 'dark' ? <Sun className="size-3"/> : <Moon className="size-3"/>}</button>
    </span>}
  </footer>;
}
