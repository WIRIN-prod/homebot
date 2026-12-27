'use client';

// The phone's fifth tab: a list whose rows push ?set= screens, and Lock.
import { ChevronRight, LogOut } from 'lucide-react';
import Costs from '../costs';
import { useSettingsGroups } from '../settings';
import { TabPage } from './phone-shell';

const Label = ({ children }) => <h2 className="px-4 pt-4 pb-1.5 text-xs font-semibold text-muted-foreground">{children}</h2>;
const rowClass = 'flex h-11 w-full items-center gap-3 px-4 text-left text-sm transition-colors hover:bg-accent active:bg-accent [&>svg]:size-4 [&>svg]:shrink-0';

// onOpen(id) pushes ?set=id; onLock signs out
export default function SettingsTab({ onOpen, onLock }) {
  const groups = useSettingsGroups();
  return <TabPage title="Settings">
    {groups.map(([label, rows]) => <section key={label}><Label>{label}</Label>{label === 'Admin' && <div className="mx-3 mb-2"><Costs/></div>}<ul className="mx-3 divide-y overflow-hidden rounded-xl border bg-card shadow-xs">
      {rows.map(([id, title, Icon]) => <li key={id}><button type="button" className={`settings-row ${rowClass}`} onClick={() => onOpen(id)}>
        <Icon className="text-muted-foreground" aria-hidden/><span className="flex-1">{title}</span><ChevronRight className="text-muted-foreground" aria-hidden/>
      </button></li>)}
    </ul></section>)}
    <div className="mx-3 mt-4 overflow-hidden rounded-xl border bg-card shadow-xs"><button type="button" className={rowClass} onClick={onLock}><LogOut className="text-muted-foreground" aria-hidden/><span>Lock</span></button></div>
  </TabPage>;
}
