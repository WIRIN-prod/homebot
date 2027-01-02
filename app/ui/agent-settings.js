'use client';

// Which agent, model, effort and permissions: the controls and their state, for every place that starts or runs a chat.
import { useIsMobile } from '@/hooks/use-mobile';
import { useEffect, useState } from 'react';
import { ChevronDown, SquareTerminal } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { agentApi, modesFor, PROVIDERS, startAgent } from '../../lib/chat';
import useAutoConfirm from './auto-confirm';
import ModelPicker from './model-picker';
import { AGENT_ICON } from './projects';

const AGENT_KEY = 'homebot-new-agent';
const stored = () => { try { return localStorage.getItem(AGENT_KEY) || ''; } catch { return ''; } };

// A chat that is not made yet. ready: the agents that are set up; cwd: where it will run, '' while unknown.
// reload: read the catalog again (OpenCode was just installed).
export function useAgentSettings({ ready, cwd }) {
  const [picked, setPicked] = useState('');
  const provider = picked || startAgent(stored(), ready);
  const [settings, setSettings] = useState({ mode: 'ask', model: '', effort: '' });
  const [catalog, setCatalog] = useState(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    setCatalog(null);
    if (!cwd) return;
    let stale = false;
    agentApi(`catalog?provider=${provider}&cwd=${encodeURIComponent(cwd)}`).then((c) => { if (!stale) setCatalog(c); }, () => {});
    return () => { stale = true; };
  }, [provider, cwd, round]);

  function setProvider(next) {
    setPicked(next);
    try { localStorage.setItem(AGENT_KEY, next); } catch {}
    setSettings({ mode: 'ask', model: '', effort: '' });
  }
  return {
    provider, setProvider, catalog,
    settings: { ...settings, mode: modesFor(provider).some(([m]) => m === settings.mode) ? settings.mode : 'ask' },
    // a chosen setting keeps the agent it was chosen for, whatever turns out to be set up
    change: (fields) => { setPicked(provider); setSettings((old) => ({ ...old, ...fields })); },
    reload: () => setRound((n) => n + 1),
  };
}

export function AgentMenu({ provider, onAgent, onTerminal, disabled = [], handoff = false, blocked = false }) {
  const Icon = AGENT_ICON[provider];
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="sm" disabled={blocked} className="agent-menu shrink-0 rounded-full border bg-muted/50 max-md:h-11"/>} aria-label={`Agent: ${PROVIDERS[provider]}`}>
      <Icon data-icon="inline-start"/><span className={cn(handoff && 'max-md:hidden')}>{PROVIDERS[provider]}</span><ChevronDown data-icon="inline-end"/>
    </DropdownMenuTrigger>
    <DropdownMenuContent className="w-48" side="top">
      <DropdownMenuRadioGroup value={provider} onValueChange={onAgent}>
        {Object.entries(PROVIDERS).map(([key, name]) => { const Mark = AGENT_ICON[key]; return <DropdownMenuRadioItem key={key} value={key} closeOnClick disabled={disabled.includes(key)}><Mark/>{name}{disabled.includes(key) && <span className="ml-auto text-xs">not set up</span>}</DropdownMenuRadioItem>; })}
      </DropdownMenuRadioGroup>
      {handoff && <p className="px-2 py-1.5 text-xs text-muted-foreground">Starts a new chat with the recent conversation in it.</p>}
      {onTerminal && <><DropdownMenuSeparator/><DropdownMenuItem onClick={onTerminal}><SquareTerminal/>Terminal</DropdownMenuItem></>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

export function ModelMenu({ catalog, model, effort, onChange }) {
  const mobile = useIsMobile();
  const models = catalog?.models || [];
  const chosen = models.find((m) => m.value === (model || '')) || models.find((m) => m.value === '');
  const label = chosen?.value === (model || '') ? chosen.short || chosen.label : model || 'Model';
  const pick = (value) => onChange({ model: value, ...(models.find((m) => m.value === value)?.efforts.includes(effort) ? {} : { effort: '' }) });
  if ((mobile && models.length) || models.some((m) => m.group)) return <ModelPicker models={models} model={model} effort={effort} label={label} onPick={pick} onEffort={(value) => onChange({ effort: value })}/>;
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="model-menu min-w-0 shrink rounded-full border bg-muted/50 max-md:h-11"/>} aria-label="Model and effort" title="Applies from your next message">
      <span className="truncate">{label}{effort && ` · ${effort}`}</span><ChevronDown data-icon="inline-end"/>
    </DropdownMenuTrigger>
    <DropdownMenuContent className="w-64" side="top">
      <DropdownMenuGroup>
        <DropdownMenuLabel>Model</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={model || ''} onValueChange={pick}>
          {models.map((m) => <DropdownMenuRadioItem key={m.value} value={m.value}>{m.label}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
        {!models.length && <DropdownMenuLabel className="font-normal">Loading models…</DropdownMenuLabel>}
      </DropdownMenuGroup>
      {chosen?.efforts.length > 0 && <>
        <DropdownMenuSeparator/>
        <DropdownMenuGroup>
          <DropdownMenuLabel>Effort</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={effort || ''} onValueChange={(value) => onChange({ effort: value })}>
            {['', ...chosen.efforts].map((e) => <DropdownMenuRadioItem key={e} value={e}>{e || 'default'}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

// Permissions, then model and effort. OpenCode's Auto is confirmed the first time.
export function SettingsControls({ provider, mode, model, effort, catalog, onChange, selectClass }) {
  const modes = modesFor(provider);
  const [guard, confirmAuto] = useAutoConfirm();
  return <>
    <Select value={mode} onValueChange={(next) => guard(provider, next, () => onChange({ mode: next }))} items={modes.map(([value, label]) => ({ value, label }))}>
      <SelectTrigger size="sm" className={cn('min-w-0 shrink rounded-full bg-muted/50 max-md:h-11', selectClass)} aria-label="Permissions" title="Applies right away, also to the reply that is running"><SelectValue className="block! truncate"/></SelectTrigger>
      <SelectContent><SelectGroup>{modes.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectGroup></SelectContent>
    </Select>
    <ModelMenu catalog={catalog} model={model} effort={effort} onChange={onChange}/>
    {confirmAuto}
  </>;
}
