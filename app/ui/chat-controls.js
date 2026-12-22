'use client';

// A chat's menu and what it opens: context, MCP servers, changes, restoring files.
import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Brain, FileDiff, GitFork, Gauge, MessagesSquare, MoreVertical, Plug, RefreshCw, RotateCw } from 'lucide-react';
import { cn } from 'cn';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Progress } from '@/components/ui/progress';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Problem, Rows, useLast } from './forms';
import { agentApi, PROVIDERS } from '../../lib/chat';

// extra: items put first (a phone puts the header's buttons here); live: false for a past chat, which has only those
export function ChatMenu({ provider, started, thinking, onThinking, onOpen, onFork, onSide, onReload, onRestart, extra, live = true }) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm"/>} aria-label="Chat options" title="Chat options"><MoreVertical/></DropdownMenuTrigger>
    <DropdownMenuContent className="w-56" align="end">
      {extra && <DropdownMenuGroup>{extra}</DropdownMenuGroup>}
      {extra && live && <DropdownMenuSeparator/>}
      {live && <><DropdownMenuGroup>
        <DropdownMenuItem disabled={!started} onClick={() => onOpen('context')}><Gauge/>Context and compact</DropdownMenuItem>
        <DropdownMenuItem disabled={!started} onClick={() => onOpen('mcp')}><Plug/>MCP servers</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onOpen('changes')}><FileDiff/>Changes in this folder</DropdownMenuItem>
      </DropdownMenuGroup>
      <DropdownMenuSeparator/>
      <DropdownMenuGroup>
        <DropdownMenuItem disabled={!started} onClick={onFork}><GitFork/>Fork chat</DropdownMenuItem>
        <DropdownMenuItem disabled={!started} onClick={onSide}><MessagesSquare/>Side chat</DropdownMenuItem>
        {provider === 'opencode' ? <DropdownMenuLabel className="font-normal">OpenCode reads changed settings and skills by itself.</DropdownMenuLabel> : <>
          <DropdownMenuItem disabled={!started} onClick={onReload}><BookOpen/>Reload skills and plugins</DropdownMenuItem>
          <DropdownMenuItem disabled={!started} onClick={onRestart} title="Reloads skills, plugins, MCP servers and settings"><RotateCw/>Restart {PROVIDERS[provider]} (reload)</DropdownMenuItem>
        </>}
        <DropdownMenuCheckboxItem checked={thinking} onCheckedChange={onThinking}><Brain/>Show thinking</DropdownMenuCheckboxItem>
      </DropdownMenuGroup></>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

// loads when opened, and again after anything is changed
function useLoaded(open, load) {
  const [state, setState] = useState({ data: undefined, error: '' });
  const reload = useCallback(async () => {
    try { const data = await load(); setState({ data, error: '' }); }
    catch (e) { setState((old) => ({ ...old, error: e.message })); }
  }, [load]);
  useEffect(() => { if (open) { setState({ data: undefined, error: '' }); reload(); } }, [open, reload]);
  return { ...state, reload, fail: (error) => setState((old) => ({ ...old, error })) };
}

const tokens = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

