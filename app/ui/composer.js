'use client';

// Where you write: text, files, / commands, @ files, model, effort and permissions.
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, FileText, Mic, Square, X, Paperclip } from 'lucide-react';
import { cn } from 'cn';
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentGroup, AttachmentMedia, AttachmentTitle } from '@/components/ui/attachment';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { agentApi, fileName, modesFor, noImages, PROVIDERS, splitAttached, uploadFile } from '../../lib/chat';
import { keepDraft, readDraft } from '../../lib/drafts';
import useAutoConfirm from './auto-confirm';
import ModelPicker from './model-picker';

function ModelMenu({ catalog, model, effort, onChange }) {
  const models = catalog?.models || [];
  const chosen = models.find((m) => m.value === (model || '')) || models.find((m) => m.value === '');
  const label = chosen?.value === (model || '') ? chosen.short || chosen.label : model || 'Model';
  const pick = (value) => onChange({ model: value, ...(models.find((m) => m.value === value)?.efforts.includes(effort) ? {} : { effort: '' }) });
  if (models.some((m) => m.group)) return <ModelPicker models={models} model={model} effort={effort} label={label} onPick={pick} onEffort={(value) => onChange({ effort: value })}/>;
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

// Homebot does these itself, so it offers them itself
const HOMEBOT = [
  { insert: '/plugin ', name: '/plugin', description: 'Plugins: open the list, or install, enable, remove', only: ['claude'] },
  { insert: '/mcp ', name: '/mcp', description: 'MCP servers: open the list, or add and remove', not: 'opencode' },
  { insert: '/ticket ', name: '/ticket', description: 'New ticket: turn this chat into a ticket on the project’s board' },
  { insert: '/clear ', name: '/clear', hint: '[name]', aliases: ['new', 'reset'], description: 'New chat in this folder with the same settings; this one stays in the list', only: ['claude', 'opencode'] },
  // Claude lists these three itself
  { insert: '/model ', name: '/model', hint: '<name>', description: 'Change the model', only: ['opencode'] },
  { insert: '/effort ', name: '/effort', hint: '<level>', description: 'Change the effort', only: ['opencode'] },
  { insert: '/rename ', name: '/rename', hint: '<name>', description: 'Rename this chat', only: ['opencode'] },
];
const withOurs = (commands, provider) => {
  const ours = HOMEBOT.filter((c) => (!c.only || c.only.includes(provider)) && c.not !== provider);
  return [...ours, ...commands.filter((c) => !ours.some((o) => o.name === c.name))];
};

// the / command or @ file being typed at the cursor
function typing(text, caret, provider) {
  const before = text.slice(0, caret);
  const command = before.match(provider === 'codex' ? /^[/$][\w:.-]*$/ : /^\/[\w:.-]*$/);
  if (command) return { kind: 'command', query: command[0], start: 0 };
  const file = before.match(/(?:^|\s)@([^\s@]*)$/);
  return file ? { kind: 'file', query: file[1], start: caret - file[1].length - 1 } : null;
}

export default function Composer({ session, provider, cwd, catalog, busy, canStop, canSteer, deciding, answering, restore, onSend, onStop, onChange, extra }) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState([]); // { key, name, path } — no path while uploading
  const [caret, setCaret] = useState(0);
  const [found, setFound] = useState([]);
  const [picked, setPicked] = useState(0);
  const [dismissed, setDismissed] = useState('');
  const [error, setError] = useState('');
  const box = useRef(null), input = useRef(null), count = useRef(0);

  const fill = (message) => {
    const { text: words, files: paths } = splitAttached(message);
    setText((old) => (old ? `${old}\n${words}` : words));
    setFiles((old) => [...old, ...paths.map((path) => ({ key: path, name: fileName(path), path }))]);
    box.current?.focus();
  };
  // the box holds one session's unsent text; saving runs before loading so a switch never stores the old text under the new session
  const shown = useRef(null);
  useEffect(() => { if (shown.current === session.id) keepDraft(session.id, text); }, [text, session.id]);
  useEffect(() => {
    shown.current = session.id;
    const { text: words, files: paths } = splitAttached(readDraft(session.id)); // a fork's draft may carry files
    setText(words); setFiles(paths.map((path) => ({ key: path, name: fileName(path), path })));
  }, [session.id]);
  useEffect(() => { if (restore) restore.messages.forEach(fill); }, [restore]);

  // dictation, where the browser offers it (Chrome does; some app WebViews do not)
  const [canDictate, setCanDictate] = useState(false);
  const [listening, setListening] = useState(false);
  const voice = useRef(null);
  useEffect(() => { setCanDictate(!!(window.SpeechRecognition || window.webkitSpeechRecognition)); return () => voice.current?.stop(); }, []);
  function dictate() {
    if (listening) { voice.current?.stop(); return; }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const r = new Recognition();
    r.continuous = true; r.interimResults = false; r.lang = navigator.language;
    r.onresult = (e) => { const said = [...e.results].slice(e.resultIndex).map((x) => x[0].transcript).join(' ').trim(); if (said) setText((old) => (old ? `${old} ${said}` : said)); };
    r.onend = r.onerror = () => setListening(false);
    voice.current = r; r.start(); setListening(true);
  }

  const token = typing(text, caret, provider);
  const tokenKey = token ? `${token.kind}:${token.query}` : '';
  useEffect(() => {
    setPicked(0);
    if (token?.kind !== 'file') return;
    let stale = false;
    const timer = setTimeout(() => agentApi(`files?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(token.query)}`)
      .then((d) => { if (!stale) setFound(d.files); }, () => { if (!stale) setFound([]); }), 150);
    return () => { stale = true; clearTimeout(timer); };
  }, [tokenKey, cwd]);
  const suggestions = !token || dismissed === tokenKey ? []
    : token.kind === 'file' ? found.map((f) => ({ insert: `@${f} `, name: f }))
    : withOurs(catalog?.commands || [], provider).filter((c) => [c.name.slice(1), ...(c.aliases || [])].some((n) => n.toLowerCase().includes(token.query.slice(1).toLowerCase())))
      .sort((a, b) => Number(!a.name.slice(1).startsWith(token.query.slice(1))) - Number(!b.name.slice(1).startsWith(token.query.slice(1)))).slice(0, 8);

  function accept(suggestion) {
    const next = text.slice(0, token.start) + suggestion.insert + text.slice(caret);
    const at = token.start + suggestion.insert.length;
    setText(next); setCaret(at); setDismissed(`${token.kind}:${suggestion.insert.trim()}`);
    requestAnimationFrame(() => { box.current?.focus(); if (box.current?.value === next) box.current.setSelectionRange(at, at); });
  }

  function attach(list) {
    setError('');
    for (const file of list) {
      const key = `u${++count.current}`;
      setFiles((old) => [...old, { key, name: file.name || 'pasted.png', path: '' }]);
      uploadFile(file).then(
        (path) => setFiles((old) => old.map((f) => (f.key === key ? { ...f, path } : f))),
        (e) => { setError(e.message); setFiles((old) => old.filter((f) => f.key !== key)); });
    }
  }

  const uploading = files.some((f) => !f.path);
  const ready = !uploading && !!(text.trim() || files.length);
  async function send(flags = {}) {
    if (!ready) return;
    const message = { text: text.trim() ? text : 'Look at the attached files.', files: files.map((f) => f.path), ...flags };
    const kept = { text, files };
    setText(''); setFiles([]);
    if (!await onSend(message)) { setText(kept.text); setFiles(kept.files); }
  }

  function keys(e) {
    if (suggestions.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setPicked((p) => (p + (e.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length); return; }
      const chosen = suggestions[Math.min(picked, suggestions.length - 1)];
      // a command typed in full is sent by Enter, not completed again
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && chosen.insert.trim() !== text.trim())) { e.preventDefault(); accept(chosen); return; }
      if (e.key === 'Escape') { e.preventDefault(); setDismissed(tokenKey); return; }
    }
    // on a phone Enter makes a new line; the button sends
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); send(); }
    if (e.key === 'Escape' && busy) onStop();
  }

  const shell = /^!/.test(text); // `!command` runs in the terminal, so the box says so
  const modes = modesFor(provider);
  const [guard, confirmAuto] = useAutoConfirm();
  return <div className="composer flex flex-col gap-2" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); attach(e.dataTransfer.files); }}>
    {suggestions.length > 0 && <div className="suggestions flex max-h-56 flex-col overflow-auto rounded-xl border bg-popover p-1 shadow-lg" role="listbox" aria-label={token.kind === 'file' ? 'Files' : 'Commands'}>
      {suggestions.map((s, i) => <Button key={s.insert} variant="ghost" size="sm" role="option" aria-selected={i === picked} className={cn('h-auto shrink-0 justify-start gap-2 py-1.5 text-left', i === picked && 'bg-muted')}
        onMouseDown={(e) => e.preventDefault()} onClick={() => accept(s)}>
        <span className="shrink-0 font-mono text-xs text-link">{s.name}</span>{s.hint && <span className="max-w-32 shrink-0 truncate font-mono text-xs text-muted-foreground">{s.hint}</span>}{s.description && <span className="truncate text-xs font-normal text-muted-foreground">{s.description}</span>}
      </Button>)}
    </div>}
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    {noImages(catalog?.models, session.model, files) && <p className="text-sm text-muted-foreground" role="status">This model cannot look at images: it only gets the file’s path. Pick a model that takes images.</p>}
    {files.length > 0 && <AttachmentGroup>
      {files.map((f) => <Attachment key={f.key} size="sm" state={f.path ? 'done' : 'uploading'}>
        <AttachmentMedia>{f.path ? <FileText/> : <Spinner/>}</AttachmentMedia>
        <AttachmentContent><AttachmentTitle>{f.name}</AttachmentTitle></AttachmentContent>
        <AttachmentActions><AttachmentAction aria-label={`Remove ${f.name}`} onClick={() => setFiles((old) => old.filter((x) => x.key !== f.key))}><X/></AttachmentAction></AttachmentActions>
      </Attachment>)}
    </AttachmentGroup>}
    <InputGroup data-shell={shell || undefined} className="rounded-xl bg-card shadow-md focus-within:shadow-[var(--glow)] has-disabled:bg-card dark:bg-card has-disabled:opacity-100 data-[shell]:border-destructive data-[shell]:text-destructive data-[shell]:ring-destructive/30 data-[shell]:has-[[data-slot=input-group-control]:focus-visible]:border-destructive data-[shell]:has-[[data-slot=input-group-control]:focus-visible]:ring-destructive/30">
      <InputGroupTextarea ref={box} value={text} rows={1} className="max-h-48" aria-label="Message" autoFocus={!session.chat} placeholder={answering ? 'Sending a message answers the question above' : busy ? 'Next message…' : `Message ${PROVIDERS[provider]}…  / commands, @ files, ! terminal`}
        onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); setDismissed(''); }}
        onSelect={(e) => setCaret(e.target.selectionStart)}
        onPaste={(e) => {
          if (e.clipboardData.files.length) { e.preventDefault(); attach(e.clipboardData.files); return; }
          const long = e.clipboardData.getData('text');
          if (long.length >= 32768) { e.preventDefault(); attach([new globalThis.File([long], 'pasted.txt', { type: 'text/plain' })]); } // Ctrl+Shift+V pastes it inline
        }}
        onKeyDown={keys}/>
      <InputGroupAddon align="block-end" className="min-w-0 gap-1">
        <input ref={input} type="file" multiple hidden onChange={(e) => { attach(e.target.files); e.target.value = ''; }}/>
        <InputGroupButton size="icon-sm" onClick={() => input.current.click()} aria-label="Attach files" title="Attach files or images"><Paperclip/></InputGroupButton>
        {canDictate && <InputGroupButton size="icon-sm" className={cn(listening && 'text-destructive')} onClick={dictate} aria-pressed={listening} aria-label={listening ? 'Stop dictating' : 'Dictate'} title={listening ? 'Stop dictating' : 'Speak your message'}><Mic/></InputGroupButton>}
        {!extra?.side && <>
          <Select value={session.mode} onValueChange={(mode) => guard(provider, mode, () => onChange({ mode }))} items={modes.map(([value, label]) => ({ value, label }))}>
            <SelectTrigger size="sm" className="min-w-0 shrink rounded-full bg-muted/50 max-md:h-11" aria-label="Permissions" title="Applies right away, also to the reply that is running"><SelectValue className="block! truncate"/></SelectTrigger>
            <SelectContent><SelectGroup>{modes.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectGroup></SelectContent>
          </Select>
          <ModelMenu catalog={catalog} model={session.model} effort={session.effort} onChange={onChange}/>
        </>}
        {extra?.model && <ModelMenu catalog={catalog} model={session.model} effort={session.effort} onChange={onChange}/>}
        {extra?.info}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {busy && <InputGroupButton size="icon-sm" variant="secondary" onClick={onStop} disabled={!canStop} aria-label="Stop"><Square/></InputGroupButton>}
          {deciding && ready && <InputGroupButton size="sm" variant="outline" className="decline-with" onClick={() => send({ decline: true })} title="Say no to the waiting command, with this as the reason">Decline with this</InputGroupButton>}
          {(!busy || ready) && <InputGroupButton size="icon-sm" variant="default" onClick={() => send()} disabled={!ready} aria-label={!busy ? 'Send' : canSteer ? 'Send into this reply' : 'Queue message'}
            title={!busy ? 'Send' : canSteer ? 'It reads this as soon as it can, in the reply that is running' : 'Send when this reply is done'}><ArrowUp/></InputGroupButton>}
        </span>
      </InputGroupAddon>
    </InputGroup>
    {confirmAuto}
  </div>;
}
