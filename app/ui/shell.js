'use client';

// The frame around everything: the side bar, the title bar's search, the two tab groups, the status bar and the address bar (?path= ?file= ?term= ?s= ?chat= ?new= ?app= ?memory=, ?view= (an app’s tab), and ?ticket= ?view= ?bproject= on the board). With none of them it is Home.
// Below 1000px it is the phone (./phone): ?tab= picks the tab, and the same keys (plus ?project= ?set=) are pushed screens over it.
import ReadsNotice from './reads-notice';
import { said } from '@/lib/said';
import { claim, lock } from '../../lib/lock';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Blocks, Brain, CalendarClock, User, ChevronRight, FileText, Folder, FolderPlus, History, Home, Maximize2, MessageSquare, Minimize2, PanelBottom, Plus, Search, SquareTerminal, SunMoon, File, Workflow, X, SquareKanban, Settings, Ticket, ShieldCheck, Plug, Sparkles, Rocket, Settings2 } from 'lucide-react';
import { toast as sonner } from 'sonner';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import ScheduleCenter from './schedule-center';
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Kbd } from '@/components/ui/kbd';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarInset, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton, SidebarMenuSub, SidebarProvider } from '@/components/ui/sidebar';
import { Toaster } from '@/components/ui/sonner';
import NavButton from './nav';
import ListHandle from './list-handle';
import Files, { FILE_ICON, parentOf } from './files';
import { SessionDialog, useSessions } from './sessions';
import { hostPath } from '../../lib/terminal/api';
import { Notices, useAgents } from './agents';
import SideBar from './side-bar';
import { boardAt, boardRoute, CONNECTORS, fitRoute, onBoard, PANES, recall, remember, sectionOf } from '../../lib/section';
import { activeTabs, addTab, closeTab, groupOf, loadTabs, pruneTabs, routeOf } from '../../lib/tabs';
import TabStrip from './tab-strip';
import StatusBar from './status-bar';
import { useGit } from './git-bar';
import ChatPane from './chat';
import HomeScreen from './home';
import { useMe } from './me';
import OverviewTab from './phone/overview-tab';
import { AppList, APPS, FLOWS, OVERVIEW, RUNS, TASKS, useApps } from './apps';
import NewChat from './new-chat';
import { native } from '../../lib/app';
import { ChatDialog, ChatList, PastSection, ProjectDialog, useWorkspace } from './projects';
import PhoneShell, { BackButton, isPushed, phoneTab, TabPage, tabInView } from './phone/phone-shell';
import SettingsTab from './phone/settings-tab';
import { OpenCosts } from './costs';
import { CONNECTOR_PARTS, SETTINGS, SettingsScreen, useFirstScreen } from './settings';
import { ADMIN, areas } from '../../lib/admin';
import ProjectsTab from './phone/projects-tab';
import ProjectScreen from './phone/project-screen';
import { markSeen } from '../../lib/seen';
import { agentApi, arrange, projectFor, relOf, shownProjects, uploadFile } from '../../lib/chat';
import { isUnsaved, mayLeave } from '../../lib/unsaved';
import { Sure } from './confirm';
import { useSpace } from './space-switch';
import { inSpace } from '../../lib/space';
import { forgetKept } from '../../lib/keep';
import Boundary, { Where } from './boundary';
import { Fade } from './fade';
import { AppPage, AppsPage, BoardPage, ChatPage, DashboardPage, ListPage, MemoryPage, TerminalPage } from './placeholders';

// fetched when first opened: most visits need neither the terminal nor the board
const TerminalPane = dynamic(() => import('./terminal-pane'), { ssr: false, loading: TerminalPage });
const MemoryPane = dynamic(() => import('./memory'), { ssr: false, loading: MemoryPage });
const AppPane = dynamic(() => import('./apps-screens').then((m) => m.AppPane), { ssr: false, loading: AppPage });
const TasksPane = dynamic(() => import('./tasks').then((m) => m.TasksPane), { ssr: false, loading: BoardPage });
const PrefectView = dynamic(() => import('./prefect-views').then((m) => m.PrefectView), { ssr: false, loading: ListPage });
const AppsHome = dynamic(() => import('./apps-home'), { ssr: false, loading: AppsPage });
const AppsDashboard = dynamic(() => import('./apps-screens').then((m) => m.AppsDashboard), { ssr: false, loading: DashboardPage });
const parseRoute = () => { const q = new URLSearchParams(location.search);
  if (/^[tp]_/.test(q.get('s') || '')) { q.set('ticket', q.get('s')); q.delete('s'); q.set('app', TASKS); } // a ticket's notice links like a chat's
  return { ticket: q.get('ticket') || '', path: q.get('path'), file: q.get('file') || '', term: q.get('term') || '', chat: q.get('chat') || '', app: q.get('app') || '', s: q.get('s') || '', new: q.get('new') || '', memory: q.get('memory') || '', tab: q.get('tab') || '', project: q.get('project') || '', set: q.get('set') || '', view: q.get('view') || '', bproject: q.get('bproject') || '' }; };
const toUrl = ({ path, file, term, chat, app, s, new: fresh, memory, tab, project, set, ticket, view, bproject }) => {
  const q = new URLSearchParams();
  if (tab) q.set('tab', tab);
  if (project) q.set('project', project);
  if (set) q.set('set', set);
  if (file) q.set('file', file); else if (path != null) q.set('path', path); // "path=" is the top of the library
  if (term) q.set('term', term);
  if (chat) q.set('chat', chat);
  if (app) q.set('app', app);
  if (s) q.set('s', s);
  if (fresh) q.set('new', fresh);
  if (memory) q.set('memory', memory);
  if (ticket) q.set('ticket', ticket);
  if (view) q.set('view', view);
  if (bproject) q.set('bproject', bproject);
  return q.size ? `/?${q}` : '/';
};
const HOME = { tab: '', path: null, file: '', term: '', s: '', chat: '', app: '', new: '', memory: '', project: '', set: '', ticket: '', view: '', bproject: '' };
const TAB_ICON = { path: Folder, file: FileText, term: SquareTerminal, s: MessageSquare, chat: History, new: Plus, app: Workflow, memory: Brain };
const baseName = (p) => p.split('/').filter(Boolean).pop() || '';
const readPanelSize = () => { try { return Math.max(15, Math.min(85, Number(localStorage.getItem('homebot-panel-size')) || 30)); } catch { return 30; } };
const readSplit = () => { try { return Math.max(25, Math.min(75, Number(localStorage.getItem('homebot-split')) || 50)); } catch { return 50; } };

// below this a file and a chat do not fit side by side: the files lie over the chat until closed
const NARROW = '(max-width: 999px)';
const readRoute = () => fitRoute(parseRoute(), matchMedia(NARROW).matches);
// the route of the address as it now is, with the address rewritten when this size says it differently
function settle() {
  const route = readRoute();
  if (toUrl(route) !== toUrl(parseRoute())) history.replaceState(history.state, '', toUrl(route));
  return route;
}
// Homebot's own history entries are numbered (hbi), so a Back pressed over unsaved text can be stepped back to where it was.
// boardEntry: the one that last showed the Board itself, for "Back to the board". Both are kept here too, because Next
// drops our keys from history.state soon after a Back.
let entryAt = 0, boardEntry;
const entry = (to, step = 0) => { entryAt += step; boardEntry = boardAt(to, entryAt, boardEntry); return { hb: 1, hbi: entryAt, boardAt: boardEntry }; }; // hb: an entry made here, not a cold load
// the entry being left is numbered again first, or coming Back to it would find nothing
const push = (to, url) => { history.replaceState({ ...history.state, hb: 1, hbi: entryAt, boardAt: boardEntry }, ''); history.pushState(entry(to, 1), '', url); };
const arrived = () => { entryAt = history.state?.hbi || 0; boardEntry = history.state?.boardAt; };
const readTalks = () => { try { return JSON.parse(localStorage.getItem('homebot-talks')) || []; } catch { return []; } };
const APP_TITLES = { [OVERVIEW]: 'Dashboard', [TASKS]: 'Board', [RUNS]: 'Runs', [FLOWS]: 'Schedule' };
const BOARD_TITLES = { workflows: 'Workflows', pipelines: 'Pipelines', settings: 'Board settings', new: 'New ticket' };
function useNarrow() {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = matchMedia(NARROW);
    const set = () => setNarrow(query.matches);
    set(); query.addEventListener('change', set);
    return () => query.removeEventListener('change', set);
  }, []);
  return narrow;
}

