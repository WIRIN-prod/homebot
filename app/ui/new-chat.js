'use client';

// A chat that has not started: choose where and with whom, then type. It is made when the first message goes.
import { useEffect, useRef, useState } from 'react';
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
import { agentApi, modesFor, PROVIDERS, startAgent } from '../../lib/chat';

const stored = (key) => { try { return localStorage.getItem(key) || ''; } catch { return ''; } };
const keep = (key, value) => { try { localStorage.setItem(key, value); } catch {} };

// where: a project's id, 'files' for the library itself, or '1' when nothing has been chosen
export default function NewChat({ shared, where, projects, loaded, hostRoot, ready, nav, onWhere, onCreated, onCustomize }) {
  const [picked, setProvider] = useState('');
  const provider = picked || startAgent(stored('homebot-new-agent'), ready);
  const [settings, setSettings] = useState({ mode: 'ask', model: '', effort: '' });
  const [catalog, setCatalog] = useState(null);
  const [round, setRound] = useState(0);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const going = useRef(false);

  const folders = projects.filter((p) => p.cwd);
  const find = (id) => (id === 'files' ? { id, cwd: hostRoot } : folders.find((p) => p.id === id));
  const chosen = find(where) || find(stored('homebot-new-where')) || folders[0] || find('files');
  const cwd = loaded ? chosen.cwd : '';
  const items = [...folders.map((p) => ({ value: p.id, label: p.label })), { value: 'files', label: 'All files' }];

  useEffect(() => {
    setCatalog(null);
    if (!cwd) return;
    let stale = false;
    agentApi(`catalog?provider=${provider}&cwd=${encodeURIComponent(cwd)}`).then((c) => { if (!stale) setCatalog(c); }, () => {});
    return () => { stale = true; };
  }, [provider, cwd, round]);

  function agent(next) {
    if (!next) return; // pressing the chosen one again
    setProvider(next); keep('homebot-new-agent', next);
    setSettings({ mode: 'ask', model: '', effort: '' });
  }
  const [worktree, setWorktree] = useState(false);
  const git = useGit(cwd);
  const commands = useCommands({ provider, cwd, onCustomize, onDone: () => setRound((n) => n + 1) });
  async function start({ text, files }) {
    text = commands.take(text);
    if (going.current) return false;
    going.current = true; setStarting(true); setError('');
    let session;
    try {
      ({ session } = await agentApi('sessions', { provider, cwd, project: chosen.id === 'files' ? '' : chosen.id, ...settings, ...(worktree && git.info?.repo ? { worktree: true, worktreeName: text.slice(0, 40) } : {}) }));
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
    <div className="flex min-h-0 flex-1 flex-col justify-end overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[calc(50%+24rem)] flex-col gap-2 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select value={chosen.id} onValueChange={(id) => { keep('homebot-new-where', id); onWhere(id); }} items={items}>
            <SelectTrigger size="sm" className="max-w-full" aria-label="Project"><SelectValue/></SelectTrigger>
            <SelectContent><SelectGroup>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
          </Select>
          <ToggleGroup variant="outline" size="sm" value={[provider]} onValueChange={([next]) => agent(next)} aria-label="Agent">
            {Object.entries(PROVIDERS).map(([key, name]) => { const Icon = AGENT_ICON[key]; return <ToggleGroupItem key={key} value={key} className="aria-pressed:border-sidebar-primary"><Icon data-icon="inline-start"/>{name}</ToggleGroupItem>; })}
          </ToggleGroup>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={cwd}>{cwd}</span>
          {git.info?.repo && <label className="own-branch flex items-center gap-2 text-xs text-muted-foreground" title="A new branch in its own folder, so other chats in this project are not disturbed"><Switch size="sm" checked={worktree} onCheckedChange={setWorktree}/>Own branch</label>}
        </div>
        {starting && <Marker role="status"><MarkerIcon><Spinner/></MarkerIcon><MarkerContent className="shimmer">Starting</MarkerContent></Marker>}
        {commands.ran.map((r, i) => <Marker key={i} className="chat-ran text-xs"><MarkerContent><pre className="max-h-40 overflow-auto font-mono whitespace-pre-wrap">{`$ ${r.command}\n${r.output}${r.exit ? `\n(exit ${r.exit})` : ''}`}</pre></MarkerContent></Marker>)}
        {commands.notice && <Marker className="chat-notice text-xs" role="status"><MarkerContent>{commands.notice}</MarkerContent></Marker>}
        <Problem>{error || commands.error}</Problem>
        {cwd && <GitBar cwd={cwd}/>}
        {cwd && <OpencodeSetup provider={provider} cwd={cwd} onReady={() => setRound((n) => n + 1)} onCustomize={onCustomize}/>}
        {cwd && <Composer session={{ id: 'new', ...settings, mode: modesFor(provider).some(([m]) => m === settings.mode) ? settings.mode : 'ask' }} provider={provider} cwd={cwd} catalog={catalog}
          busy={false} restore={shared} onSend={(message) => commands.run(message.text, message.files) || start(message)} onChange={(fields) => { setProvider(provider); setSettings((old) => ({ ...old, ...fields })); }}/>}
      </div>
    </div>
  </section>;
}
