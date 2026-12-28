'use client';

// The settings screens that are more than a switch: OpenCode's providers and settings, people, secrets and the rest. MCP servers, skills and plugins are in ./connectors.
import { useState } from 'react';
import { Muted } from './forms';
import OpencodeSettings from './opencode-settings';
import People from './people';
import Teams from './teams';
import CostsScreen from './costs';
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

// each screen, and the permission it takes to show it
const PANES = { providers: [Providers, 'providers'], opencode: [OpencodeSettings, 'tools'], people: [People, 'people'], teams: [Teams, 'see'], costs: [CostsScreen, 'see'], organisation: [Organisation, 'people'], workspaces: [Workspaces, 'team.members'], shared: [SharedDefaults, 'tools'], secrets: [Secrets, 'secrets'], status: [Status, 'server'], members: [MemberChats, 'chats.others'], audit: [Audit, 'audit'], data: [Data, 'account'], security: [Account, 'account'] };
// the screens that show one workspace's own set-up
const PER_SPACE = ['providers', 'opencode'];

// without workspaces what is set up is everyone's: OpenCode settings change for all only by an administrator
function Pane({ id, onAsk }) {
  const [Screen, permission] = PANES[id];
  const own = !!useSpaces(), space = useSpace();
  const why = useWhy(permission), shared = useWhy('providers');
  if (why) return <Refused>{why}</Refused>;
  return <>{id === 'opencode' && shared && !own && <Muted>What is set up for all projects can be changed by an administrator only.</Muted>}<Screen key={space} onAsk={onAsk}/></>;
}

export default function SettingsPane({ id }) {
  const [ask, setAsk] = useState(null);
  return <>
    {PER_SPACE.includes(id) && <SpaceSwitch className="mb-2 self-start" onChange={(next) => { mayLeave(() => chooseSpace(next)); return false; }}/>}
    <div className="min-h-0 flex-1 overflow-auto text-sm"><Pane id={id} onAsk={setAsk}/></div>
    <Confirm ask={ask} onClose={() => setAsk(null)}/>
  </>;
}
