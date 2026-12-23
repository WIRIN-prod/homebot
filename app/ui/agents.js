'use client';

// Every agent on this server: the sidebar list, and telling you when one needs you or finishes.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import StatusDot from './status-dot';
import { agentNews, listAgents } from '../../lib/terminal/agents';
import { agentsOf } from '../../lib/chat';
import { native } from '../../lib/app';
import { KINDS, channelOf, current, headline as appHeadline, notifyOn, tagOf, unshown, wanted } from '../../lib/notify';

// the Android app has no Notification API; it shows them itself
const permission = () => {
  const app = native();
  if (app) return app.canNotify() ? 'granted' : 'default';
  return typeof window.Notification === 'undefined' ? 'unsupported' : window.Notification.permission;
};
// the chat or terminal you are looking at right now, if any
const watched = (term) => (!document.hidden && document.hasFocus() ? term : '');
// a server notice (it has a url) brings its own headline
const headline = (n) => n.url ? n.title : `${n.agent} ${n.label || n.session} ${n.kind === 'blocked' ? 'needs you' : 'finished'}`;
export const wantsHiddenUpdates = () => { try { return localStorage.getItem('homebot-notify') !== 'off' && permission() === 'granted'; } catch { return false; } };

// a short two-tone sound, no audio file
let audio = null;
function beep(kind) {
  try {
    audio ||= new AudioContext();
    const t = audio.currentTime, gain = audio.createGain(); gain.connect(audio.destination);
    gain.gain.setValueAtTime(0.0001, t); gain.gain.exponentialRampToValueAtTime(0.12, t + 0.02); gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    (kind === 'blocked' ? [880, 660] : [660, 880]).forEach((f, i) => {
      const o = audio.createOscillator(); o.frequency.value = f; o.connect(gain); o.start(t + i * 0.14); o.stop(t + i * 0.14 + 0.12);
    });
  } catch {}
}

async function tellSystem(n, open) {
  if (permission() !== 'granted' || (!document.hidden && document.hasFocus())) return;
  const app = native();
  if (app) {
    // its own link, so tapping the notification opens it
    const title = n.url ? n.title : appHeadline(n);
    const url = new URL(n.url || (n.chat ? `/?s=${encodeURIComponent(n.key)}` : `/?term=${encodeURIComponent(n.session)}`), location.href).href;
    if (app.notifyAs) return app.notifyAs(channelOf(n), title, n.line.slice(0, 140), n.key, url); // since 1.3.3
    try { return app.notify(title, n.line.slice(0, 140), n.key, url); } catch { return app.notify(title, n.line.slice(0, 140), n.key); } // an app before 1.3.1 has only the 3-argument form
  }
  const options = { body: n.line.slice(0, 140), tag: n.key, data: { key: n.key, session: n.session, url: n.url } };
  const worker = await navigator.serviceWorker?.getRegistration().catch(() => null);
  if (worker) return worker.showNotification(headline(n), options).catch(() => {});
  try {
    const note = new window.Notification(headline(n), options);
    note.onclick = () => { window.focus(); note.close(); open(n); };
  } catch {}
}

