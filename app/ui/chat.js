'use client';

// One conversation with Claude, Codex or OpenCode: an open session, or a past chat you are reading.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { Check, ChevronLeft, GitBranch, Code2, Copy, FileText, Files as FilesIcon, Gauge, History, ListTodo, PanelRight, Pencil, RotateCcw, X, SquareKanban } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Attachment, AttachmentContent, AttachmentGroup, AttachmentMedia, AttachmentTitle } from '@/components/ui/attachment';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker';
import { Message, MessageContent } from '@/components/ui/message';
import { MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport, useMessageScroller } from '@/components/ui/message-scroller';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@/components/ui/trace';
import { cn } from 'cn';
import Composer from './composer';
import { keepDraft } from '../../lib/drafts';
import GitBar from './git-bar';
import { useCommands } from './use-commands';
import { AGENT_ICON } from './projects';
import SessionPanel from './session-panel';
import { ChangesSheet, ChatMenu, ContextDialog, McpDialog, RestoreDialog } from './chat-controls';
import { AgentCard, Steps, Thinking, Tool } from './steps';
import { Element, ElementContext } from './elements';
import { Choices } from './elements/choice-ask';
import FileDrawer from './file-drawer';
import OpencodeSetup from './opencode-setup';
import { PhoneHeader } from './phone/phone-shell';
import FiveHourBar from './phone/usage-bar';
import UsageSheet from './phone/usage-sheet';
import { agentApi, applyEvent, eventsUrl, fileName, imageSource, libraryPath, linkPaths, linkTarget, PROVIDERS, resetsIn, splitAttached, insideOf, planOf, shortened, stepSummary, tasksOf, transcript, splitAnswer, splitBash, backInBox } from '../../lib/chat';
import { appFacts } from '../../lib/app-state';
import { took } from '../../lib/pipeline';
import { Problem } from './forms';
import { useWhy } from './me';

const AGENTS = { claude: [AGENT_ICON.claude, 'text-claude'], codex: [AGENT_ICON.codex, 'text-codex'], opencode: [AGENT_ICON.opencode, 'text-opencode'] };
// sending always takes you to the bottom, wherever you were reading
function Follow({ when }) {
  const { scrollToEnd } = useMessageScroller();
  useEffect(() => { if (when) scrollToEnd(); }, [when, scrollToEnd]);
  return null;
}

// a code block with its language and a copy button
function CodeBlock({ children, node, ...props }) {
  const pre = useRef(null);
  const [copied, setCopied] = useState(false);
  const language = /language-([\w+#-]+)/.exec(children?.props?.className || '')?.[1] || 'text';
  const copyIt = () => navigator.clipboard?.writeText(pre.current.textContent).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {});
  return <div className="code-block">
    <div className="flex items-center justify-between border-b pr-1 pl-3 font-mono text-xs text-muted-foreground"><span>{language}</span>
      <Button variant="ghost" size="icon-xs" onClick={copyIt} aria-label="Copy code" title="Copy code">{copied ? <Check/> : <Copy/>}</Button></div>
    <pre ref={pre} tabIndex={0} {...props}>{children}</pre>
  </div>;
}

// agent text is untrusted: no raw HTML (react-markdown's default), and images stay links so nothing is fetched by itself
const markdownFor = (link) => ({
  pre: CodeBlock,
  a: ({ href, children }) => {
    const to = link(href || '');
    if (to.url) return <a href={to.url} target="_blank" rel="noopener noreferrer">{children}</a>;
    return to.open ? <button type="button" className="msg-link" onClick={to.open}>{children}</button> : <span>{children}</span>;
  },
  img: ({ src, alt }) => (/^https?:/i.test(src || '') ? <a href={src} target="_blank" rel="noopener noreferrer">image: {alt || src}</a> : <span>image: {alt}</span>),
});

// reading a message's formatting is the costly part: only the one whose text changed is read again.
// cwd is what its paths are resolved from.
const Markdown = memo(function Markdown({ text, cwd, components }) {
  return <div className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm, linkPaths]} rehypePlugins={[rehypeHighlight]} components={components}>{text}</ReactMarkdown></div>;
});

// one row of the conversation, redrawn only when something it shows has changed. Redrawing every earlier
// row for each piece of a reply froze long chats.
const Row = memo(({ render }) => render(), (a, b) => a.deps.length === b.deps.length && a.deps.every((d, i) => Object.is(d, b.deps[i])));
Row.displayName = 'Row';

const TRACE = { running: 'running', error: 'error' };
const copy = (text) => navigator.clipboard?.writeText(text).catch(() => {});
function Action({ label, onClick, children }) {
  return <Button variant="ghost" size="icon-xs" className="text-muted-foreground pointer-fine:opacity-0 group-hover/msg:opacity-100 focus-visible:opacity-100" onClick={onClick} aria-label={label} title={label}>{children}</Button>;
}

// what a `!` command printed, in the conversation, red like the box it was typed in
function ShellRun({ run, note }) {
  return <div className="msg-shell w-full rounded-md border-l-2 border-destructive bg-muted/50 px-3 py-2 font-mono text-xs">
    <p className="font-semibold text-destructive">! {run.command}</p>
    <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap wrap-anywhere text-muted-foreground">{run.output || '(no output)'}</pre>
    {note && <p className="mt-1.5 font-sans text-muted-foreground">{note}</p>}
  </div>;
}

