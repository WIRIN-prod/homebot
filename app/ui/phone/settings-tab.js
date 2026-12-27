'use client';

// The phone's fourth tab: a list whose rows push ?set= screens, and Lock. SettingsScreen is the screen each row pushes.
import dynamic from 'next/dynamic';
import { Activity, Building2, Boxes, Bell, Blocks, ChevronRight, History, Info, LogOut, Plug, SunMoon, Cpu, SlidersHorizontal, Users, UsersRound, ShieldCheck, Share2, KeyRound, MessagesSquare, ScrollText, Database } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SidebarMenu } from '@/components/ui/sidebar';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { KindSwitches } from '../agents';
import Costs from '../costs';
import { useMe } from '../me';
import { areas } from '../../../lib/admin';
import AppMenu from '../app-menu';
import { native } from '../../../lib/app';
import { PhoneHeader, TabPage } from './phone-shell';

const CustomizeTabs = dynamic(() => import('../customize').then((m) => m.CustomizeTabs), { ssr: false });

export const SETTINGS = [
  ['connectors', 'Connectors', Plug], ['plugins', 'Plugins & skills', Blocks], ['providers', 'OpenCode providers', Cpu], ['opencode', 'OpenCode settings', SlidersHorizontal], ['history', 'History', History],
  ['shared', 'Shared with agents', Share2], ['people', 'People', Users], ['teams', 'Teams', UsersRound], ['organisation', 'Organisation', Building2], ['workspaces', 'Workspaces', Boxes], ['secrets', 'Secrets', KeyRound], ['members', 'Members’ chats', MessagesSquare], ['audit', 'Audit log', ScrollText], ['data', 'Data', Database], ['status', 'Status', Activity], ['security', 'Account', ShieldCheck], ['notifications', 'Notifications', Bell], ['appearance', 'Appearance', SunMoon], ['about', 'About', Info],
];
// the rows of an Admin screen are a group of their own; the rest keep their two
const AGENTS = SETTINGS.slice(0, 6).map(([id]) => id);
const Label = ({ children }) => <h2 className="px-4 pt-4 pb-1.5 text-xs font-semibold text-muted-foreground">{children}</h2>;
const rowClass = 'flex h-11 w-full items-center gap-3 px-4 text-left text-sm transition-colors hover:bg-accent active:bg-accent [&>svg]:size-4 [&>svg]:shrink-0';

// onOpen(id) pushes ?set=id; onLock signs out
export default function SettingsTab({ onOpen, onLock }) {
  const { admin, rest } = areas(SETTINGS.map(([id]) => id), useMe());
  const groups = [['Agents', AGENTS], ['Admin', admin], ['This app', rest.filter((id) => !AGENTS.includes(id))]];
  return <TabPage title="Settings">
    {groups.map(([label, ids]) => ids.length > 0 && <section key={label}><Label>{label}</Label>{label === 'Admin' && <div className="mx-3 mb-2"><Costs/></div>}<ul className="mx-3 divide-y overflow-hidden rounded-xl border bg-card shadow-xs">
      {SETTINGS.filter(([id]) => ids.includes(id)).map(([id, title, Icon]) => <li key={id}><button type="button" className={`settings-row ${rowClass}`} onClick={() => onOpen(id)}>
        <Icon className="text-muted-foreground" aria-hidden/><span className="flex-1">{title}</span><ChevronRight className="text-muted-foreground" aria-hidden/>
      </button></li>)}
    </ul></section>)}
    <div className="mx-3 mt-4 overflow-hidden rounded-xl border bg-card shadow-xs"><button type="button" className={rowClass} onClick={onLock}><LogOut className="text-muted-foreground" aria-hidden/><span>Lock</span></button></div>
  </TabPage>;
}

// id: one of SETTINGS; history: the past chats list; notify: useAgents' on, toggle, off, toggleKind, canAllow, allow
export function SettingsScreen({ id, onBack, history, notify, theme, onTheme, look, onLook }) {
  const title = SETTINGS.find(([key]) => key === id)?.[1] || 'Settings';
  const app = native();
  const body = {
    connectors: <CustomizeTabs only={['mcp']}/>,
    plugins: <CustomizeTabs tab="plugins" only={['plugins', 'skills']}/>,
    providers: <CustomizeTabs only={['providers']}/>,
    opencode: <CustomizeTabs only={['opencode']}/>,
    shared: <CustomizeTabs only={['shared']}/>,
    people: <CustomizeTabs only={['people']}/>,
    teams: <CustomizeTabs only={['teams']}/>,
    organisation: <CustomizeTabs only={['organisation']}/>,
    workspaces: <CustomizeTabs only={['workspaces']}/>,
    secrets: <CustomizeTabs only={['secrets']}/>,
    members: <CustomizeTabs only={['members']}/>,
    audit: <CustomizeTabs only={['audit']}/>,
    data: <CustomizeTabs only={['data']}/>,
    status: <CustomizeTabs only={['status']}/>,
    security: <CustomizeTabs only={['security']}/>,
    notifications: <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs">
      <label className="flex items-center gap-3 text-sm"><span className="flex-1">Notifications</span>
        <Switch checked={notify.on} onCheckedChange={notify.toggle} aria-label="Notifications"/></label>
      <div className="flex flex-col gap-3 border-t pt-3"><KindSwitches notify={notify}/></div>
      {notify.canAllow && <Button variant="outline" size="sm" className="w-fit" onClick={notify.allow}><Bell data-icon="inline-start"/>Also notify me outside this tab</Button>}
    </div>,
    appearance: <div className="flex flex-col items-start gap-4">
      <ToggleGroup variant="outline" value={[theme || 'dark']} onValueChange={([v]) => v && v !== theme && onTheme()} aria-label="Theme">
        <ToggleGroupItem value="light">Light</ToggleGroupItem><ToggleGroupItem value="dark">Dark</ToggleGroupItem>
      </ToggleGroup>
      <ToggleGroup variant="outline" value={[look || 'vscode']} onValueChange={([v]) => v && onLook(v)} aria-label="Look">
        <ToggleGroupItem value="vscode">VS Code</ToggleGroupItem><ToggleGroupItem value="graphite">Graphite</ToggleGroupItem>
      </ToggleGroup>
    </div>,
    about: <div className="flex flex-col gap-1">
      <p className="text-sm font-semibold">Homebot</p>
      <p className="text-xs text-muted-foreground">{app ? `Android app ${app.version()}` : 'In the browser'}</p>
      <SidebarMenu className="mt-2 -mx-2"><AppMenu/></SidebarMenu>
    </div>,
  }[id];
  return <div className="flex min-h-0 flex-1 flex-col">
    <PhoneHeader title={title} onBack={onBack}/>
    {id === 'history' ? <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pt-2">{history}</div>
      : <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-4">{body || <p className="text-sm text-muted-foreground">Nothing here.</p>}</div>}
  </div>;
}
