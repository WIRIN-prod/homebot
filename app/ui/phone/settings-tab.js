'use client';

// The phone's fifth tab: a list whose rows push ?set= screens, and Lock.
import { useState } from 'react';
import { CalendarClock, Folder, Search, ChevronRight, LogOut } from 'lucide-react';
import { useSettingsGroups } from '../settings';
import { TabPage } from './phone-shell';

const Label = ({ children }) => <h2 className="px-4 pt-4 pb-1.5 text-xs font-semibold text-muted-foreground">{children}</h2>;
const rowClass = 'flex h-11 w-full items-center gap-3 px-4 text-left text-sm transition-colors hover:bg-accent active:bg-accent [&>svg]:size-4 [&>svg]:shrink-0';

// onOpen(id) pushes ?set=id; onLock signs out
export default function SettingsTab({ onOpen, onLock, onFiles, onScheduled, onSearch }) {
  const [query, setQuery] = useState('');
  const groups = useSettingsGroups().map(([label, rows]) => [label, rows.filter(([, title]) => title.toLowerCase().includes(query.trim().toLowerCase()))]).filter(([, rows]) => rows.length);
  return <TabPage title="More">
    <div className="grid grid-cols-3 gap-2 p-3">
      {[[Folder,'Files',onFiles],[CalendarClock,'Scheduled',onScheduled],[Search,'Search',onSearch]].map(([Icon,label,action]) =>
        <button key={label} className="flex flex-col items-center gap-2 rounded-xl border bg-card py-4 text-xs font-medium" onClick={action}><Icon className="size-5 text-primary"/>{label}</button>)}
    </div>
    <div className="px-3"><input type="search" className="workspace-search" aria-label="Find a setting" placeholder="Find a setting" value={query} onChange={e => setQuery(e.target.value)}/>{!groups.length && <p role="status" className="p-3">No matching settings</p>}</div>
    {groups.map(([label, rows]) => <section key={label}><Label>{label}</Label><ul className="mx-3 divide-y overflow-hidden rounded-xl border bg-card shadow-xs">
      {rows.map(([id, title, Icon]) => <li key={id}><button type="button" className={`settings-row ${rowClass}`} onClick={() => onOpen(id)}>
        <Icon className="text-muted-foreground" aria-hidden/><span className="flex-1">{title}</span><ChevronRight className="text-muted-foreground" aria-hidden/>
      </button></li>)}
    </ul></section>)}
    <div className="mx-3 mt-4 overflow-hidden rounded-xl border bg-card shadow-xs"><button type="button" className={rowClass} onClick={onLock}><LogOut className="text-muted-foreground" aria-hidden/><span>Lock</span></button></div>
  </TabPage>;
}