// who: the agent's name, on the first words of its reply only
function Item({ item, who, cwd, onFile, relFor, markdown, onEdit, onRestore, onStopTask }) {
  if (item.kind === 'user') {
    const { runs, text: said } = splitBash(item.text);
    const { text, files } = splitAttached(said);
    return <Message className="msg-user group/msg" align="end"><MessageContent className="items-end gap-1"><span className="text-xs font-medium text-muted-foreground">You</span>
      {files.length > 0 && <AttachmentGroup className="max-w-full">{files.map((f) => <Attachment key={f} size="xs" title={f}><AttachmentMedia><FileText/></AttachmentMedia><AttachmentContent><AttachmentTitle>{fileName(f)}</AttachmentTitle></AttachmentContent></Attachment>)}</AttachmentGroup>}
      {runs.map((r, i) => <ShellRun key={i} run={r}/>)}
      {text && <Bubble align="end" variant="muted" className="max-w-[85%]"><BubbleContent className="chat-text rounded-2xl rounded-br-md bg-bubble! px-4 py-2.5 whitespace-pre-wrap wrap-anywhere text-accent-foreground">{text}</BubbleContent></Bubble>}
      <div className="msg-actions flex justify-end">
        <Action label="Copy message" onClick={() => copy(text)}><Copy/></Action>
        {onEdit && !item.answers && <Action label="Edit and resend (in a fork)" onClick={() => onEdit(item)}><Pencil/></Action>}
        {onRestore && <Action label="Restore files to before this" onClick={() => onRestore(item)}><History/></Action>}
      </div>
    </MessageContent></Message>;
  }
  if (item.kind === 'note') return <Marker className="msg-note text-xs"><MarkerContent className="whitespace-pre-wrap">{item.text}</MarkerContent></Marker>;
  if (item.kind === 'assistant') return <Message className="msg-agent group/msg"><MessageContent className="gap-1">{who && <span className="msg-who mb-1 text-xs font-semibold text-primary">{who}</span>}<Bubble variant="ghost" className="w-full"><BubbleContent className="chat-text w-full"><Markdown text={item.text} cwd={cwd} components={markdown}/></BubbleContent></Bubble><div className="msg-actions flex"><Action label="Copy reply" onClick={() => copy(item.text)}><Copy/></Action></div></MessageContent></Message>;
  if (item.kind === 'thinking') return <Thinking item={item}/>;
  if (item.kind === 'task') return <Trace className={`msg-task ${item.status}`}>
    <TraceLine status={TRACE[item.status]} className="text-xs"><TraceIcon className="text-claude"><ListTodo/></TraceIcon><TraceTitle><b className="font-semibold">Task</b> {item.text}{item.output && <span className="text-muted-foreground">: {item.output}</span>}</TraceTitle></TraceLine>
    {item.status === 'running' && onStopTask && <Button variant="outline" size="xs" className="w-fit" onClick={() => onStopTask(item)}>Stop task</Button>}
  </Trace>;
  return <Tool item={item} cwd={cwd} onFile={onFile} relFor={relFor}/>;
}

function Ask({ ask, onAnswer }) {
  const [picked, setPicked] = useState({});
  const [other, setOther] = useState({});
  // answered once: a double tap or a second click waits for the first answer, and is let go only if that failed
  const sent = useRef(false);
  const [busy, setBusy] = useState(false);
  const answer = async (reply) => {
    if (sent.current) return;
    sent.current = true; setBusy(true);
    const ok = !!await onAnswer(reply);
    if (!ok) { sent.current = false; setBusy(false); }
    return ok;
  };
  if (ask.kind === 'permission') return <Card size="sm" className="chat-ask border border-l-2 border-l-primary bg-transparent shadow-none ring-0" role="group" aria-label={ask.title}>
    <CardHeader><CardTitle>{ask.title}</CardTitle></CardHeader>
    {ask.app ? <CardContent><dl className="ask-app grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">{appFacts(ask.app).map(([label, value]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="wrap-anywhere">{value}</dd></div>)}</dl></CardContent>
      : ask.detail && <CardContent><pre className="max-h-40 overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap short:max-h-16 short:p-2">{ask.detail}</pre></CardContent>}
    <CardFooter className="flex-wrap gap-2">
      <Button size="sm" disabled={busy} onClick={() => answer({ decision: 'allow' })}>{ask.yes || 'Allow'}</Button>
      {ask.canAlways && <Button size="sm" variant="outline" disabled={busy} onClick={() => answer({ decision: 'always' })}>Allow for session</Button>}
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => answer({ decision: 'deny' })}>{ask.no || 'Deny'}</Button>
    </CardFooter>
  </Card>;
  const answers = Object.fromEntries(ask.questions.map((q) => [q.key, other[q.key]?.trim() ? [other[q.key].trim()] : picked[q.key] || []]));
  const missing = ask.questions.some((q) => !q.optional && !answers[q.key].length);
  return <Card size="sm" className="chat-ask max-h-[50dvh] border border-l-2 border-l-primary bg-transparent shadow-none ring-0" role="group" aria-label={ask.title}>
    <CardContent className="min-h-0 overflow-auto">
      {ask.message && <p className="mb-3 text-sm whitespace-pre-wrap wrap-anywhere">{ask.message}</p>}
      <FieldGroup>
        {ask.questions.map((q) => <div key={q.key} className="flex flex-col gap-2">
          <Choices question={q.question} options={q.options} multiple={q.multiSelect} value={other[q.key]?.trim() ? [] : picked[q.key] || []} disabled={busy}
            onValueChange={(value) => { setOther((old) => ({ ...old, [q.key]: '' })); setPicked((old) => ({ ...old, [q.key]: value })); }}/>
          {/* a link is shown in full and opened only by you */}
          {q.link && (/^https?:/i.test(q.link) ? <a href={q.link} target="_blank" rel="noopener noreferrer" className="msg-link text-sm wrap-anywhere">{q.link}</a> : <span className="font-mono text-xs wrap-anywhere">{q.link}</span>)}
          {!q.fixed && <Input value={other[q.key] || ''} onChange={(e) => setOther((old) => ({ ...old, [q.key]: e.target.value }))} placeholder={q.optional ? 'Optional' : 'Something else…'} aria-label={`Your own answer: ${q.question}`}/>}
        </div>)}
      </FieldGroup>
    </CardContent>
    <CardFooter className="gap-2">
      <Button size="sm" disabled={busy || missing} onClick={() => answer({ decision: 'allow', answers })}>Send answer</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => answer({ decision: 'deny' })}>Skip</Button>
    </CardFooter>
  </Card>;
}

