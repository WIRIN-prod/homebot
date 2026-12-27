'use client';

// The settings screens that are more than a switch: OpenCode's providers and settings, people, secrets and the rest. MCP servers, skills and plugins are in ./connectors.
import { useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Muted } from './forms';
import OpencodeSettings from './opencode-settings';
import People from './people';
import Teams from './teams';
import Secrets from './secrets';
import Account from './account';
import Data from './data';
import { Audit, MemberChats } from './audit';
import Status from './status';
import Organisation from './organisation';
import Workspaces from './workspaces';
import SharedDefaults from './shared-defaults';
import SpaceSwitch, { useSpace } from './space-switch';
import { mayLeave } from '../../lib/unsaved';
import { chooseSpace } from '../../lib/space';
import { Confirm } from './confirm';
import Providers from './providers';
import { Refused, useSpaces, useWhy } from './me';

// each tab's name, screen, and the permission it takes to show it
const PANES = { providers: ['Providers', Providers, 'providers'], opencode: ['OpenCode', OpencodeSettings, 'tools'], people: ['People', People, 'people'], teams: ['Teams', Teams, 'see'], organisation: ['Organisation', Organisation, 'people'], workspaces: ['Workspaces', Workspaces, 'team.members'], shared: ['Shared', SharedDefaults, 'tools'], secrets: ['Secrets', Secrets, 'secrets'], status: ['Status', Status, 'server'], members: ['Members’ chats', MemberChats, 'chats.others'], audit: ['Audit log', Audit, 'audit'], data: ['Data', Data, 'account'], security: ['Account', Account, 'account'] };
// the tabs that show one workspace's own set-up
const PER_SPACE = ['providers', 'opencode'];

// without workspaces what is set up is everyone's: OpenCode settings change for all only by an administrator
function Pane({ tab, onAsk }) {
  const [, Screen, permission] = PANES[tab];
  const own = !!useSpaces(), space = useSpace();
  const why = useWhy(permission), shared = useWhy('providers');
  if (why) return <Refused>{why}</Refused>;
  return <>{tab === 'opencode' && shared && !own && <Muted>What is set up for all projects can be changed by an administrator only.</Muted>}<Screen key={space} onAsk={onAsk}/></>;
}

// what a settings screen shows; with one tab there is no tab list
export function CustomizeTabs({ tab, only }) {
  const [ask, setAsk] = useState(null);
  const [open, setOpen] = useState(only.includes(tab) ? tab : only[0]);
  return <>
    {PER_SPACE.includes(open) && <SpaceSwitch className="mb-2 self-start" onChange={(next) => { mayLeave(() => chooseSpace(next)); return false; }}/>}
    <Tabs value={open} onValueChange={(next) => mayLeave(() => setOpen(next))} className="min-h-0 flex-1">
      {only.length > 1 && <TabsList className="max-w-full justify-start overflow-x-auto">{only.map((key) => <TabsTrigger key={key} value={key}>{PANES[key][0]}</TabsTrigger>)}</TabsList>}
      {only.map((key) => <TabsContent key={key} value={key} className="min-h-0 overflow-auto"><Pane tab={key} onAsk={setAsk}/></TabsContent>)}
    </Tabs>
    <Confirm ask={ask} onClose={() => setAsk(null)}/>
  </>;
}

