'use client';

// For someone new among several: connect an agent account, then start a first chat. Gone once they have a chat.
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useMe } from './me';
import { agentApi } from '../../lib/chat';

export default function Welcome({ onAccount, onNewChat }) {
  const me = useMe();
  const [connect, setConnect] = useState(false);
  const show = !!me && !me.alone && !me.why.chat;
  useEffect(() => {
    if (show) agentApi('account/agents').then((d) => setConnect(d.on && d.allowed && !Object.values(d.signedIn).includes(true)), () => {});
  }, [show]);
  if (!show) return null;
  return <section className="welcome flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-xs" aria-label="Welcome">
    <h2 className="text-sm font-semibold">Welcome to Homebot</h2>
    <p className="text-sm text-muted-foreground">{connect ? 'Connect your agent account, then start your first chat.' : 'Start your first chat. Your chats are yours; your teams’ projects are on this screen.'}</p>
    <div className="flex flex-wrap gap-2">
      {connect && <Button size="sm" onClick={onAccount}>Connect an agent account</Button>}
      <Button size="sm" variant={connect ? 'outline' : 'default'} onClick={() => onNewChat()}>Start a chat</Button>
    </div>
  </section>;
}

// Nothing here yet: the one thing to do next. The same on Home at both sizes.
export const FirstProject = ({ onAdd }) => <section className="first-project flex flex-col items-start gap-2 rounded-xl border bg-card p-4 shadow-xs" aria-label="Add your first project">
  <h2 className="text-sm font-semibold">Add your first project</h2>
  <p className="text-sm text-muted-foreground">A project is a folder on your server. Agents work in it, and its chats stay together.</p>
  <Button className="max-md:min-h-11" onClick={onAdd}>Add project</Button>
</section>;