// an ask_* element in the chat: open (answer null) until you send a message. A tap sends its answer once, as your message;
// a failed send leaves it open for another tap. onSend: null where you cannot write, or while that answer waits in the queue
function Act({ ui, answer, onSend }) {
  const sent = useRef(false);
  const [busy, setBusy] = useState(false);
  // its queued answer was taken back (Stop, or removed): open again
  const waited = useRef(!onSend);
  useEffect(() => { if (waited.current && onSend && !answer) { sent.current = false; setBusy(false); } waited.current = !onSend; }, [onSend, answer]);
  const send = async (text) => {
    if (sent.current) return true;
    sent.current = true; setBusy(true);
    const ok = !!await onSend(text);
    if (!ok) { sent.current = false; setBusy(false); }
    return ok;
  };
  return <div className={cn('chat-asked rounded-xl border bg-card px-4 py-3 shadow-sm', !answer && 'border-l-2 border-l-primary')}>
    <Element ui={ui} answer={answer} onAnswer={answer || busy || !onSend ? null : send}/>
  </div>;
}

// what it is doing and for how long, so a slow step is not taken for a stuck one
function Working({ since, step }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  return <Marker className="msg-working"><MarkerIcon><Spinner/></MarkerIcon><MarkerContent className="flex min-w-0 gap-1.5"><span className="shimmer" role="status">Working</span>
    {since > 0 && <span className="shrink-0 tabular-nums">· {took(Math.max(1000, now - since))}</span>}{step && <span className="truncate font-mono text-xs leading-5">· {step}</span>}</MarkerContent></Marker>;
}

// session: an open one (you can write), or null for a past chat; past: that chat's details when known
// side: a side chat, shown in a sheet over the chat it was forked from. hello: the chat beside a workflow, and what to do there
// loads the page before when scrolled to, or on a click
function Older({ onLoad }) {
  const [busy, setBusy] = useState(false);
  const here = useRef(null);
  const load = useRef(null);
  load.current = async () => {
    if (busy) return;
    setBusy(true);
    await onLoad();
    setBusy(false);
  };
  useEffect(() => {
    let seen;
    // not at once: a chat starts at the top for a moment before it jumps to the end
    const timer = setTimeout(() => {
      seen = new IntersectionObserver(([entry]) => entry.isIntersecting && load.current());
      seen.observe(here.current);
    }, 600);
    return () => { clearTimeout(timer); seen?.disconnect(); };
  }, []);
  return <Button ref={here} variant="ghost" size="sm" className="older-messages self-center" busy={busy} onClick={() => load.current()}>Show older messages</Button>;
}