export function useAgents({ sessions, chats, loaded, news, term, onOpen }) {
  const agents = useMemo(() => [...listAgents(sessions), ...agentsOf(chats)], [sessions, chats]);
  const [on, setOn] = useState(true);
  const [off, setOff] = useState([]); // the kinds turned off
  const [asked, setAsked] = useState('unsupported');
  const [notices, setNotices] = useState([]);
  const seen = useRef(null);
  const looked = useRef(false); // read the service's notices since this page opened
  const latest = useRef({});
  latest.current = { agents, term, on, off, onOpen };
  const dismiss = useCallback((id) => setNotices((old) => old.filter((n) => n.id !== id)), []);
  const allow = useCallback(async () => {
    const app = native();
    if (app) app.askNotify(); // the answer arrives as a homebot-permission event
    else if (permission() === 'default') await window.Notification.requestPermission();
    setAsked(permission());
  }, []);
  const toggle = () => {
    setOn(!on);
    try { localStorage.setItem('homebot-notify', on ? 'off' : 'on'); } catch {}
    if (on) setNotices([]); else allow();
  };
  const toggleKind = (kind) => {
    const next = off.includes(kind) ? off.filter((k) => k !== kind) : [...off, kind];
    setOff(next);
    try { localStorage.setItem('homebot-notify-off', next.join()); } catch {}
    setNotices((old) => old.filter((n) => wanted({ on, off: next }, n)));
  };

  useEffect(() => {
    try {
      const stored = localStorage.getItem('homebot-notify'), app = native();
      // in the Android app they are on by default: ask for the permission once, on first load
      if (app && stored === null) { localStorage.setItem('homebot-notify', 'on'); app.askNotify(); }
      // a browser's in-page notices stay on unless turned off; its system ones wait for the permission (the opt-in)
      setOn(app ? notifyOn({ inApp: true, stored }) : stored !== 'off');
      setOff((localStorage.getItem('homebot-notify-off') || '').split(',').filter(Boolean));
    } catch {}
    setAsked(permission());
    // a tapped system notification
    const tapped = (e) => {
      if (e.data?.homebot !== 'open') return;
      const agent = e.data.url ? e.data : latest.current.agents.find((a) => a.key === e.data.key);
      if (agent) latest.current.onOpen(agent);
    };
    const answered = () => setAsked(permission());
    window.addEventListener('homebot-permission', answered);
    navigator.serviceWorker?.addEventListener('message', tapped);
    return () => { window.removeEventListener('homebot-permission', answered); navigator.serviceWorker?.removeEventListener('message', tapped); };
  }, []);
  // the Android app looks for notices itself while the page is closed or asleep (since 1.4.0): it needs this device's choices
  useEffect(() => {
    try { native()?.watch?.(notifyOn({ inApp: true, stored: localStorage.getItem('homebot-notify') }), localStorage.getItem('homebot-notify-off') || ''); } catch {}
  }, [on, off]);
  useEffect(() => { if (asked === 'granted' && !native()) navigator.serviceWorker?.register('/sw.js').catch(() => {}); }, [asked]);

  useEffect(() => {
    if (!loaded) return;
    const step = agentNews(seen.current, agents.filter((a) => !/^[stp]_/.test(a.key))); // chats and tickets come as the service's notices, below
    seen.current = step.seen;
    const watching = watched(latest.current.term);
    const fresh = step.news.filter((n) => n.session !== watching && wanted(latest.current, n)).map((n) => ({ ...n, id: `${n.key}:${n.kind}:${n.since}` }));
    fresh.forEach((n) => tellSystem(n, latest.current.onOpen));
    if (fresh.length) beep(fresh.some((n) => n.kind === 'blocked') ? 'blocked' : 'done');
    // drop what is out of date: answered questions, closed agents, and whatever you are now looking at
    setNotices((old) => [...old.filter((o) => !fresh.some((n) => n.key === o.key)), ...fresh].filter((n) => current(n, agents, watching)).slice(-3));
  }, [agents, loaded]);

  // what the service has to say; news: its notices, null until the first answer
  useEffect(() => {
    if (!news) return;
    let step;
    try {
      const last = localStorage.getItem('homebot-notice');
      step = unshown(last === null ? null : Number(last), news);
      localStorage.setItem('homebot-notice', step.last);
      const shown = native()?.noticed?.(step.last); // the newest one the app has posted by itself; from now on it skips these
      if (shown) step.fresh = step.fresh.filter((n) => n.id > shown);
    } catch { return; }
    const first = !looked.current;
    looked.current = true;
    const { agents, term } = latest.current;
    // how a chat already was when the page opened is not news: its row shows it
    const fresh = step.fresh.filter((n) => wanted(latest.current, n) && !(first && n.session)).map((n) => ({ ...n, key: tagOf(n), line: n.text }))
      .filter((n) => current(n, agents, watched(term)));
    if (!fresh.length) return;
    fresh.forEach((n) => tellSystem(n, latest.current.onOpen));
    beep(fresh.some((n) => n.kind === 'blocked') ? 'blocked' : 'done');
    setNotices((old) => [...old.filter((o) => !fresh.some((n) => n.key === o.key)), ...fresh].slice(-3));
  }, [news]);
  useEffect(() => { setNotices((old) => old.filter((n) => !n.session || n.session !== term)); }, [term]);

  const waiting = agents.filter((a) => a.state === 'blocked').length;
  useEffect(() => { document.title = waiting ? `(${waiting}) Homebot Library` : 'Homebot Library'; }, [waiting]);

  return { agents, waiting, notices, dismiss, on, toggle, off, toggleKind, canAllow: on && asked === 'default', allow };
}

// one switch per kind, in the phone's Settings and the desktop's; notify: useAgents' on, off, toggleKind
export function KindSwitches({ notify }) {
  return KINDS.map(([kind, label]) => <label key={kind} className="flex items-center gap-3 text-sm"><span className="flex-1">{label}</span>
    <Switch checked={!notify.off.includes(kind)} disabled={!notify.on} onCheckedChange={() => notify.toggleKind(kind)} aria-label={label}/></label>);
}

function Notice({ notice, onOpen, onDismiss }) {
  useEffect(() => {
    if (notice.kind === 'blocked') return; // stays until answered or dismissed
    const timer = setTimeout(() => onDismiss(notice.id), 10000);
    return () => clearTimeout(timer);
  }, [notice.id, notice.kind, onDismiss]);
  return <Alert className={`notice pointer-events-auto flex items-center gap-3 bg-popover shadow-lg ${notice.kind === 'blocked' ? 'border-warning' : ''}`}>
    <StatusDot state={{ blocked: 'asking', failed: 'failed' }[notice.kind] || 'finished'}/>
    <div className="min-w-0 flex-1"><AlertTitle className="truncate">{headline(notice)}</AlertTitle>{notice.line && <AlertDescription className="truncate">{notice.line}</AlertDescription>}</div>
    <Button size="sm" onClick={() => { onDismiss(notice.id); onOpen(notice); }}>Open</Button>
    <Button variant="ghost" size="icon-sm" onClick={() => onDismiss(notice.id)} aria-label="Dismiss"><X/></Button>
  </Alert>;
}

export function Notices({ notices, onOpen, onDismiss }) {
  return <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 max-sm:top-24 max-sm:bottom-auto" role="status" aria-live="polite">{notices.map((n) => <Notice key={n.id} notice={n} onOpen={onOpen} onDismiss={onDismiss}/>)}</div>;
}