export default function Shell({ user, hostRoot: serverRoot, home }) {
  const router = useRouter();
  const [route, setRoute] = useState(null);
  const [rootEntries, setRootEntries] = useState(null);
  const [navExpanded, setNavExpanded] = useState({});
  const [navChildren, setNavChildren] = useState({});
  const [search, setSearch] = useState('');
  const [boardTickets, setBoardTickets] = useState([]);
  const [boardProjects, setBoardProjects] = useState([]); // of the board on show, for the list beside it
  const [names, setNames] = useState({}); // of tickets and past chats, as the screens showing them read them
  const onName = useCallback((id, name) => setNames((old) => (old[id] === name ? old : { ...old, [id]: name })), []);
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [scheduleMode, setScheduleMode] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [pastFind, setPastFind] = useState(null); // { find }: what the search box was asked to look for in Past chats
  const [hidden, setHidden] = useState(false);
  const [moves, setMoves] = useState(0);
  const [theme, setTheme] = useState(null);
  const [look, setLook] = useState(null); // null until read, so it cannot undo what app/layout.js set
  const [recent, setRecent] = useState([]);
  const [dialog, setDialog] = useState(null);
  const [tabs, setTabs] = useState(null);
  const [goto, setGoto] = useState(null);
  const [panel, setPanel] = useState(null); // the terminal session in the bottom panel, '' when it is closed
  // what fades when you move (./fade): the page, its two halves, the side list, and on a phone what changes without a slide
  const pageRef = useRef(null), filesRef = useRef(null), sideRef = useRef(null), listRef = useRef(null), boardRef = useRef(null), partRef = useRef(null);
  const panelKey = useRef(null), focusKey = useRef(null);
  const [focus, setFocus] = useState(false);
  const [listOpen, setListOpen] = useState(true);
  const [listWidth, setListWidth] = useState(0); // what you dragged the list to; 0 until you do
  const narrow = useNarrow();
  const seen = useRef(new Set());
  const { sessions, loaded, error, refresh } = useSessions();
  const workspace = useWorkspace();
  const hostRoot = workspace.library || serverRoot; // with workspaces, the files are under your workspace's home
  const space = useSpace();
  const appsData = useApps(true);
  const [projectDialog, setProjectDialog] = useState(null);
  const [chatDialog, setChatDialog] = useState(null);
  const [shared, setShared] = useState(null); // text and pictures sent here from another app, for the new chat's box
  const { admin } = areas(Object.keys(ADMIN), useMe()); // the Admin screens this person has, if any
  const firstSettings = useFirstScreen();

  // changes keeps what it does not name, so an open terminal stays while you move around the library, and the reverse
  const navigate = useCallback((changes, { replace = false, stay } = {}) => mayLeave(() => {
    let next = { ...readRoute(), ...changes };
    // a terminal, a session's chat, a past chat and a new one share one place
    for (const key of PANES) if (changes[key]) for (const other of PANES) if (other !== key) next[other] = '';
    if (!('ticket' in changes) && ('tab' in changes || PANES.some((key) => changes[key]))) next.ticket = ''; // going elsewhere leaves the ticket; Back returns to it
    if ('file' in changes && !('path' in changes)) next.path = null;
    if ('path' in changes && !('file' in changes)) next.file = '';
    // where only one pane fits, opening a session puts the files away
    if (PANES.some((key) => changes[key]) && !('path' in changes) && matchMedia(NARROW).matches) { next.path = null; next.file = ''; }
    next = boardRoute(changes, fitRoute(next, matchMedia(NARROW).matches));
    // a tap right after a swipe, before the pager settles (120ms): write the tab in view first, so Back lands on it
    const shown = !replace && !('tab' in changes) ? tabInView() : null;
    if (shown !== null && shown !== readRoute().tab) { const was = { ...readRoute(), tab: shown }; history.replaceState({ ...history.state, ...entry(was) }, '', toUrl(was)); next.tab = shown; }
    if (replace) history.replaceState(entry(next), '', toUrl(next)); else push(next, toUrl(next));
    setRoute(next); setMoves((n) => n + 1);
  }, stay), []);
  // where you were on the Board, without leaving it; with no such entry behind, the Board takes this one's place
  const toBoard = useCallback(() => {
    if (boardEntry < entryAt) history.go(boardEntry - entryAt); else navigate({ view: '', ticket: '' }, { replace: true });
  }, [navigate]);
  // already looking at it: no extra Back step. Under the files it is not being looked at.
  const show = useCallback((key, value) => {
    const now = readRoute();
    const covered = matchMedia(NARROW).matches && (now.path != null || now.file);
    if (now[key] === value && !covered) setMoves((n) => n + 1); else navigate({ [key]: value });
  }, [navigate]);
  const openSession = useCallback((name) => show('term', name), [show]);
  const openChat = useCallback((id) => show('s', id), [show]);
  const openApp = useCallback((id) => show('app', id), [show]);
  const openPast = useCallback((id) => show('chat', id), [show]);
  const openTicket = useCallback((id) => navigate(matchMedia(NARROW).matches ? { ...HOME, tab: 'board', ticket: id } : { app: TASKS, ticket: id }), [navigate]);
  const openAgent = useCallback((a) => { if (a.url) return mayLeave(() => { push({}, a.url); setRoute(settle()); setMoves((n) => n + 1); }); if (/^[tp]_/.test(a.key)) return openTicket(a.key); if (a.chat) return openChat(a.key); setGoto({ session: a.session, window: a.window, pane: a.pane }); openSession(a.session); }, [openSession, openChat, openTicket]);
  const openSearch = () => setSearchOpen(true);
  const newChat = useCallback((where) => show('new', where || '1'), [show]);
  // a settings screen is a page of its own: it leaves what was open, and Back returns to it
  const openSettings = useCallback((id) => navigate({ ...HOME, set: id }), [navigate]);

  useEffect(() => {
    try { claim(localStorage, user); } catch {} // before anything kept here is read
    try { setTheme(localStorage.getItem('homebot-theme') || 'dark'); const savedLook = localStorage.getItem('homebot-look'); setLook(['classic', 'graphite'].includes(savedLook) ? savedLook : 'obsidian'); setRecent(JSON.parse(localStorage.getItem('homebot-recent')||'[]')); } catch {}
    try { setTabs(loadTabs(localStorage.getItem('homebot-tabs'))); } catch { setTabs([]); }
    try { setListOpen(localStorage.getItem('homebot-list') !== 'off'); setListWidth(Number(localStorage.getItem('homebot-list-width')) || 0); } catch {}
    try { setPanel(localStorage.getItem('homebot-panel') || ''); } catch { setPanel(''); }
    // a phone opened cold on a screen (a notification, a shared link) gets its tab under it, so Back lands there and not out of the app.
    // So does a screen of the Board, at both sizes: the Board is under it.
    const first = settle();
    arrived();
    const under = history.state?.hb ? null
      : matchMedia(NARROW).matches && isPushed(first) ? { ...HOME, tab: phoneTab(first) === 'projects' ? '' : phoneTab(first) }
        : onBoard(first) && (first.view || first.ticket) ? { ...first, view: '', ticket: '' } : null;
    if (under) {
      // Next's own state is kept, or Next reloads the page on Back to these entries
      history.replaceState({ ...history.state, ...entry(under) }, '', toUrl(under));
      history.pushState({ ...history.state, ...entry(first, 1) }, '', toUrl(first));
    } else history.replaceState({ ...history.state, ...entry(first) }, '', toUrl(first)); // the entry loaded is numbered too
    setRoute(first);
    try { native()?.setVolumeScroll(localStorage.getItem('homebot-volume') !== 'off'); } catch {}
    let returned = null; // what to do once the step back to the unsaved text has landed
    const onPop = () => {
      if (returned) { const then = returned; returned = null; return then(); }
      const to = history.state?.hbi || 0;
      // Back (or Forward) already happened: return, ask, and go again only on "Leave"
      if (isUnsaved()) { const step = entryAt - to || 1; returned = () => mayLeave(() => history.go(-step)); return history.go(step); }
      arrived();
      setRoute({ ...settle(), back: true }); // back: the phone slides the screen out
    };
    const size = matchMedia(NARROW);
    const onSize = () => setRoute(settle()); // the window crossed to the other layout
    const onKey = (event) => {
      if (event.isComposing || event.defaultPrevented) return;
      if (event.target.closest?.('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase()==='k') event.preventDefault(); // else the browser's own Ctrl+K leaves the page
        return;
      }
      // keys typed into a terminal belong to it; Ctrl+Shift+K is the one that opens search from there
      if (event.target.closest?.('.xterm')) {
        if (event.ctrlKey && event.shiftKey && event.key.toLowerCase()==='k') { event.preventDefault(); event.stopPropagation(); openSearch(); }
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase()==='k') { event.preventDefault(); openSearch(); }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.code==='KeyF' && focusKey.current) { event.preventDefault(); focusKey.current(); }
      if (event.ctrlKey && event.code==='Backquote') { event.preventDefault(); panelKey.current?.(); }
      if (event.key==='/' && !event.altKey && !event.metaKey && !event.ctrlKey && !event.target.isContentEditable && !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)) { event.preventDefault(); setSearchOpen(true); }
    };
    window.addEventListener('popstate',onPop); window.addEventListener('keydown',onKey,true); size.addEventListener('change',onSize);
    return ()=>{window.removeEventListener('popstate',onPop);window.removeEventListener('keydown',onKey,true);size.removeEventListener('change',onSize)};
  }, []);

  useEffect(()=>{if(!theme)return;document.documentElement.classList.toggle('dark',theme==='dark');try{localStorage.setItem('homebot-theme',theme)}catch{}},[theme]);
  useEffect(()=>{if(!look)return;if(look!=='classic')document.documentElement.dataset.look=look;else delete document.documentElement.dataset.look;try{localStorage.setItem('homebot-look',look)}catch{}},[look]);
  useEffect(()=>{
    setNavChildren({}); setNavExpanded({});
    fetch(inSpace(`/api/files?path=&hidden=${hidden}`,space),{cache:'no-store'}).then(r=>r.json()).then(data=>setRootEntries(data.entries||[])).catch(()=>setRootEntries([]));
  },[hidden,space]);
  useEffect(()=>{
    if(search.trim().length<2){setResults([]);setSearching(false);return}
    const controller=new AbortController();setSearching(true);const timer=setTimeout(async()=>{try{const r=await fetch(inSpace(`/api/search?q=${encodeURIComponent(search.trim())}`,space),{signal:controller.signal});const data=await r.json();setResults(data.results||[])}catch(e){if(e.name!=='AbortError')setResults([])}finally{if(!controller.signal.aborted)setSearching(false)}},220);
    return()=>{clearTimeout(timer);controller.abort()}
  },[search,space]);

  // jump to a chat or project, or start a chat in one, from the same box
  const words = search.trim().toLowerCase();
  const chatHits = useMemo(() => workspace.sessions.filter((c) => !c.side && (!words || `${c.name} ${c.line || ''}`.toLowerCase().includes(words))).slice(0, 6), [workspace.sessions, words]);
  const projectHits = useMemo(() => shownProjects(workspace.projects).filter((p) => p.cwd && (!words || p.label.toLowerCase().includes(words))).slice(0, 6), [workspace.projects, words]);
  const go = (fn) => { setSearchOpen(false); setSearch(''); fn(); };
  const sessionHits = useMemo(()=>sessions.filter(s=>s.name.toLowerCase().includes(search.trim().toLowerCase())).slice(0,5),[sessions,search]);
  const ticketHits = useMemo(() => boardTickets.filter((t) => !words || `#${t.n} ${t.title}`.toLowerCase().includes(words.replace(/^#/, '#'))).slice(0, 6), [boardTickets, words]);
  // what is found arrives after the row “Search past chats”, above it: Enter opens the find, not that row
  const firstHit = ticketHits.length ? `t:${ticketHits[0].id}` : chatHits.length ? `c:${chatHits[0].id}` : projectHits.length ? `p:${projectHits[0].id}` : sessionHits.length ? `s:${sessionHits[0].name}` : results[0]?.path;
  useEffect(() => {
    const past = firstHit && document.querySelector('[cmdk-item][data-value="past"][aria-selected="true"]');
    past?.closest('[cmdk-root]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); // its own “to the first row”
  }, [firstHit]);
  useEffect(() => { if (searchOpen) agentApi('tasks').then((d) => setBoardTickets(d.tasks || []), () => {}); }, [searchOpen]); // fresh each time it opens

  const showToast = useCallback((message) => { sonner(message); }, []);
  // the Android app puts what was shared to Homebot in window.__share, as { text, files: [{ name, type, data (base64) }] }
  const takeShare = useCallback(async () => {
    for (const item of window.__share?.splice(0) || []) {
      try {
        const paths = [];
        for (const f of item.files || []) paths.push(await uploadFile(new globalThis.File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name, { type: f.type })));
        const text = (item.text || '').trim();
        setShared({ outside: true, messages: [paths.length ? `${text}\n\nAttached files:\n${paths.join('\n')}` : text] });
        newChat();
      } catch (e) { showToast(e.message); }
    }
  }, [newChat, showToast]);
  useEffect(() => {
    takeShare();
    window.addEventListener('homebot-share', takeShare);
    return () => window.removeEventListener('homebot-share', takeShare);
  }, [takeShare]);
  // only the agent service can end a sign-in: when it cannot, you stay signed in and are told
  async function logout() {
    if (!await lock({ storage: localStorage })) sonner('The library could not be locked. Try again.');
    else { native()?.watch?.(false, ''); sessionStorage.removeItem('homebot-connections'); forgetKept(); router.refresh(); }
  }
  function choose(result) { setSearchOpen(false);setSearch('');setResults([]);navigate(result.kind==='folder'?{path:result.path}:{file:result.path}); }
  function opened(filePath) {
    setRecent((old) => { const next = [filePath, ...old.filter((item)=>item!==filePath)].slice(0,5); try { localStorage.setItem('homebot-recent', JSON.stringify(next)); } catch {} return next; });
  }
  async function toggleNavFolder(folderPath) {
    if(navExpanded[folderPath]){setNavExpanded(old=>({...old,[folderPath]:false}));return}
    if(!navChildren[folderPath]){
      try{const response=await fetch(inSpace(`/api/files?path=${encodeURIComponent(folderPath)}&hidden=${hidden}`,space),{cache:'no-store'});const data=await response.json();if(!response.ok)throw new Error(said(data,'Could not expand folder'));setNavChildren(old=>({...old,[folderPath]:data.entries||[]}))}catch(e){showToast(e.message||'Could not expand folder');return}
    }
    setNavExpanded(old=>({...old,[folderPath]:true}));
  }

  const term = route?.term || '';
  const sid = route?.s || '';
  const past = route?.chat || '';
  const appId = route?.app || '';
  // a finished chat or ticket counts as seen on this device once opened, and again on leaving, for what it did meanwhile
  const openedTicket = route?.ticket || '';
  useEffect(() => { if (!sid) return; markSeen(sid); return () => markSeen(sid); }, [sid]);
  useEffect(() => { if (!openedTicket) return; markSeen(openedTicket); return () => markSeen(openedTicket); }, [openedTicket]);
  const gone = useCallback((name) => { showToast(`Session ${name} ended`); setTabs((old) => old && old.filter((t) => !(t.kind === 'term' && t.id === name)));
    const r = readRoute(); // on a desktop Home has no chat list, so a terminal that ends leaves you in Chats
    navigate(matchMedia(NARROW).matches || r.path != null || r.file ? { term: '' } : { term: '', new: '1' }, { replace: true }); }, [navigate, showToast]);
  // closed from somewhere else: it was in the list and no longer is
  useEffect(() => {
    if (!loaded || error) return;
    const listed = sessions.some((s) => s.name === term);
    if (term && !listed && seen.current.has(term)) { seen.current.delete(term); gone(term); }
    sessions.forEach((s) => seen.current.add(s.name));
  }, [sessions, loaded, error, term, gone]);

  // what the rail's Chats and Files go back to
  useEffect(() => {
    if (!route) return;
    try {
      localStorage.setItem('homebot-talks', JSON.stringify(remember(readTalks(), route)));
      if (route.file || route.path != null) localStorage.setItem('homebot-folder', route.file ? parentOf(route.file) : route.path);
    } catch {}
  }, [route]);
  // a desktop has no project screen: a ?project= link opens that project's folder
  useEffect(() => {
    if (narrow || matchMedia(NARROW).matches || !route?.project || !workspace.loaded) return;
    const cwd = workspace.projects.find((p) => p.id === route.project)?.cwd;
    const rel = sectionOf(route) === 'home' && cwd ? relOf(hostRoot, cwd) : null;
    navigate(rel === null ? { project: '' } : { project: '', path: rel }, { replace: true });
  }, [narrow, route, workspace.loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  // every place opened becomes the active tab of its group; there is one new chat at a time
  useEffect(() => {
    if (!route || !tabs) return;
    const { files, side } = activeTabs(route);
    let next = tabs;
    if (files) next = addTab(next, files);
    if (side) next = addTab(side.kind === 'new' && next.some((t) => t.kind === 'new' && t.id !== side.id) ? next.filter((t) => t.kind !== 'new') : next, side);
    if (next !== tabs) setTabs(next);
  }, [route, tabs === null]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (tabs) try { localStorage.setItem('homebot-tabs', JSON.stringify(tabs)); } catch {} }, [tabs]);
  useEffect(() => { if (panel !== null) try { localStorage.setItem('homebot-panel', panel); } catch {} }, [panel]);
  // tabs of terminals and chats that are no longer open
  useEffect(() => {
    if (!tabs || !loaded || error || workspace.error) return;
    const live = pruneTabs(tabs, { terms: sessions.map((s) => s.name), chats: workspace.all.map((s) => s.id), loaded: workspace.loaded }, activeTabs(readRoute()).side);
    if (live.length !== tabs.length) setTabs(live);
  }, [sessions, workspace.all, workspace.loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  const openTab = useCallback((tab) => show(tab.kind, tab.id), [show]);
  const shutTab = (tab) => {
    const active = activeTabs(readRoute())[groupOf(tab.kind)];
    const r = closeTab(tabs, tab, active);
    setTabs(r.tabs);
    if (r.next !== active) navigate(r.next ? routeOf(r.next) : groupOf(tab.kind) === 'files' ? { path: null, file: '' } : { [tab.kind]: '' });
  };
  // Alt+1..9 jumps to a side tab, Alt+[ and Alt+] step through them, from inside the terminal too (as in tmuxlab)
  useEffect(() => {
    if (!tabs) return;
    const onKey = (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.target.closest?.('[role="dialog"],[role="alertdialog"]')) return;
      // Alt (Option on a Mac) types characters in text boxes; the terminal's own textarea still takes the shortcuts
      if (e.target.closest?.('input, textarea, [contenteditable=""], [contenteditable="true"]') && !e.target.closest('.xterm')) return;
      const list = tabs.filter((t) => groupOf(t.kind) === 'side'), n = list.length;
      const on = activeTabs(readRoute()).side;
      const i = list.findIndex((t) => t.kind === on?.kind && t.id === on?.id);
      const to = /^Digit[1-9]$/.test(e.code) ? list[Number(e.code.slice(5)) - 1] : !n ? null : e.code === 'BracketRight' ? list[(i + 1) % n] : e.code === 'BracketLeft' ? list[(i - 1 + n) % n] : null;
      if (to) { e.preventDefault(); e.stopPropagation(); openTab(to); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [tabs, openTab]);
  const { notices, dismiss, ...agentList } = useAgents({ sessions, chats: useMemo(() => [...workspace.sessions, ...workspace.tickets], [workspace.sessions, workspace.tickets]), loaded: loaded || workspace.loaded, news: workspace.loaded ? workspace.notices : null, term: term || sid || route?.ticket, onOpen: openAgent });
  // the status bar's branch: of the open chat, else the terminal, else the folder on show
  const termCwd = sessions.find((s) => s.name === term)?.windows.find((w) => w.active)?.cwd;
  const git = useGit(workspace.all.find((s) => s.id === sid)?.cwd || termCwd || (route && (route.path != null || route.file) ? hostPath(hostRoot, route.file ? parentOf(route.file) : route.path) : ''));

  if (!route) return <><title>Homebot</title><div className="h-dvh bg-background"/></>;
  const { file } = route;
  const path = route.path || '';
  const fresh = route.new;
  const side = term || sid || past || fresh || appId || route.memory; // what sits beside the files
  const showFiles = route.path !== null || Boolean(file);
  const atHome = !side && !showFiles;
  const section = sectionOf(route);
  const chatSession = workspace.all.find((s) => s.id === sid);
  const { projects } = workspace;
  const asking = workspace.tickets.filter((t) => t.state === 'needs').length;
  const currentFolder = file ? parentOf(file) : path;
  const hereOnDisk = hostPath(hostRoot, currentFolder);
  const flagSession = async (s, patch, said) => {
    const undo = Object.fromEntries(Object.keys(patch).map((k) => [k, k === 'snooze' ? (s.snooze || 0) : !!s[k]]));
    try { await agentApi(`sessions/${s.id}`, patch); } catch (e) { return showToast(e.message); }
    workspace.refresh();
    sonner(said, { action: { label: 'Undo', onClick: () => agentApi(`sessions/${s.id}`, undo).then(workspace.refresh, workspace.refresh) }, duration: 5000 });
  };
  const arrangeProject = async (id, action) => {
    try { await agentApi('projects', { projects: arrange(projects, id, action) }); } catch (e) { showToast(e.message); }
    workspace.refresh();
  };
  const browse = (cwd) => { const rel = relOf(hostRoot, cwd); if (rel === null) showToast('That folder is outside the library'); else navigate({ path: rel }); };
  async function reopen(chat) {
    try { const { session } = await agentApi('sessions', { chat }); await workspace.refresh(); openChat(session.id); }
    catch (e) { showToast(e.message); }
  }

  // one word to a chat from Home, opening it first if it was closed, then show the answer
  async function say(chat, text) {
    try {
      const open = workspace.sessions.find((s) => s.chat === chat.id) || (await agentApi('sessions', { chat: chat.id })).session;
      await agentApi(`sessions/${open.id}/send`, { text });
      await workspace.refresh();
      openChat(open.id);
    } catch (e) { showToast(e.message); }
  }

  function libraryEntry(item) {
    if (item.kind === 'folder') {
      const isOpen = Boolean(navExpanded[item.path]);
      return <Collapsible key={item.path} open={isOpen} onOpenChange={() => toggleNavFolder(item.path)} render={<SidebarMenuItem/>}>
        <SidebarMenuButton isActive={showFiles && currentFolder === item.path} onClick={() => navigate({ path: item.path })} title={item.path}><Folder/><span>{item.name}</span></SidebarMenuButton>
        <CollapsibleTrigger render={<SidebarMenuAction/>} aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${item.name}`}><ChevronRight className={isOpen ? 'rotate-90' : ''}/></CollapsibleTrigger>
        <CollapsibleContent><SidebarMenuSub className="mr-0 pr-0">{(navChildren[item.path] || []).map(libraryEntry)}</SidebarMenuSub></CollapsibleContent>
      </Collapsible>;
    }
    const Icon = FILE_ICON[item.kind] || File;
    return <SidebarMenuItem key={item.path}><SidebarMenuButton isActive={file === item.path} onClick={() => navigate({ file: item.path })} title={item.path}><Icon/><span>{item.name}</span></SidebarMenuButton></SidebarMenuItem>;
  }

  const group = (label, children, open = false) => <Collapsible defaultOpen={open} render={<SidebarGroup className="px-0 py-0.5"/>}>
    <SidebarGroupLabel render={<CollapsibleTrigger/>} className="group/section h-(--row) cursor-pointer rounded-none px-4 text-xs font-medium text-muted-foreground [&>svg]:size-3"><span className="flex-1 text-left">{label}</span><ChevronRight className="group-data-panel-open/section:rotate-90"/></SidebarGroupLabel>
    <CollapsibleContent><SidebarGroupContent>{children}</SidebarGroupContent></CollapsibleContent>
  </Collapsible>;
  const place = (key, label, Icon, active, onClick, title) => <SidebarMenuItem key={key}><SidebarMenuButton className="pl-3" isActive={active} onClick={onClick} title={title}><Icon/><span>{label}</span></SidebarMenuButton></SidebarMenuItem>;
  const filesList = <>
    <SidebarMenu>{place('all', 'Files', Folder, showFiles && !path && !file, () => navigate({ path: '' }))}</SidebarMenu>
    {projects.length > 0 && group('Projects', <SidebarMenu>{shownProjects(projects).filter((p) => p.cwd).map((p) => place(p.id, p.label, Folder, showFiles && hereOnDisk === p.cwd, () => browse(p.cwd), p.cwd))}</SidebarMenu>, true)}
    {recent.length > 0 && group('Recently opened', <SidebarMenu>{recent.map((item) => place(item, item.split('/').pop(), FileText, file === item, () => navigate({ file: item }), item))}</SidebarMenu>, true)}
    {group('Folder tree', <SidebarMenu>{rootEntries === null ? <><SidebarMenuSkeleton showIcon/><SidebarMenuSkeleton showIcon/></> : rootEntries.map(libraryEntry)}</SidebarMenu>)}
  </>;
  // a rail button opens its page and, with it, its list; already there, no extra Back step
  const visit = (changes, how) => { if (Object.entries(changes).every(([key, value]) => readRoute()[key] === value)) setMoves((n) => n + 1); else navigate(changes, how); };
  const away = { path: null, file: '' };
  const showScheduled = () => setScheduleMode('list');
  const rail = {
    scheduled: showScheduled,
    home: () => visit(HOME),
    // the chat or terminal had open last, or a new chat
    chats: () => visit({ ...away, ...(recall(readTalks(), (kind, id) => (kind === 'term' ? !loaded || sessions.some((s) => s.name === id) : kind === 's' ? !workspace.loaded || workspace.all.some((s) => s.id === id) : true)) || { new: readRoute().new || '1' }) }),
    // the folder last open, beside the chat if there is one
    files: () => { if (sectionOf(readRoute()) === 'files') return setMoves((n) => n + 1); let folder = ''; try { folder = localStorage.getItem('homebot-folder') || ''; } catch {} navigate({ path: folder, app: '' }); },
    apps: () => visit({ ...away, app: APPS }),
    board: () => visit({ ...away, app: TASKS, ticket: '', view: '' }),
    connectors: () => visit({ ...HOME, set: 'connectors' }),
    settings: () => visit({ ...HOME, set: firstSettings }),
  };
  // the desktop's settings page; ?tab=settings (a phone's list) shows the first screen
  const screenId = !side && !showFiles && route.set !== 'history' ? route.set || (route.tab === 'settings' ? firstSettings : '') : '';
  // the list beside the Board: its screens, and the projects to filter it by
  const boardView = route.ticket.startsWith('p_') ? 'pipelines' : route.ticket || route.view === 'new' ? 'board' : route.view || 'board';
  const filtered = boardProjects.some(([id]) => id === route.bproject) ? route.bproject : '';
  const filterBoard = (bproject) => { const now = readRoute(); visit({ view: '', ticket: '', bproject }, { replace: !now.view && !now.ticket }); };
  const boardRow = (key, label, Icon, active, onClick) => <SidebarMenuItem key={key}><SidebarMenuButton className="pl-3" isActive={active} aria-current={active ? 'page' : undefined} onClick={onClick}><Icon/><span>{label}</span></SidebarMenuButton></SidebarMenuItem>;
  const boardList = <>
    <SidebarMenu>{[['board', 'Board', SquareKanban], ['workflows', 'Workflows', Workflow], ['pipelines', 'Pipelines', Rocket], ['settings', 'Board settings', Settings2]]
      .map(([id, label, Icon]) => boardRow(id, label, Icon, boardView === id, () => visit({ view: id === 'board' ? '' : id, ticket: '' })))}</SidebarMenu>
    {group('Projects', <SidebarMenu aria-label="Filter by project">{[['', 'All projects'], ...boardProjects.filter(([id]) => id === filtered || !projects.find((p) => p.id === id)?.hidden)].map(([id, label]) => boardRow(id, label, Folder, filtered === id, () => filterBoard(id)))}</SidebarMenu>, true)}
  </>;
  async function answer(session, askId, decision) {
    try { await agentApi(`chats/${session.chat}/answer`, { askId, decision }); await workspace.refresh(); return true; }
    catch (e) { showToast(e.message); workspace.refresh(); return false; }
  }
  const newHere = () => ({ cwd: hereOnDisk, project: projectFor(projects, hereOnDisk)?.id });

  const filesShown = showFiles;
  const sideShown = Boolean(side);
  const navFor = <NavButton waiting={agentList.waiting}/>;
  const here = (folder) => {
    const cwd = hostPath(hostRoot, folder);
    const holder = projectFor(projects, cwd)?.id;
    return [['New chat here', 'New chat', MessageSquare, () => newChat(holder || cwd)],
      ['Open terminal here', 'Terminal', SquareTerminal, () => setDialog({ type: 'new', cwd, project: holder })],
      ...(projects.some((p) => p.cwd === cwd) ? [] : [['Add project from this folder', 'Add project', FolderPlus, () => setProjectDialog({ cwd })]])];
  };

  const addFirst = () => setProjectDialog({ cwd: hostRoot });
  // in your own workspace on the Account page; where there are none, in a terminal on the server
  const codexSignIn = async () => {
    const own = await agentApi('account/agents').catch(() => null);
    if (own?.on && own.allowed) openSettings('security'); else setDialog({ type: 'new', cwd: hostRoot, cmd: 'codex login --device-auth' });
  };
  const toggleTheme = () => setTheme(theme === 'dark' ? 'light' : 'dark');
  const groups = activeTabs(route);
  const tabTitle = (t) => (t.kind === 's' ? workspace.all.find((x) => x.id === t.id)?.name || 'Chat'
    : t.kind === 'chat' ? names[t.id] || 'Past chat' : t.kind === 'new' ? 'New chat'
      : t.kind === 'app' ? appsData.apps?.find((a) => a.id === t.id)?.name || APP_TITLES[t.id] || (t.id.startsWith('_run.') ? 'Run' : t.id.startsWith('_') ? 'Apps' : t.id)
        : t.kind === 'memory' ? `Memory · ${baseName(t.id)}` : t.kind === 'path' ? baseName(t.id) || 'Files' : t.kind === 'file' ? baseName(t.id) : t.id);
  // what the title names: the same section rule as the list and the rail
  const pageName = () => {
    if (section === 'files') return tabTitle(groups.files);
    if (groups.side && section !== 'board') return tabTitle(groups.side);
    if (section === 'chats') return 'Chats';
    const set = narrow ? route.set : screenId;
    if (set) return (CONNECTOR_PARTS.find(([id]) => id === set) || SETTINGS.find(([id]) => id === set))?.[1] || 'Settings';
    if (section === 'settings') return narrow ? 'More' : 'Settings';
    if (route.project) return projects.find((p) => p.id === route.project)?.label || 'Project';
    if (onBoard(route)) return route.ticket.startsWith('p_') ? 'Pipelines' : names[route.ticket] || BOARD_TITLES[route.view] || 'Board';
    return { apps: 'Apps', overview: 'Home' }[route.tab] || '';
  };
  // the browser's tab and history: the page's name, after how many agents wait for you
  const named = pageName();
  const title = `${agentList.waiting ? `(${agentList.waiting}) ` : ''}${named ? `${named} · ` : ''}Homebot`;
  const needsYou = (t) => (t.kind === 's' ? workspace.all.find((x) => x.id === t.id)?.state === 'needs'
    : t.kind === 'term' && !!sessions.find((x) => x.name === t.id)?.windows.some((w) => (w.panes || []).some((p) => p.prompt || p.agent?.state === 'blocked')));
  // tab strips only where both groups fit; a phone keeps one thing at a time
  const strip = (group) => !narrow && <TabStrip label={group === 'files' ? 'Files' : 'Side'} tabs={(tabs || []).filter((t) => groupOf(t.kind) === group)} active={groups[group]}
    title={tabTitle} icon={(t) => (t.kind === 'app' && t.id === TASKS ? SquareKanban : TAB_ICON[t.kind])} attention={needsYou} onOpen={openTab} onClose={shutTab}/>;
  const showMemory = () => { const cwd = chatSession?.cwd || projectFor(projects, hereOnDisk)?.cwd; if (cwd) navigate({ memory: cwd }); else showToast('Open a project or chat first'); };
  // the panel shows only where the workbench does, and only a session that is still open
  const panelOn = !narrow && !focus && !!panel && sessions.some((s) => s.name === panel);
  const togglePanel = () => {
    if (narrow) return;
    if (panelOn) return setPanel('');
    if (sessions[0]) setPanel(sessions[0].name); else setDialog({ type: 'new', ...newHere(), panel: true });
  };
  panelKey.current = togglePanel;
  // only the title bar and the page; opening the navigation again leaves it
  const toggleFocus = () => setFocus((f) => !f);
  focusKey.current = narrow ? null : toggleFocus;
  const commands = [['New chat', Plus, () => newChat()], ['New ticket', Ticket, () => navigate(narrow ? { ...HOME, tab: 'board', view: 'new', bproject: readRoute().bproject } : { app: TASKS, view: 'new' })], ['Scheduled', CalendarClock, showScheduled], ['Open board', SquareKanban, () => navigate(narrow ? { ...HOME, tab: 'board' } : { app: TASKS })], ['Open settings', Settings, () => (narrow ? navigate({ ...HOME, tab: 'settings' }) : rail.settings())], ...(narrow ? [] : [['Toggle panel', PanelBottom, togglePanel, 'Ctrl `'], [focus ? 'Leave focus mode' : 'Focus mode', Maximize2, toggleFocus, 'Ctrl Shift F']]), ['New terminal', SquareTerminal, () => setDialog({ type: 'new', ...newHere() })], ['Add project', FolderPlus, () => setProjectDialog({ cwd: hereOnDisk })],
    ['Past chats', History, () => navigate({ ...HOME, set: 'history' })], ['Show memory', Brain, showMemory], ['Connectors', Plug, () => openSettings('connectors')], ['Skills', Sparkles, () => openSettings('skills')], ['Plugins', Blocks, () => openSettings('plugins')], ...(admin.length ? [['Admin', ShieldCheck, () => openSettings(admin[0])]] : []), ['Toggle theme', SunMoon, toggleTheme], ...(narrow ? [['Files', Folder, () => navigate({ path: '' })]] : [])].filter(([label]) => !words || label.toLowerCase().includes(words));

  const chatList = <ChatList workspace={workspace} terminals={{ sessions, error }} notify={agentList} activeChat={sid} activeTerm={term} folder={showFiles ? hereOnDisk : ''}
        onFolder={browse} onStart={(_provider, p) => newChat(p.id)} onTerminal={(p) => setDialog({ type: 'new', cwd: p.cwd || hereOnDisk, project: p.id })}
        onMemory={(cwd) => navigate({ memory: cwd })} onOpenChat={openChat} onEditChat={setChatDialog} onOpenTerm={openSession} onGo={openAgent} onEditTerm={setDialog} onEditProject={setProjectDialog} onArrange={arrangeProject} onFlag={flagSession} onAnswer={answer}/>;
  const appList = <AppList apps={appsData.apps} error={appsData.error} active={appId} onOpen={openApp}/>;
  const pastChats = <PastSection find={pastFind} reveal={past || (route.set === 'history' && route)} openChats={new Set(workspace.sessions.map((s) => s.chat))} projects={projects} active={past} onOpen={openPast}/>;
  // on a phone every pushed screen starts with Back; on the workbench the leftmost pane has the navigation button
  const paneNav = narrow ? <BackButton onBack={() => history.back()}/> : filesShown ? null : navFor;
  const filesPane = <Files space={space} switcher path={path} filePath={file} hidden={hidden} theme={theme} onNavigate={navigate} onToggleHidden={()=>setHidden(h=>!h)} onSearch={openSearch} onOpened={opened} toast={showToast}
            nav={narrow ? paneNav : navFor} actions={here} onClose={side ? () => navigate({ path: null, file: '' }) : null}/>;
  const sideKey = fresh ? 'new' : term ? `term:${term}` : sid || past ? `chat:${sid || past}` : appId ? `app:${appId}` : `memory:${route?.memory}`;
  const boardProps = { projects, loaded: workspace.loaded, onSession: openChat, onAnswer: answer, ticket: route.ticket, onName, onTicket: (id, how) => navigate({ ticket: id }, how), view: route.view, onView: (view) => visit({ view, ticket: '' }), onBoard: toBoard, bproject: route.bproject, onProject: (bproject) => navigate({ bproject }, { replace: true }), onProjects: setBoardProjects, refresh: workspace.refresh,
    drawChat: (id, hello = 'Say what this workflow should do or what to change. You see each change on the graph, and nothing counts until you save it.') => { const s = workspace.all.find((x) => x.id === id); return s && <ChatPane key={id} side session={s} hello={hello} onCustomize={openSettings} hostRoot={hostRoot} home={home} refresh={workspace.refresh}/>; } };
  const askAgent = (text) => { setShared({ messages: [text] }); newChat(); };
  // New app: the chat is made and told at once, so the agent starts without another click
  const buildApp = async (what, choice) => {
    const { session } = await agentApi('sessions', { ...choice, cwd: hostRoot, project: '' });
    try { await agentApi(`sessions/${session.id}/send`, { text: `Build me a Homebot app: ${what}\n\nAsk me only what you cannot decide yourself. Read app_guide, try it with app_test, then app_create: I approve it on a card.`, files: [] }); }
    catch (e) { await agentApi(`sessions/${session.id}/close`, {}).catch(() => {}); throw e; }
    await workspace.refresh();
    openChat(session.id);
  };
  const appsHome = (props) => <AppsHome apps={appsData.apps} error={appsData.error} reload={appsData.reload} onOpen={openApp} onAsk={askAgent} onBuild={buildApp} hostRoot={hostRoot} ready={workspace.ready} onCustomize={openSettings} {...props}/>;
  const sidePane = <>
          {sid&&!chatSession&&(workspace.loaded
            ? <Empty className="chat-pane h-full"><EmptyHeader><EmptyTitle>That session is closed.</EmptyTitle></EmptyHeader><EmptyDescription>What was said is kept under Past chats.</EmptyDescription><EmptyContent className="flex-row justify-center"><Button variant="outline" onClick={()=>navigate({...HOME,set:'history'},{replace:true})}>Open Past chats</Button><Button onClick={()=>navigate({s:'',new:'1'},{replace:true})}>New chat</Button></EmptyContent></Empty>
            : <ChatPage phone={narrow}/>)}
          {fresh&&<NewChat shared={shared} where={fresh} projects={projects} loaded={workspace.loaded} down={workspace.error} onRetry={workspace.refresh} hostRoot={hostRoot} ready={workspace.ready} nav={paneNav} onCustomize={openSettings}
            onWhere={(where)=>navigate({new:where},{replace:true})}
            onCreated={async(id)=>{await workspace.refresh();navigate({s:id,new:''},{replace:true});}}/>}
          {(chatSession||past)&&<ChatPane key={sid||past} onMemory={(cwd)=>navigate({memory:cwd})} session={chatSession||null} chatId={past} onCustomize={openSettings} onName={onName} hostRoot={hostRoot} home={home} refresh={workspace.refresh} onReopen={()=>reopen(past)}
            nav={paneNav} phone={narrow} project={projects.find((p)=>p.id===chatSession?.project)?.label} onTicket={chatSession?.ticket?()=>openTicket(chatSession.ticket):null}
            onOpenSession={async(next)=>{await workspace.refresh();openChat(next);}}
            onBack={()=>navigate({s:'',chat:'',...(showFiles?{}:{path:currentFolder})})}
            onShowFiles={showFiles?null:()=>navigate({path:(chatSession&&relOf(hostRoot,chatSession.cwd))||''})}/>}
          {appId===APPS&&appsHome({ nav: paneNav })}
          {appId===OVERVIEW&&<AppsDashboard apps={appsData.apps} onOpen={openApp} nav={paneNav}/>}
          {appId===TASKS&&<TasksPane nav={paneNav} beside={!narrow && section === 'board'} {...boardProps}/>}
          {appId.startsWith('_')&&appId!==APPS&&appId!==OVERVIEW&&appId!==TASKS&&<PrefectView id={appId} onOpen={openApp} nav={paneNav}/>}
          {appId&&!appId.startsWith('_')&&<AppPane key={appId} id={appId} onOpen={openApp} onAsk={askAgent} onReload={appsData.reload} onOpenChat={openPast} view={route.view} onView={(view) => navigate({ view }, { replace: true })} nav={paneNav} onClose={()=>navigate({app:''},{replace:true})}/>}
          {route?.memory&&<MemoryPane key={route.memory} cwd={route.memory} nav={paneNav}/>}
          {term&&<TerminalPane key={term} session={term} data={sessions.find((s)=>s.name===term)||null} refresh={refresh}
            sessions={sessions} tabs={narrow?addTab(tabs||[],{kind:'term',id:term}).filter((t)=>t.kind==='term').map((t)=>t.id):null} onSwitch={openSession} onCloseTab={(id)=>shutTab({kind:'term',id})}
            nav={paneNav}
            goto={goto?.session===term?goto:null} onWent={()=>setGoto(null)} onGone={()=>gone(term)} toast={showToast}
            onShowFiles={()=>navigate(narrow?{path:currentFolder}:{term:'',...(showFiles?{}:{path:currentFolder})})}
            onFullWidth={showFiles&&!narrow?()=>navigate({path:null,file:''}):null}/>}
  </>;
  const projectScreen = route.project && <ProjectScreen key={route.project} id={route.project} workspace={workspace} terminals={sessions} onBack={() => history.back()}
    files={(cwd) => { const rel = relOf(hostRoot, cwd); return rel === null ? <p className="p-4 text-sm text-muted-foreground">That folder is outside the library.</p>
      : <Files path={rel} filePath="" hidden={hidden} theme={theme} onNavigate={navigate} onToggleHidden={() => setHidden((h) => !h)} onSearch={openSearch} onOpened={opened} toast={showToast} actions={here}/>; }}
    onOpenChat={openChat} onOpenTerm={openSession} onTermMade={refresh} onGo={openAgent} onEditChat={setChatDialog} onEditTerm={setDialog} onFlag={flagSession} onAnswer={answer}
    onArrange={arrangeProject} onEditProject={setProjectDialog} onMemory={(cwd) => navigate({ memory: cwd })} onCustomize={openSettings}/>;
  const phoneTabs = {
    projects: <Boundary><ProjectsTab workspace={workspace} terminals={sessions} onOpen={(id) => navigate({ project: id })} onSearch={openSearch} onAdd={() => setProjectDialog({ cwd: hostRoot })} onAccount={() => openSettings('security')} onNewChat={newChat} onAnswer={answer} onOpenChat={openChat} onEditChat={setChatDialog} past={pastChats}/></Boundary>,
    overview: <Boundary><OverviewTab workspace={workspace} terminals={{ sessions, error }} onAnswer={answer} onOpenChat={openChat} onEditChat={setChatDialog}
      onOpenTerm={openSession} onGo={openAgent} onEditTerm={setDialog} onOpenTicket={openTicket} onNewChat={newChat} onAddProject={addFirst} onCodexSignIn={codexSignIn}/></Boundary>,
    apps: <Boundary><TabPage title="Apps">{appsHome({ title: false })}</TabPage></Boundary>,
    board: <Boundary><div ref={boardRef} className="flex min-h-0 flex-1 flex-col"><TasksPane {...boardProps}/></div></Boundary>,
    settings: <Boundary><SettingsTab onFiles={() => navigate({ ...HOME, tab: 'settings', path: '' })} onScheduled={showScheduled} onSearch={openSearch} onOpen={(id) => navigate({ set: id })} onLock={logout}/></Boundary>,
  };
  const settingsProps = { notify: agentList, theme, onTheme: toggleTheme, look, onLook: setLook };
  const settingsScreen = route.set && route.set !== 'history' && <SettingsScreen id={route.set} onBack={() => history.back()} onPart={(set) => navigate({ set }, { replace: true })} bodyRef={partRef} {...settingsProps}/>;

  const pushed = showFiles ? <div className="split-files flex min-h-0 flex-1 flex-col">{filesPane}</div> : side ? <div className="flex min-h-0 flex-1 flex-col">{sidePane}</div> : route.project ? projectScreen : settingsScreen || null;
  const broken = { at: toUrl(route), home: () => navigate(HOME), retry: () => Promise.allSettled([workspace.refresh(), appsData.reload(), refresh()]) };
  // by the page's key, outermost first: only what changed fades, so a list or half that stays does not flash
  const fades = [
    [pageRef, screenId ? `set:${screenId}` : atHome ? 'home' : 'work'],
    [filesRef, showFiles ? 'files' : ''],
    [sideRef, !side ? '' : appId === TASKS ? `${sideKey}:${route.view}:${route.ticket}` : sideKey],
    [listRef, section === 'home' ? 'chats' : section],
    // a phone's pushed screens slide and its tabs swipe; these two change with neither
    [boardRef, onBoard(route) && !isPushed(route) ? `${route.view}:${route.ticket}` : undefined],
    [partRef, CONNECTORS.includes(route.set) ? route.set : undefined],
  ];
  return <Where.Provider value={broken}><OpenCosts.Provider value={() => openSettings('costs')}><SidebarProvider className={`workspace-shell h-dvh overflow-hidden ${section === 'home' ? 'workspace-home' : ''} ${focus ? 'workspace-focus' : ''}`} style={{ '--sidebar-width': 'var(--workspace-width)', ...(listWidth && { '--list-width': `${listWidth}px` }) }}
    open={listOpen && !focus} onOpenChange={(open) => { setFocus(false); setListOpen(open); try { localStorage.setItem('homebot-list', open ? 'on' : 'off'); } catch {} }}>
    {narrow ? <PhoneShell route={route} navigate={navigate} tabs={phoneTabs} onBack={() => history.back()}
      screen={pushed && <Boundary back={() => history.back()}>{pushed}</Boundary>}
      screenKey={showFiles ? (file ? `file:${file}` : 'folder') : side ? sideKey : route.project ? `project:${route.project}` : `set:${CONNECTORS.includes(route.set) ? 'connectors' : route.set}`}/> : <>
    <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
      onClick={(e) => { e.preventDefault(); document.getElementById('content')?.focus(); }}>Skip to content</a>
    <SideBar listRef={listRef} section={section} go={rail} moves={moves} onNewChat={() => newChat(newHere().project || newHere().cwd)} waiting={agentList.waiting - asking} asking={asking} screen={screenId} onScreen={openSettings} onLock={logout} onSearch={openSearch}
      onTerminal={() => setDialog({ type: 'new', ...newHere() })} onProject={() => setProjectDialog({ cwd: hereOnDisk })}
      chats={<>{chatList}{pastChats}</>}
      files={filesList}
      apps={appList}
      board={boardList}/>

    <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
      {listOpen && !focus && <ListHandle width={listWidth} onChange={(w) => { setListWidth(w); try { localStorage.setItem('homebot-list-width', w); } catch {} }}/>}
      <div className="title-bar flex h-(--tabs) shrink-0 items-center justify-center border-b bg-sidebar px-2">
        <Button variant="ghost" size="icon-sm" aria-label="Home" title="Home" onClick={rail.home}><Home/></Button>
        {/* where tabs show, they name the page */}
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{(atHome || screenId) && (named || 'Home')}</span>
        <Button variant="ghost" size="icon-sm" aria-label="Search files, chats, commands" title="Search (Ctrl K)" onClick={openSearch}><Search/></Button>
        <Button variant="ghost" size="icon-sm" aria-label="Toggle terminal panel" title="Terminal panel (Ctrl `)" onClick={togglePanel}><PanelBottom/></Button>
        <Button variant="ghost" size="icon-sm" aria-label="Toggle theme" title={theme === 'dark' ? 'Light theme' : 'Dark theme'} onClick={toggleTheme}><SunMoon/></Button>
        <Button variant="ghost" size="icon-sm" aria-label="Focus mode" aria-pressed={focus} title={focus ? 'Leave focus mode (Ctrl Shift F)' : 'Focus mode: only the page (Ctrl Shift F)'} onClick={toggleFocus}>{focus ? <Minimize2/> : <Maximize2/>}</Button>
        <Button size="sm" onClick={() => newChat(newHere().project || newHere().cwd)}><Plus/>New chat</Button>
        <Button variant="outline" size="icon-sm" className="rounded-full" aria-label="Account settings" title="Account" onClick={() => openSettings('security')}><User/></Button>
      </div>
      <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1"
        onLayoutChanged={(layout) => { if (layout.editor && layout.panel) try { localStorage.setItem('homebot-panel-size', layout.panel); } catch {} }}>
      <ResizablePanel key="editor" id="editor" minSize="15%" defaultSize={panelOn ? `${100 - readPanelSize()}%` : '100%'} className="min-h-0">
      <div ref={pageRef} id="content" tabIndex={-1} className="size-full min-h-0 outline-none"><Boundary nav={<NavButton waiting={agentList.waiting} top/>}>
      {screenId ? <SettingsScreen id={screenId} nav={<NavButton waiting={agentList.waiting} top/>} {...settingsProps}/>
      : atHome ? <HomeScreen hostRoot={hostRoot} workspace={workspace} terminals={{ sessions, error }} nav={<NavButton waiting={agentList.waiting} top/>}
        onNewChat={newChat} onSay={say} onFiles={browse} onOpenChat={openChat} onReopen={(id, readOnly) => (readOnly ? openPast(id) : reopen(id))} onArrange={arrangeProject} onFlag={flagSession} onEditChat={setChatDialog} onOpenTerm={openSession} onGo={openAgent} onEditTerm={setDialog} onAnswer={answer} onOpenTicket={openTicket} onAccount={() => openSettings('security')} onAddProject={addFirst} onCodexSignIn={codexSignIn}/>
      : <ResizablePanelGroup orientation="horizontal" className="min-h-0"
        defaultLayout={{ files: readSplit(), side: 100 - readSplit() }}
        onLayoutChanged={(layout) => { if (layout.files && layout.side) try { localStorage.setItem('homebot-split', layout.files); } catch {} }}>
        {filesShown && <ResizablePanel key="files" id="files" minSize="25%" className="split-files min-w-0"><div className="flex size-full flex-col">
          {strip('files')}
          <div ref={filesRef} className="min-h-0 flex-1"><Boundary nav={navFor}>{filesPane}</Boundary></div>
        </div></ResizablePanel>}
        {filesShown && sideShown && <ResizableHandle key="divider" withHandle aria-label={term ? 'Resize files and terminal' : 'Resize files and chat'}/>}
        {sideShown && <ResizablePanel key="side" id="side" minSize="25%" className="min-w-0"><div className="flex size-full flex-col">
          {strip('side')}
          <div ref={sideRef} className="min-h-0 flex-1">
          <Boundary nav={paneNav}>{sidePane}</Boundary>
        </div></div></ResizablePanel>}
      </ResizablePanelGroup>}
      </Boundary></div>
      </ResizablePanel>
      {panelOn && <ResizableHandle key="panel-divider" aria-label="Resize panel"/>}
      {panelOn && <ResizablePanel key="panel" id="panel" minSize="15%" defaultSize={`${readPanelSize()}%`} className="min-h-0">
        <div role="region" aria-label="Panel" className="size-full border-t"><Boundary>
          {/* one session in one place: a second view of the tab on show would fight it over the window size */}
          {panel === term ? <Empty className="h-full"><EmptyHeader><EmptyTitle>{panel} is open as a tab.</EmptyTitle></EmptyHeader></Empty>
            : <TerminalPane key={panel} session={panel} autoFocus={false} data={sessions.find((s) => s.name === panel) || null} refresh={refresh} sessions={sessions} tabs={null}
              nav={<><span className="truncate text-xs font-semibold">Terminal · {panel}</span><Button variant="ghost" size="icon-xs" onClick={() => setPanel('')} aria-label="Close panel" title="Close panel (Ctrl+`)"><X/></Button></>}
              onGone={() => { showToast(`Session ${panel} ended`); setPanel(''); }} onWent={() => {}} toast={showToast}/>}
        </Boundary></div>
      </ResizablePanel>}
      </ResizablePanelGroup>
      <StatusBar connected={workspace.loaded && !workspace.error} branch={git.info?.branch} provider={chatSession?.provider} theme={theme} onTheme={toggleTheme} notify={agentList} panel={panelOn} onPanel={togglePanel}/>
    </SidebarInset>
    </>}

    <CommandDialog open={searchOpen} onOpenChange={(open) => { setSearchOpen(open); if (!open) setSearch(''); }} title="Search" description="Jump to a chat, project, file or terminal session, or start a chat" className="overflow-hidden border-t-2 border-t-transparent [border-image:var(--accent-gradient)_1] max-sm:top-auto max-sm:bottom-0 max-sm:max-w-full max-sm:translate-y-0 max-sm:rounded-b-none sm:max-w-lg">
      <Command shouldFilter={false}>
        <CommandInput value={search} onValueChange={setSearch} placeholder="Jump to a chat or project, or search files…" aria-label="Search your files"/>
        {words && !commands.length && !ticketHits.length && !chatHits.length && !projectHits.length && !sessionHits.length && !(search.trim().length > 1 && results.length) && <p role="status" className="px-3 pt-6 pb-4 text-center text-sm wrap-anywhere">{searching ? 'Finding matching files…' : `No files, chats or commands match “${search.trim()}”.`}</p>}
        <CommandList>
          <CommandEmpty>Nothing here.</CommandEmpty>
          {!words && <CommandGroup heading="Go to">
            <CommandItem value="go:home" onSelect={() => go(() => navigate(HOME))}><Home/>Home</CommandItem>
          </CommandGroup>}
          {commands.length > 0 && <CommandGroup heading="Actions">
            {commands.map(([label, Icon, run, hint]) => <CommandItem key={label} value={'cmd:' + label} onSelect={() => go(run)}><Icon/>{label}{hint && <Kbd className="ml-auto">{hint}</Kbd>}</CommandItem>)}
          </CommandGroup>}
          {ticketHits.length > 0 && <CommandGroup heading="Tickets">
            {ticketHits.map((t) => <CommandItem key={t.id} value={'t:' + t.id} onSelect={() => go(() => openTicket(t.id))}><Ticket/><span className="truncate">{t.title}</span><Kbd className="ml-auto">#{t.n}</Kbd></CommandItem>)}
          </CommandGroup>}
          {chatHits.length > 0 && <CommandGroup heading="Chats">
            {chatHits.map((c) => <CommandItem key={'c:' + c.id} value={'c:' + c.id} onSelect={() => go(() => openChat(c.id))}><MessageSquare/><span className="truncate">{c.name}</span></CommandItem>)}
          </CommandGroup>}
          {projectHits.length > 0 && <CommandGroup heading="Projects">
            {projectHits.flatMap((p) => [
              <CommandItem key={'p:' + p.id} value={'p:' + p.id} onSelect={() => go(() => browse(p.cwd))}><Folder/><span className="truncate">{p.label}</span></CommandItem>,
              <CommandItem key={'n:' + p.id} value={'n:' + p.id} onSelect={() => go(() => newChat(p.id))}><Plus/><span className="truncate">New chat in {p.label}</span></CommandItem>])}
          </CommandGroup>}
          {sessionHits.length > 0 && <CommandGroup heading="Terminal sessions">
            {sessionHits.map((s) => <CommandItem key={'s:' + s.name} value={'s:' + s.name} onSelect={() => { setSearchOpen(false); setSearch(''); openSession(s.name); }}><SquareTerminal/><span className="truncate">{s.name}</span></CommandItem>)}
          </CommandGroup>}
          {search.trim().length > 1 && results.length > 0 && <CommandGroup heading={`${results.length}${results.length === 120 ? '+' : ''} ${results.length === 1 ? 'match' : 'matches'}`}>
            {results.slice(0, 30).map((item) => { const Icon = item.kind === 'folder' ? Folder : (FILE_ICON[item.kind] || File); return <CommandItem key={item.path} value={item.path} onSelect={() => choose(item)}><Icon/><div className="min-w-0"><div className="truncate">{item.name}</div><div className="truncate text-xs text-muted-foreground">{item.path}</div></div></CommandItem>; })}
          </CommandGroup>}
          {words && <CommandGroup heading="Closed chats">
            <CommandItem value="past" onSelect={() => { const find = search.trim(); go(() => { setPastFind({ find }); navigate({ ...HOME, set: 'history' }); }); }}><History/><span className="truncate">Search past chats for “{search.trim()}”</span></CommandItem>
          </CommandGroup>}
        </CommandList>
        <div className="flex gap-4 border-t px-3 py-2 text-xs text-muted-foreground max-sm:hidden"><span><Kbd>↑↓</Kbd> move</span><span><Kbd>↵</Kbd> open</span><span><Kbd>esc</Kbd> close</span></div>
      </Command>
    </CommandDialog>
    <ReadsNotice/>
    <Sure/>
    <ChatDialog dialog={chatDialog} projects={projects} onDone={(result)=>{
      setChatDialog(null); if(!result)return; workspace.refresh();
      if(result.closed&&result.closed===sid)navigate({s:''},{replace:true});
    }}/>
    <ProjectDialog dialog={projectDialog} projects={projects} hostRoot={hostRoot} onDone={async(result)=>{
      setProjectDialog(null); if(!result)return; await workspace.refresh();
      if(result.made){showToast(`Project ${result.made.label} added`);browse(result.made.cwd);}
    }}/>
    {scheduleMode && <ScheduleCenter workspace={workspace} mode={scheduleMode} setMode={setScheduleMode}/>}
    <SessionDialog dialog={dialog} hostRoot={hostRoot} projects={projects} onDone={(result)=>{
      setDialog(null); if(!result)return; refresh();
      if(result.type==='new'){if(dialog?.panel)setPanel(result.name);else openSession(result.name);}
      if(result.type==='rename')setTabs((old)=>old.map((t)=>t.kind==='term'&&t.id===result.from?{...t,id:result.name}:t));
      if(result.type==='close')setTabs((old)=>old.filter((t)=>!(t.kind==='term'&&t.id===result.from)));
      if(result.type==='rename'&&term===result.from)navigate({term:result.name},{replace:true});
      if(result.type==='close'&&term===result.from)navigate({term:''},{replace:true});
    }}/>
    <Notices notices={notices} onOpen={openAgent} onDismiss={dismiss}/>
    <Toaster theme={theme || 'dark'} position="bottom-center"/>
    {/* React's own <title>, not document.title: Next's would be written back over that as the page hydrates */}
    <title>{title}</title>
    <Fade parts={fades}/>
  </SidebarProvider></OpenCosts.Provider></Where.Provider>;
}