export default function ChatPane({ session, chatId, onCustomize, hostRoot, home, onBack, onShowFiles, onReopen, onOpenSession, onMemory, refresh, nav, side, hello, phone, project, onTicket, reading, onName }) {
  const [view, setView] = useState(null);
  const why = useWhy('chat');
  const [started, setStarted] = useState('');
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const [sending, setSending] = useState('');
  const [sent, setSent] = useState(0); // counts your messages from this screen
  const [catalog, setCatalog] = useState(null);
  const [catalogRound, setCatalogRound] = useState(0);
  const [panel, setPanel] = useState('');
  const [restoring, setRestoring] = useState(null);
  const [sideChat, setSideChat] = useState(null);
  const [restore, setRestore] = useState(null);
  const [thinking, setThinking] = useState(true);
  const [percent, setPercent] = useState(null);
  const [restarting, setRestarting] = useState(false);
  const [aside, setAside] = useState(false); // the session panel
  const [roomy, setRoomy] = useState(true);
  const [round, setRound] = useState(0);
  const [notice, setNotice] = useState('');
  const [usage, setUsage] = useState(false); // the phone's Usage sheet
  const [git, setGit] = useState(false); // and its Git one
  const [unsent, setUnsent] = useState(false); // the error is of a message that is back in the box
  const [again, setAgain] = useState(0); // counts presses of its Retry
  // settings are shown as soon as they are picked; the session list catches up
  const [picked, setPicked] = useState({});
  const current = session && { ...session, ...picked };
  const [past, setPast] = useState(reading || null); // a past chat's title, folder, and whether its original is gone
  useEffect(() => {
    if (session || !chatId || reading) return;
    let stale = false;
    agentApi('chats').then((d) => { if (!stale) setPast(d.chats.find((c) => c.id === chatId) || null); }, () => {});
    return () => { stale = true; };
  }, [!!session, chatId]);
  useEffect(() => { if (!session && past?.title) onName?.(chatId, past.title); }, [past?.title]); // eslint-disable-line react-hooks/exhaustive-deps
  const id = session?.chat || started || chatId || '';
  const provider = session?.provider || id.split(':')[0];
  const cwd = session?.cwd || past?.cwd || '';

  useEffect(() => {
    if (!id) return;
    const source = new EventSource(eventsUrl(id));
    source.onmessage = (m) => { setOffline(false); setSending(''); setView((old) => applyEvent(old, JSON.parse(m.data))); };
    source.onerror = () => setOffline(true); // it retries by itself, and a fresh snapshot follows
    return () => source.close();
  }, [id]);
  useEffect(() => { refresh(); }, [view?.state, view?.asks.length, refresh]); // the sidebar says the same as the chat, at once
  useEffect(() => { try { setThinking(localStorage.getItem('homebot-thinking') !== 'off'); } catch {} }, []);
  const hasSession = !!session;
  useEffect(() => {
    if (!hasSession || !cwd) return;
    let stale = false;
    agentApi(`catalog?provider=${provider}&cwd=${encodeURIComponent(cwd)}`).then((c) => { if (!stale) setCatalog(c); }, () => {});
    return () => { stale = true; };
  }, [hasSession, provider, cwd, catalogRound]);
  // after a reply, how full the context is
  const was = useRef('');
  useEffect(() => {
    const finished = was.current === 'working' && view?.state === 'idle';
    was.current = view?.state || '';
    if (finished) setRound((n) => n + 1);
    if (finished && hasSession && id) agentApi(`chats/${id}/control`, { action: 'context' }).then((d) => setPercent(d.result?.percent ?? null), () => {});
  }, [view?.state, hasSession, id]);

  const act = async (path, body) => {
    setError(''); setUnsent(false);
    try { return (await agentApi(path, body)) || true; } catch (e) { setError(e.message); return false; }
  };
  // a tap that lost a race (a typed reply, another tab) finds the question already answered: that is no error
  const answerAsk = async (ask, reply) => {
    setError('');
    try { return (await agentApi(`chats/${id}/answer`, { askId: ask.id, ...reply })) || true; } catch (e) {
      if ((e.status === 404 && /no longer waiting/.test(e.message)) || (e.status === 409 && /already answered/.test(e.message))) return true;
      setError(e.message); return false;
    }
  };
  const working = !!sending || view?.state === 'working' || !!view?.asks.length || restarting;
  const posting = useRef(null); // the message on its way
  const stop = async () => {
    if (!id) return;
    // Stop must not overtake it. Only briefly: one that waits for its agent to start can still be stopped
    await Promise.race([posting.current, new Promise((ok) => setTimeout(ok, 2000))]);
    const result = await act(`chats/${id}/stop`, {});
    if (result?.queued?.length) setRestore({ messages: backInBox(result.queued) }); // back into the box
  };
  const commands = useCommands({ provider, cwd, project, onCustomize, onDone: () => setCatalogRound((n) => n + 1),
    models: catalog?.models, model: current?.model || '', onSet: (fields) => change(fields),
    onClear: async (name) => { // a new chat in this folder with the same settings; this one stays in the list
      const made = await act('sessions', { provider, cwd, project: session.project, mode: current.mode, model: current.model || '', effort: current.effort || '', ...(name ? { name } : {}) });
      if (made) await onOpenSession(made.session.id);
    } });
  // answers: the act element this message answers (its words are never a command)
  async function send({ text, files, steer, decline, answers }) {
    const ours = !answers && commands.run(text, files);
    if (ours) { setError(''); return ours; }
    if (!answers) text = commands.take(text);
    const shown = files.length ? `${text}\n\nAttached files:\n${files.join('\n')}` : text;
    if (!working) setSending(shown);
    setSent((n) => n + 1);
    const sent = await (posting.current = act(`sessions/${session.id}/send`, { text, files, ...(steer ? { steer: true } : {}), ...(decline ? { decline: true } : {}), ...(answers ? { answers } : {}) }));
    if (!sent) { setSending(''); setUnsent(!answers); return false; }
    setStarted(sent.chat);
    if (view || sent.waiting) setSending(''); // already listening: the message arrives as an event. Waiting: it shows below
    refresh();
    return true;
  }
  const change = async (fields) => {
    setPicked((old) => ({ ...old, ...fields }));
    if (await act(`sessions/${session.id}`, fields)) refresh(); else setPicked({});
  };
  async function switchProvider(next, draft = { text: '', files: [] }) {
    if (!session || next === provider || working) return;
    setRestarting(true); setError('');
    let made;
    try {
      const history = (view?.items || []).filter((item) => item.kind === 'user' || item.kind === 'assistant')
        .slice(-40).map((item) => `${item.kind === 'user' ? 'User' : PROVIDERS[provider]}:\n${item.text}`).join('\n\n').slice(-40_000);
      ({ session: made } = await agentApi('sessions', { provider: next, cwd, project: session.project || '', mode: 'ask' }));
      const handoff = `Continue this conversation as ${PROVIDERS[next]}. You are taking over from ${PROVIDERS[provider]}; the current files are shared. Inspect the folder before editing.\n\nRecent conversation context:\n${history || '(No earlier messages were available.)'}`;
      await agentApi(`sessions/${made.id}/send`, { text: handoff });
      keepDraft(made.id, [draft.text, ...(draft.files?.length ? [`\n\nAttached files:\n${draft.files.join('\n')}`] : [])].join(''));
      await onOpenSession(made.id);
    } catch (error) {
      if (made) await agentApi(`sessions/${made.id}/close`, {}).catch(() => {});
      setError(error.message);
      setRestarting(false);
    }
  }
  const [peek, setPeek] = useState(null); // the file in the drawer
  const openFile = (file) => { const rel = libraryPath(hostRoot, file, cwd); return rel && (() => setPeek(rel)); };
  async function fork(item) {
    const result = await act(`sessions/${session.id}/fork`, item ? { before: item.id } : {});
    if (!result) return;
    if (item) keepDraft(result.session.id, item.text);
    await onOpenSession(result.session.id);
  }
  async function openSide() {
    const result = await act(`sessions/${session.id}/fork`, { side: true });
    if (result) setSideChat(result.session);
  }
  function closeSide() {
    act(`sessions/${sideChat.id}/close`, {});
    setSideChat(null);
  }
  async function restart() {
    setRestarting(true);
    if (await act(`chats/${id}/restart`, {})) setCatalogRound((n) => n + 1);
    setRestarting(false);
  }
  const resume = async (action) => { if (await act(`sessions/${session.id}/resume`, { action })) refresh(); };
  // the panel stays beside the chat where there is room, and is a sheet where there is not
  useEffect(() => {
    const wide = matchMedia('(min-width: 1100px)');
    const sync = () => setRoomy(wide.matches);
    sync();
    try { if (wide.matches && localStorage.getItem('homebot-session-panel') === 'on') setAside(true); } catch {}
    wide.addEventListener('change', sync);
    return () => wide.removeEventListener('change', sync);
  }, []);
  const showPanel = (on) => { setAside(on); try { localStorage.setItem('homebot-session-panel', on ? 'on' : 'off'); } catch {} };
  async function reloadSkills() {
    setNotice('');
    if (await act(`chats/${id}/control`, { action: 'reload' })) { setCatalogRound((n) => n + 1); setNotice('Skills and plugins reloaded.'); setTimeout(() => setNotice(''), 4000); }
  }
  const showThinking = (on) => { setThinking(on); try { localStorage.setItem('homebot-thinking', on ? 'on' : 'off'); } catch {} };
  const editable = session && !side && !working;

  const [AgentIcon, agentTone] = AGENTS[provider] || AGENTS.claude;
  const rows = view ? transcript(view.items, thinking) : [];
  // the card under the chat says it with the time and what you can do
  if (session?.resume && rows.at(-1)?.item?.kind === 'note' && /limit/i.test(rows.at(-1).item.text)) rows.pop();
  const asking = !!view?.asks.length;
  const now = view?.items.findLast((i) => i.kind === 'tool' && i.status === 'running' && !i.parent);
  // an answer waiting in the queue (sent while the agent works) keeps its element from answering again
  const queued = new Set((view?.queue || []).map((q) => splitAnswer(q.text).answers));
  const sendRef = useRef(send);
  sendRef.current = send; // a row is redrawn only when its data changes, so it calls the newest send through this
  const answerWith = (act) => (text) => sendRef.current({ text, files: [], answers: act });
  const links = useRef(null);
  links.current = (href) => {
    const { url, file } = linkTarget(hostRoot, href, cwd, home);
    return file ? { open: () => setPeek(file) } : { url };
  };
  const markdown = useMemo(() => markdownFor((href) => links.current(href)), []);
  const lent = useMemo(() => ({ image: (src) => imageSource(hostRoot, src, cwd), open: (file) => openFile(file), markdown: (text) => <Markdown text={text} cwd={cwd} components={markdown}/> }), [hostRoot, cwd, markdown]); // eslint-disable-line react-hooks/exhaustive-deps

  const items = view?.items || [];
  const inside = insideOf(items);
  const tasks = tasksOf(items);
  const running = tasks.filter((t) => t.status === 'running').length;
  const canStop = session && provider === 'claude';
  const stopTask = (task) => act(`chats/${id}/control`, { action: 'stopTask', args: { task } });
  const relFor = (file) => libraryPath(hostRoot, file, cwd);
  const loadInside = (parent) => agentApi(`chats/${id}/inside?parent=${encodeURIComponent(parent)}`)
    .then((r) => setView((old) => applyEvent(old, { type: 'inside', parent, items: r.items })), (e) => setError(e.message));
  const loadOlder = () => agentApi(`chats/${id}/older?before=${encodeURIComponent(view.older)}`)
    .then((r) => setView((old) => applyEvent(old, { type: 'older', ...r })), (e) => setError(e.message));
  const draw = (item, who) => item.agent
    ? <AgentCard item={item} inside={inside.get(item.id) || []} draw={draw} onStop={canStop ? stopTask : null} onLoad={loadInside}/>
    : <Item item={item} who={who} cwd={cwd} onFile={openFile} relFor={relFor} markdown={markdown}
      onEdit={editable ? fork : null} onRestore={editable && provider === 'claude' ? setRestoring : null}
      onStopTask={canStop ? (t) => stopTask(t.task) : null}/>;
  // the row each reply's first words are in: later ones, after its tools, are the same reply
  const leads = new Set();
  let replying = false;
  for (const { id: row, item } of rows) {
    if (item?.kind === 'user') replying = false;
    else if (item?.kind === 'assistant' && !replying) { leads.add(row); replying = true; }
  }
  // a row's items, and what ran inside them
  const shownBy = (list) => list.flatMap((item) => [item, ...shownBy(inside.get(item.id) || [])]);
  const sessionPanel = (onClose) => <SessionPanel chatId={id} live={!!session} cwd={cwd} round={round} tasks={tasks} plan={planOf(items)} drawTask={draw} onClose={onClose} onMemory={onMemory && cwd ? () => onMemory(cwd) : null}
    onReview={() => setPanel('changes')} onCompact={() => act(`chats/${id}/control`, { action: 'compact' })}/>;

  const hasGit = !side && !!cwd && !session?.readOnly && !past?.readOnly;
  const gitBar = <GitBar cwd={cwd} round={round} onComment={(t) => setRestore({ messages: [t] })}/>;
  return <section className={`${side ? 'side-chat panel-in' : 'chat-pane'} flex size-full min-h-0 min-w-0 flex-col bg-background`} aria-label={side ? 'Side chat' : 'Chat'}>
    {!side && phone && <>
      <PhoneHeader title={session?.name || past?.title || 'Past chat'} sub={project || shortened(cwd, '')} onBack={() => history.back()}
        menu={<ChatMenu provider={provider} started={!!id} thinking={thinking} onThinking={showThinking} onOpen={setPanel} onFork={() => fork()} onSide={openSide} onReload={reloadSkills} onRestart={restart} live={!!session}
          extra={<>
            {onTicket && <DropdownMenuItem onClick={onTicket}><SquareKanban/>Its ticket</DropdownMenuItem>}
            {onShowFiles && <DropdownMenuItem onClick={onShowFiles}><FilesIcon/>Show files</DropdownMenuItem>}
            <DropdownMenuItem onClick={() => showPanel(true)}><PanelRight/>Session panel</DropdownMenuItem>
            <DropdownMenuItem onClick={() => setUsage(true)}><Gauge/>Usage</DropdownMenuItem>
            {hasGit && <DropdownMenuItem onClick={() => setGit(true)}><GitBranch/>Branch, commits and push</DropdownMenuItem>}
          </>}/>}/>
      <FiveHourBar provider={provider} turn={round}/>
    </>}
    {!side && !phone && <header className="chat-head @container flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b py-1.5 pr-2 pl-3">
      {nav}
      <Button variant="ghost" size="icon-sm" className={nav ? 'max-[999px]:hidden' : ''} onClick={onBack} aria-label="Back to files"><ChevronLeft/></Button>
      <AgentIcon className={`size-4 shrink-0 ${agentTone}`} aria-label={PROVIDERS[provider]}/>
      <div className="flex min-w-24 flex-1 items-baseline gap-2.5 @lg:min-w-48">
        <h1 className="max-w-full shrink-0 truncate text-base font-bold">{session?.name || past?.title || 'Past chat'}</h1>
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground @max-xl:hidden" title={cwd}>{shortened(cwd, '')}</span>
      </div>
      {onTicket && <Button variant="ghost" size="sm" onClick={onTicket}><SquareKanban data-icon="inline-start"/>Its ticket</Button>}
      {onShowFiles && <Button variant="ghost" size="icon-sm" onClick={onShowFiles} aria-label="Show files" title="Show files beside the chat"><FilesIcon/></Button>}
      <Button variant={aside ? 'secondary' : 'ghost'} size="icon-sm" onClick={() => showPanel(!aside)} aria-pressed={aside} aria-label="Session panel" title="Tasks, plan, changes and context"><PanelRight/></Button>
      {session && <ChatMenu provider={provider} started={!!id} thinking={thinking} onThinking={showThinking} onOpen={setPanel} onFork={() => fork()} onSide={openSide} onReload={reloadSkills} onRestart={restart}/>}
    </header>}
    {view?.account && <p className="chat-account shrink-0 border-b px-3 py-1 text-xs text-muted-foreground">Account: {view.account}</p>}
    {offline && <Marker variant="separator" className="px-4 py-1" role="status"><MarkerContent>Reconnecting…</MarkerContent></Marker>}
    <div className="flex min-h-0 flex-1">
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="relative flex min-h-0 flex-1 flex-col">
    <ElementContext value={lent}>
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      <Follow when={sent}/>
      <MessageScroller className="min-h-0 flex-1">
        <MessageScrollerViewport>
          <MessageScrollerContent className="mx-auto w-full max-w-[792px] gap-0 p-4 *:mb-6 *:last:mb-0">
            {id && !view && !sending && <div className="flex flex-col gap-3"><Skeleton className="h-10 w-2/3"/><Skeleton className="h-24 w-full"/></div>}
            {!id && !sending && <Empty className="chat-empty">
              <EmptyHeader><EmptyMedia variant="icon"><AgentIcon className={agentTone}/></EmptyMedia><EmptyTitle className="wrap-anywhere">{hello || <>{PROVIDERS[provider]} is ready in <span className="font-mono text-link">{libraryPath(hostRoot, cwd) || cwd}</span></>}</EmptyTitle></EmptyHeader>
            </Empty>}
            {view?.older && <Older key={view.older} onLoad={loadOlder}/>}
            {/* with a mouse a message's hidden buttons are themselves the gap to the next one */}
            {rows.map((row, at) => <MessageScrollerItem key={row.id} messageId={row.id} className={['user', 'assistant'].includes(row.item?.kind) ? 'pointer-fine:mb-0!' : undefined}>
              <Row deps={[...(row.ui ? [row.ui, JSON.stringify(row.answer), queued.has(row.act)] : shownBy(row.steps || [row.item])), working && at === rows.length - 1, asking, !!editable, id, cwd, !!session, leads.has(row.id)]}
                render={() => row.act ? <Act ui={row.ui} answer={row.answer} onSend={session && !queued.has(row.act) ? answerWith(row.act) : null}/> : row.ui ? <Element ui={row.ui}/> : row.steps ? <Steps items={row.steps} live={working && at === rows.length - 1} summary={stepSummary(row.steps, asking)} onFile={openFile} relFor={relFor}>{row.steps.map((item) => <div key={item.id}>{draw(item)}</div>)}</Steps> : draw(row.item, leads.has(row.id) && PROVIDERS[provider])}/>
            </MessageScrollerItem>)}
            {commands.ran.map((r, i) => <MessageScrollerItem key={`ran${i}`} messageId={`ran${i}`}><ShellRun run={{ ...r, output: `${r.output}${r.timedOut ? '\n[did not finish in a minute]' : r.exit ? `\n[exit ${r.exit}]` : ''}` }} note={`${PROVIDERS[provider]} sees this with your next message.`}/></MessageScrollerItem>)}
            {sending && <MessageScrollerItem key="sending" messageId="sending"><Item item={{ kind: 'user', text: sending }}/></MessageScrollerItem>}
            {(sending || view?.state === 'working') && !view?.asks.length && <Working since={view?.since} step={now && (shortened(now.summary || '', cwd).split('\n')[0] || now.name)}/>}
            {restarting && <Marker role="status"><MarkerIcon><Spinner/></MarkerIcon><MarkerContent className="shimmer">Restarting</MarkerContent></Marker>}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton/>
      </MessageScroller>
    </MessageScrollerProvider>
    </ElementContext>
    </div>
    <div className="mx-auto flex w-full max-w-[792px] shrink-0 flex-col gap-2 p-3 pt-0">
      {!(session || past)?.readOnly && view?.asks.map((ask) => <Ask key={ask.id} ask={ask} onAnswer={(reply) => answerAsk(ask, reply)}/>)}
      {session?.waiting && <Alert className="chat-waiting flex flex-wrap items-center gap-2" role="status">
        <AlertDescription className="min-w-48 flex-1">{session.waiting.why}<span className="block truncate text-muted-foreground">{session.waiting.text}</span></AlertDescription>
        <Button size="sm" variant="outline" className="max-md:h-11" onClick={async () => { if (await act(`sessions/${session.id}/unwait`, {})) refresh(); }}>Cancel</Button>
      </Alert>}
      {session?.resume && <Alert className="chat-resume flex flex-wrap items-center gap-2">
        <AlertDescription className="min-w-48 flex-1">Usage limit reached. This chat continues by itself in {resetsIn(session.resume.at, Date.now())}, at {new Date(session.resume.at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.</AlertDescription>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => resume('now')}>Continue now</Button>
          <Button size="sm" variant="outline" onClick={() => resume('cancel')}>Don’t continue</Button>
        </div>
      </Alert>}
      {(notice || commands.notice) && <Marker className="chat-notice text-xs" role="status"><MarkerContent>{commands.notice || notice}</MarkerContent></Marker>}
      <Problem className="chat-error" title={error && unsent ? 'Not sent. Your message is still in the box.' : ''} onRetry={error && unsent ? () => setAgain((n) => n + 1) : undefined}>{error || commands.error}</Problem>
      {view?.queue?.map((q) => <div key={q.id} className="queued flex items-center gap-2 rounded-xl border border-dashed px-3 py-1 text-sm">
        <span className="shrink-0 text-xs text-muted-foreground">Next</span><span className="min-w-0 flex-1 truncate">{splitAttached(splitAnswer(q.text).text).text}</span>
        <Button variant="ghost" size="icon-xs" onClick={() => act(`chats/${id}/unqueue`, { queueId: q.id })} aria-label="Remove queued message"><X/></Button>
      </div>)}
      {hasGit && !phone && gitBar}
      {session && !session.readOnly && <OpencodeSetup provider={provider} cwd={cwd} onReady={() => setCatalogRound((n) => n + 1)} onCustomize={onCustomize}/>}
      {session?.readOnly ? <p className="self-center text-center text-sm text-muted-foreground">{why || 'Shared with your team. You can read this chat, not write in it.'}</p>
        : session ? <Composer session={current} provider={provider} cwd={cwd} catalog={catalog} busy={working} canStop={!!id && !restarting} canSteer={provider !== 'codex' && view?.state === 'working' && !view.asks.length} deciding={!!view?.asks.some((a) => a.kind === 'permission')} answering={rows.some((r) => r.act && !r.answer)} restore={restore} again={again}
          onSend={send} onStop={stop} onChange={change} onProvider={!side && !session.ticket && !session.workflow && !session.newTicket ? switchProvider : undefined}
          extra={{ side, model: !!hello, info: !side && <>
            {percent !== null && <button type="button" className="context-meter shrink-0 cursor-pointer text-xs text-muted-foreground hover:underline" onClick={() => setPanel('context')} aria-label={`Context ${percent}% used`}>{percent}% context</button>}
            {running > 0 && <button type="button" className="tasks-running shrink-0 cursor-pointer text-xs text-link hover:underline" onClick={() => showPanel(true)}>{running} {running === 1 ? 'task' : 'tasks'} running</button>}
          </> }}/>
        : reading ? <p className="self-center text-center text-sm text-muted-foreground">Read only. That you opened this chat is in the audit log.</p>
        : past?.readOnly ? <p className="self-center text-center text-sm text-muted-foreground">{why || 'You can read this chat, not write in it.'}</p>
        : past?.archived ? <p className="self-center text-center text-sm text-muted-foreground">The original chat was deleted. This copy can only be read.</p>
        : <Button variant="outline" className="self-center" onClick={onReopen}><RotateCcw data-icon="inline-start"/>Reopen as session</Button>}
    </div>
    </div>
    {!side && aside && roomy && <aside className="flex w-80 min-h-0 shrink-0 flex-col border-l bg-sidebar" aria-label="Session">{sessionPanel(null)}</aside>}
    </div>
    {!side && !roomy && <Sheet open={aside} onOpenChange={(next) => !next && showPanel(false)}>
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <SheetHeader><SheetTitle>Session</SheetTitle><SheetDescription>Tasks, plan, changes and context.</SheetDescription></SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col">{aside && sessionPanel(null)}</div>
      </SheetContent>
    </Sheet>}
    <FileDrawer target={peek} onClose={() => setPeek(null)}/>
    {phone && hasGit && <Sheet open={git} onOpenChange={setGit}>
      <SheetContent side="bottom" className="git-sheet max-h-[85dvh] overflow-auto pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <SheetHeader><SheetTitle>Git</SheetTitle><SheetDescription>The branch this chat works on.</SheetDescription></SheetHeader>
        <div className="px-4">{git && gitBar}</div>
      </SheetContent>
    </Sheet>}
    {phone && <UsageSheet open={usage} onClose={() => setUsage(false)} providers={[provider]}/>}
    {session && !side && <>
      <ContextDialog chatId={id} open={panel === 'context'} onClose={() => setPanel('')}/>
      <McpDialog chatId={id} provider={provider} open={panel === 'mcp'} onClose={() => setPanel('')} onRestart={restart}/>
      <ChangesSheet cwd={cwd} open={panel === 'changes'} onClose={() => setPanel('')}/>
      <RestoreDialog chatId={id} item={restoring} onClose={() => setRestoring(null)}/>
      <Sheet open={!!sideChat} onOpenChange={(next) => !next && closeSide()}>
        <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
          <SheetHeader><SheetTitle>Side chat</SheetTitle><SheetDescription>Knows this conversation. Nothing here is added to it.</SheetDescription></SheetHeader>
          <div className="min-h-0 flex-1">{sideChat && <ChatPane key={sideChat.id} side session={sideChat} onCustomize={onCustomize} hostRoot={hostRoot} home={home} refresh={refresh}/>}</div>
        </SheetContent>
      </Sheet>
    </>}
  </section>;
}