export function ContextDialog({ chatId, open, onClose }) {
  const load = useCallback(async () => (await agentApi(`chats/${chatId}/control`, { action: 'context' })).result, [chatId]);
  const { data, error, reload, fail } = useLoaded(open, load);
  const [busy, setBusy] = useState(false);
  async function compact() {
    setBusy(true);
    try { await agentApi(`chats/${chatId}/control`, { action: 'compact' }); onClose(); } catch (e) { fail(e.message); }
    setBusy(false);
  }
  return <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
    <DialogContent>
      <DialogHeader><DialogTitle>Context</DialogTitle><DialogDescription>How much of the model’s memory this conversation fills.</DialogDescription></DialogHeader>
      <Problem>{error}</Problem>
      {data === undefined && !error && <Rows/>}
      {data === null && <p className="text-sm text-muted-foreground">Known after the next reply.</p>}
      {data && <div className="context-use flex flex-col gap-3 text-sm">
        <div className="flex justify-between gap-2"><span>{tokens(data.used)} of {tokens(data.max)} tokens</span><b>{data.percent}%</b></div>
        <Progress value={data.percent} aria-label="Context used"/>
        {data.parts.map((p) => <div key={p.id || p.name} className="flex justify-between gap-2 text-muted-foreground"><span>{p.name}</span><span>{tokens(p.tokens)}</span></div>)}
      </div>}
      <DialogFooter><Button variant="outline" onClick={reload}><RefreshCw data-icon="inline-start"/>Refresh</Button><Button onClick={compact} disabled={busy}>Compact now</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function McpDialog({ chatId, provider, open, onClose, onRestart }) {
  const shared = provider === 'opencode'; // one server for every chat: connecting is for the folder, and nothing is restarted
  const load = useCallback(async () => (await agentApi(`chats/${chatId}/control`, { action: 'mcp' })).result, [chatId]);
  const { data, error, reload, fail } = useLoaded(open, load);
  const [busy, setBusy] = useState('');
  async function change(name, action, args) {
    setBusy(name);
    try { await agentApi(`chats/${chatId}/control`, { action, args: { name, ...args } }); await reload(); } catch (e) { fail(e.message); }
    setBusy('');
  }
  return <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
    <DialogContent className="flex max-h-[85dvh] flex-col">
      <DialogHeader><DialogTitle>MCP servers</DialogTitle><DialogDescription>{shared ? 'Shared by every OpenCode chat in this folder. Add or remove servers in OpenCode’s config.' : 'For this chat. Add or remove servers under Customize in the sidebar.'}</DialogDescription></DialogHeader>
      <Problem>{error}</Problem>
      <div className="flex min-h-0 flex-col gap-3 overflow-auto">
        {data === undefined && !error && <Rows/>}
        {data?.length === 0 && <p className="text-sm text-muted-foreground">No MCP servers.</p>}
        {data?.map((s) => <div key={s.name} className="mcp-server flex items-center gap-2 text-sm">
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{s.name}</div>
            <div className="truncate text-xs text-muted-foreground" title={s.error}>{s.tools === undefined ? s.error : <>{s.tools} {s.tools === 1 ? 'tool' : 'tools'}{s.error && ` · ${s.error}`}</>}</div>
          </div>
          <Badge variant={s.status === 'failed' ? 'destructive' : 'secondary'}>{s.status}</Badge>
          {busy === s.name ? <Spinner/> : s.canControl && <>
            <Button variant="ghost" size="icon-xs" onClick={() => change(s.name, 'mcpReconnect')} disabled={s.status === 'disabled'} aria-label={`Reconnect ${s.name}`} title="Reconnect"><RefreshCw/></Button>
            <Switch checked={s.status !== 'disabled'} onCheckedChange={(enabled) => change(s.name, 'mcpToggle', { enabled })} aria-label={`Use ${s.name}`}/>
          </>}
        </div>)}
      </div>
      {!shared && <DialogFooter><Button variant="outline" onClick={() => { onClose(); onRestart(); }}><RotateCw data-icon="inline-start"/>Restart agent</Button></DialogFooter>}
    </DialogContent>
  </Dialog>;
}

export function Diff({ text, className }) {
  return <pre className={cn('diff overflow-auto rounded-md bg-muted p-3 font-mono text-xs', className)}>
    {text.split('\n').map((line, i) => <div key={i} className={/^\+(?!\+\+)/.test(line) ? 'text-success' : /^-(?!--)/.test(line) ? 'text-destructive' : /^(@@|diff |index |\+\+\+|---)/.test(line) ? 'text-muted-foreground' : ''}>{line || ' '}</div>)}
  </pre>;
}

export function ChangesSheet({ cwd, open, onClose }) {
  const load = useCallback(() => agentApi(`changes?cwd=${encodeURIComponent(cwd)}`), [cwd]);
  const { data, error, reload } = useLoaded(open, load);
  return <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
    <SheetContent className="changes data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
      <SheetHeader><SheetTitle>Changes</SheetTitle><SheetDescription className="wrap-anywhere">Uncommitted work in {cwd}</SheetDescription></SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 pb-4">
        <Button variant="outline" size="sm" className="self-start" onClick={reload}><RefreshCw data-icon="inline-start"/>Refresh</Button>
        <Problem>{error}</Problem>
        {data === undefined && !error && <Rows/>}
        {data && !data.repo && <p className="text-sm text-muted-foreground">This folder is not a git repository. Each edit still shows its own changes in the chat.</p>}
        {data?.repo && !data.status && <p className="text-sm text-muted-foreground">Nothing has changed since the last commit.</p>}
        {data?.status && <pre className="shrink-0 overflow-auto font-mono text-xs">{data.status}</pre>}
        {data?.diff && <Diff text={data.diff} className="shrink-0"/>}
      </div>
    </SheetContent>
  </Sheet>;
}

// item: the message to go back to, or null. Shows what would change before doing it.
export function RestoreDialog({ chatId, item, onClose }) {
  const shown = useLast(item);
  const load = useCallback(async () => (await agentApi(`chats/${chatId}/control`, { action: 'rewind', args: { item: shown?.id, dryRun: true } })).result, [chatId, shown?.id]);
  const { data, error, fail } = useLoaded(!!item, load);
  const [busy, setBusy] = useState(false);
  const files = data?.filesChanged || [];
  async function restore() {
    setBusy(true);
    try {
      const { result } = await agentApi(`chats/${chatId}/control`, { action: 'rewind', args: { item: shown.id, dryRun: false } });
      if (result?.canRewind === false) fail(result.error || 'The files could not be restored.'); else onClose();
    } catch (e) { fail(e.message); }
    setBusy(false);
  }
  return <Dialog open={!!item} onOpenChange={(next) => !next && onClose()}>
    <DialogContent>
      <DialogHeader><DialogTitle>Restore files to before this message?</DialogTitle><DialogDescription>Only edits Claude made with its editing tools are undone, not what a command changed. The conversation stays as it is.</DialogDescription></DialogHeader>
      <Problem>{error || (data && !data.canRewind ? data.error || 'There is nothing to restore from here.' : '')}</Problem>
      {data === undefined && !error && <Rows/>}
      {data?.canRewind && (files.length ? <ul className="max-h-48 overflow-auto font-mono text-xs">{files.map((f) => <li key={f} className="wrap-anywhere">{f}</li>)}</ul> : <p className="text-sm text-muted-foreground">No files would change.</p>)}
      <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button variant="destructive" onClick={restore} disabled={busy || !data?.canRewind || !files.length}>Restore files</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
