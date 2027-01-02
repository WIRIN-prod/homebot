'use client';

// A chat that has not started: choose where and with whom, then type. It is made when the first message goes.
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, MessageSquarePlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Skeleton } from '@/components/ui/skeleton';
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import Composer from './composer';
import GitBar, { useGit } from './git-bar';
import { Problem } from './forms';
import { AGENT_ICON } from './projects';
import { useCommands } from './use-commands';
import OpencodeSetup from './opencode-setup';
import { SettingsControls, useAgentSettings } from './agent-settings';
import { agentApi, modesFor, PROVIDERS } from '../../lib/chat';
import { Refused, useWhy } from './me';

const stored = (key) => { try { return localStorage.getItem(key) || ''; } catch { return ''; } };
const keep = (key, value) => { try { localStorage.setItem(key, value); } catch {} };

// where: a project's id, 'files' for the library itself, or '1' when nothing has been chosen
export default function NewChatPane(props) {
  const why = useWhy('chat');
  return why ? <section className="new-chat flex size-full min-w-0 flex-col bg-background" aria-label="New chat"><header className="flex min-h-12 items-center gap-2 border-b pr-2 pl-3">{props.nav}<h1 className="text-base font-bold">New chat</h1></header><Refused>{why}</Refused></section> : <NewChat {...props}/>;
}

function NewChat({ shared, where, projects, loaded, down, onRetry, hostRoot, ready, nav, onWhere, onCreated, onCustomize }) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const going = useRef(false);
  const [again, setAgain] = useState(0);

  const folders = projects.filter((p) => p.cwd);
  const find = (id) => (id === 'files' ? { id, cwd: hostRoot } : typeof id === 'string' && id.startsWith('/') ? { id, cwd: id } : folders.find((p) => p.id === id));
  const chosen = find(where) || find(stored('homebot-new-where')) || folders[0] || find('files');
  const cwd = loaded ? chosen.cwd : '';
  const items = [...folders.map((p) => ({ value: p.id, label: p.label })), ...(chosen.id.startsWith('/') ? [{ value: chosen.id, label: `Folder: ${chosen.id.split('/').filter(Boolean).pop() || chosen.id}` }] : []), { value: 'files', label: 'Files' }];

  const { provider, setProvider, settings, change, catalog, reload } = useAgentSettings({ ready, cwd });
  function agent(next) {
    if (next) setProvider(next); // '' is pressing the chosen one again
  }
  const [worktree, setWorktree] = useState(false);
  const git = useGit(cwd);
  const commands = useCommands({ provider, cwd, onCustomize, onDone: reload });
  async function start({ text, files }) {
    text = commands.take(text);
    if (going.current) return false;
    going.current = true; setStarting(true); setError('');
    let session;
    try {
      ({ session } = await agentApi('sessions', { provider, cwd, project: folders.some((p) => p.id === chosen.id) ? chosen.id : '', ...settings, ...(worktree && git.info?.repo ? { worktree: true, worktreeName: text.slice(0, 40) } : {}) }));
      await agentApi(`sessions/${session.id}/send`, { text, files });
    } catch (e) {
      if (session) await agentApi(`sessions/${session.id}/close`, {}).catch(() => {}); // nothing was said in it
      setError(e.message); setStarting(false); going.current = false;
      return false;
    }
    await onCreated(session.id);
    return true;
  }

  return <section className="new-chat flex size-full min-h-0 min-w-0 flex-col bg-background" aria-label="New chat">
    <header className="flex min-h-12 shrink-0 items-center gap-2 border-b py-1.5 pr-2 pl-3">{nav}<h1 className="text-base font-bold">New chat</h1></header>
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="chat-start mx-auto mt-[12dvh] mb-auto flex w-full max-w-3xl flex-col gap-4 p-4">
        <div className="chat-intro">
          <MessageSquarePlus className="mb-4 size-10 rounded-xl bg-sidebar-accent p-2 text-primary"/>
          <h2 className="text-2xl font-semibold tracking-tight">What are we working on?</h2>
          <p className="mt-1 text-sm text-muted-foreground">Choose a project, then say what you want. Type / for commands or @ to attach a file.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={chosen.id} onValueChange={(id) => { keep('homebot-new-where', id); onWhere(id); }} items={items}>
            <SelectTrigger size="sm" className="max-w-full" aria-label="Project"><SelectValue/></SelectTrigger>
            <SelectContent><SelectGroup>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
          </Select>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={cwd}>{cwd}</span>
        </div>
        {starting && <Marker role="status"><MarkerIcon><Spinner/></MarkerIcon><MarkerContent className="shimmer">{worktree && (chosen.copy || chosen.setup) ? 'Setting up the new folder' : 'Starting'}</MarkerContent></Marker>}
        {commands.ran.map((r, i) => <Marker key={i} className="chat-ran text-xs"><MarkerContent><pre className="max-h-40 overflow-auto font-mono whitespace-pre-wrap">{`$ ${r.command}\n${r.output}${r.exit ? `\n(exit ${r.exit})` : ''}`}</pre></MarkerContent></Marker>)}
        {commands.notice && <Marker className="chat-notice text-xs" role="status"><MarkerContent>{commands.notice}</MarkerContent></Marker>}
        <Problem title={error ? 'Not sent. Your message is still in the box.' : ''} onRetry={error ? () => setAgain((n) => n + 1) : undefined}>{error || commands.error}</Problem>
        {!loaded && (down ? <Problem title="A chat cannot start now" onRetry={onRetry}>{down}</Problem> : <Skeleton className="h-24"/>)}
        {cwd && <OpencodeSetup provider={provider} cwd={cwd} onReady={reload} onCustomize={onCustomize}/>}
        {cwd && <Composer session={{ id: 'new', ...settings }} provider={provider} cwd={cwd} catalog={catalog}
          busy={false} restore={shared} again={again} extra={{ side: true }} onSend={(message) => commands.run(message.text, message.files) || start(message)} onChange={change}/>}
        {cwd && <Collapsible className="chat-options">
          <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="max-w-full max-md:min-h-11 [&[data-panel-open]>svg]:rotate-180"/>}>
            <span className="truncate"><span className="sr-only">Options: </span>{[PROVIDERS[provider], modesFor(provider).find(([mode]) => mode === settings.mode)?.[1], worktree && git.info?.repo && 'Own branch'].filter(Boolean).join(' · ')}</span><ChevronDown data-icon="inline-end" className="transition-transform motion-reduce:transition-none" aria-hidden="true"/></CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col items-start gap-3 rounded-xl border bg-card p-3">
            <ToggleGroup variant="outline" size="sm" value={[provider]} onValueChange={([next]) => agent(next)} aria-label="Agent">
              {Object.entries(PROVIDERS).map(([key, name]) => { const Icon = AGENT_ICON[key]; return <ToggleGroupItem key={key} value={key} className="aria-pressed:border-sidebar-primary"><Icon data-icon="inline-start"/>{name}</ToggleGroupItem>; })}
            </ToggleGroup>
            <div className="flex max-w-full flex-wrap items-center gap-2"><SettingsControls provider={provider} {...settings} catalog={catalog} onChange={change}/></div>
            {git.info?.repo && <label className="own-branch flex items-center gap-2 text-sm max-md:min-h-11" title="A new branch in its own folder, so other chats in this project are not disturbed"><Switch size="sm" checked={worktree} onCheckedChange={setWorktree}/>Own branch</label>}
            <div className="w-full"><GitBar cwd={cwd}/></div>
          </CollapsibleContent>
        </Collapsible>}
      </div>
    </div>
  </section>;
}
