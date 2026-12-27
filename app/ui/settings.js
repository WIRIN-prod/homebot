'use client';

// The settings screens, one set for both sizes: a phone lists them in its Settings tab and pushes one (?set=),
// a desktop lists them in the side panel and shows one as the page.
import dynamic from 'next/dynamic';
import { Activity, Building2, Boxes, Bell, Blocks, Info, Plug, SunMoon, Cpu, SlidersHorizontal, Users, UsersRound, ShieldCheck, Share2, KeyRound, MessagesSquare, ScrollText, Database } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SidebarMenu } from '@/components/ui/sidebar';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { KindSwitches } from './agents';
import AppMenu from './app-menu';
import { useMe } from './me';
import { firstScreen, settingsGroups } from '../../lib/admin';
import { native } from '../../lib/app';
import { PhoneHeader } from './phone/phone-shell';

const CustomizeTabs = dynamic(() => import('./customize').then((m) => m.CustomizeTabs), { ssr: false });

export const SETTINGS = [
  ['connectors', 'Connectors', Plug], ['plugins', 'Plugins & skills', Blocks], ['providers', 'OpenCode providers', Cpu], ['opencode', 'OpenCode settings', SlidersHorizontal],
  ['shared', 'Shared with agents', Share2], ['people', 'People', Users], ['teams', 'Teams', UsersRound], ['organisation', 'Organisation', Building2], ['workspaces', 'Workspaces', Boxes], ['secrets', 'Secrets', KeyRound], ['members', 'Members’ chats', MessagesSquare], ['audit', 'Audit log', ScrollText], ['data', 'Data', Database], ['status', 'Status', Activity], ['security', 'Account', ShieldCheck], ['notifications', 'Notifications', Bell], ['appearance', 'Appearance', SunMoon], ['about', 'About', Info],
];
// [group, rows of SETTINGS] this person has
export function useSettingsGroups() {
  const me = useMe();
  return settingsGroups(SETTINGS.map(([id]) => id), me).filter(([, ids]) => ids.length).map(([label, ids]) => [label, SETTINGS.filter(([id]) => ids.includes(id))]);
}
export const useFirstScreen = () => firstScreen(SETTINGS.map(([id]) => id), useMe());

// id: one of SETTINGS; notify: useAgents' on, toggle, off, toggleKind, canAllow, allow
export function SettingsScreen({ id, onBack, nav, notify, theme, onTheme, look, onLook }) {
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
  // the same header and width for every screen, so nothing jumps between them
  return <section className="settings-screen flex size-full min-h-0 flex-1 flex-col" aria-label={title}>
    {onBack ? <PhoneHeader title={title} onBack={onBack}/> : <header className="flex h-(--tabs) shrink-0 items-center gap-1 border-b px-3.5">{nav}<h1 className="truncate font-semibold">{title}</h1></header>}
    <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-4 [scrollbar-gutter:stable]">
      {/* keyed: two screens share CustomizeTabs, which must not keep the other's tab */}
      <div key={id} className={onBack ? 'contents' : 'mx-auto flex max-w-3xl flex-col'}>{body || <p className="text-sm text-muted-foreground">Nothing here.</p>}</div>
    </div>
  </section>;
}
