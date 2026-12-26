// One xterm connected to one session through its own tmux view. Plain DOM: React only provides the element.
// The input, selection and scrolling behaviour comes from tmuxlab (public/js/term.js).
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { tmux, wsUrl, W } from './api.js';
import { scrollQueue, touchScroll, softKeyboard } from './gestures.js';
import { applyMods, pasteText } from './keys.js';

// the look's terminal colours, from the --term-* variables of app/globals.css
const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
function colours() {
  const css = getComputedStyle(document.documentElement), v = (name) => css.getPropertyValue(`--term-${name}`).trim();
  const theme = { background: v('background'), foreground: v('foreground'), cursor: v('cursor'), cursorAccent: v('background'), selectionBackground: v('selection') };
  for (const c of ANSI) { theme[c] = v(c); theme[`bright${c[0].toUpperCase()}${c.slice(1)}`] = v(`bright-${c}`); }
  // programs that pick their own 256 or true colours may assume a dark screen: Graphite's can be light
  return { theme, minimumContrastRatio: document.documentElement.dataset.look ? 4.5 : 1 };
}

let lastCopy = '', lastCopyAt = 0;

export function createTerminal(host, { session, window: startWindow, focus = true, fontSize, getWindow, onState, onView, onScrollback, onMods, onGone, refresh, toast }) {
  const root = document.createElement('div');
  root.className = 'term-root';
  host.append(root);
  const el = document.createElement('div');
  el.className = 'term-xt';
  root.append(el);

  const term = new Terminal({ rightClickSelectsWord: false, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize, lineHeight: 1.35,
    cursorBlink: true, cursorStyle: 'bar', cursorWidth: 2, letterSpacing: 0.2, allowProposedApi: true, scrollback: 0, ...colours() }); // tmux owns history
  const fitter = new FitAddon();
  term.loadAddon(fitter);
  term.loadAddon(new WebLinksAddon((e, uri) => window.open(uri, '_blank', 'noopener')));
  term.open(el);
  // another look, or light and dark: the open terminal changes, on the same connection
  const recolour = new MutationObserver(() => Object.assign(term.options, colours()));
  recolour.observe(document.documentElement, { attributeFilter: ['class', 'data-look'] });

  let ws = null, retry = 0, timer = null, disposed = false, back = null, history = false;
  const fit = () => { if (el.offsetWidth) try { fitter.fit(); } catch {} };
  const send = (d) => { if (ws?.readyState === 1) ws.send(d); };
  const ctl = (o) => send('\x00' + JSON.stringify(o));
  const setHistory = (on) => { history = on; onScrollback(on); };
  const cancelScroll = () => {
    const w = getWindow(); if (!w) return Promise.resolve();
    return tmux(`${W(session, w.index)}/scroll`, { method: 'POST', body: { dir: 'cancel' } }).catch(() => {})
      .finally(() => { w.inMode = false; setHistory(false); });
  };
  // typing while scrolled back returns to the bottom first, so the keys reach the program (tmux copy mode would eat them)
  const input = (d) => {
    if ((history || getWindow()?.inMode) && !back) back = cancelScroll();
    if (back) { const b = back; b.then(() => { if (back === b) back = null; send(d); }); return; }
    send(d);
  };
  const paste = (t) => input(pasteText(t));
  // typed keys, from either keyboard or the key bar, take a latched Ctrl/Alt
  const mods = { ctrl: false, alt: false };
  const type = (d) => { const latched = mods.ctrl || mods.alt; input(applyMods(d, mods)); if (latched) onMods({ ...mods }); };

  function copy(t) {
    if (!t || (t === lastCopy && Date.now() - lastCopyAt < 1000)) return;
    lastCopy = t; lastCopyAt = Date.now();
    navigator.clipboard.writeText(t).then(() => toast(`Copied ${t.length > 40 ? `${t.length} characters` : `“${t.trim()}”`}`),
      () => toast('The browser blocked copying'));
  }
  const pasteClipboard = () => (navigator.clipboard?.readText
    ? navigator.clipboard.readText().then((t) => { if (t) { paste(t); term.focus(); } }, () => toast('The browser blocked reading the clipboard: press Ctrl+V instead'))
    : toast('Press Ctrl+V to paste'));

  term.onData(type);
  // tmux (and apps) copy by sending OSC 52 to the terminal: put that text on the device clipboard
  term.parser.registerOscHandler(52, (d) => {
    const b = d.slice(d.indexOf(';') + 1);
    if (b && b !== '?') try { copy(new TextDecoder().decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)))); } catch {}
    return true;
  });
  term.onResize(({ cols, rows }) => ctl({ t: 'resize', cols, rows }));

  const scroll = scrollQueue(async (lines) => {
    const w = getWindow(); if (!w) return;
    const r = await tmux(`${W(session, w.index)}/scroll`, { method: 'POST', body: { dir: lines < 0 ? 'up' : 'down', lines: Math.abs(lines) } }).catch(() => ({}));
    if (r.mode === 'copy' && lines < 0) { w.inMode = true; setHistory(true); }
    refresh();
  });
  // the wheel always goes through the server, which scrolls tmux history or, for an app that takes the mouse, sends it
  // the wheel; never through tmux's own mouse handling, which turns it into arrow keys in some apps
  term.attachCustomWheelEventHandler((e) => { scroll(e.deltaY < 0 ? -3 : 3); return false; });

  // a mouse selection in the terminal itself (Shift+drag when the program uses the mouse) copies on release
  root.addEventListener('mouseup', () => { if (term.hasSelection()) copy(term.getSelection()); });
  term.attachCustomKeyEventHandler((e) => !(e.type === 'keydown' && e.ctrlKey && !e.altKey && !e.metaKey && e.code === 'KeyV'));
  // the left button always selects text, even when the program (tmux, Claude Code) uses the mouse: xterm does that for
  // Shift+drag, so restart the press with Shift held. Alt+click still reaches the program.
  el.addEventListener('mousedown', (e) => {
    if (!e.isTrusted || e.altKey || e.shiftKey || term.modes.mouseTrackingMode === 'none') return;
    if (e.button === 2) { e.stopImmediatePropagation(); e.preventDefault(); return; } // right button pastes, not a program click
    if (e.button !== 0) return;
    // a plain click reaches the program (Claude Code's menus take clicks); only a drag becomes a text selection
    e.stopImmediatePropagation(); e.preventDefault();
    const t = e.target, x0 = e.clientX, y0 = e.clientY; let moved = false;
    const mk = (type, ev, shiftKey) => new MouseEvent(type, { bubbles: true, cancelable: true, view: window, detail: ev.detail, screenX: ev.screenX, screenY: ev.screenY,
      clientX: ev.clientX, clientY: ev.clientY, button: 0, buttons: type === 'mouseup' ? 0 : 1, shiftKey });
    const move = (m) => {
      if (Math.hypot(m.clientX - x0, m.clientY - y0) < 4) return;
      moved = true; document.removeEventListener('mousemove', move, true);
      term.clearSelection(); // or Shift would extend the old selection
      t.dispatchEvent(mk('mousedown', e, true));
    };
    const up = (u) => {
      document.removeEventListener('mousemove', move, true); document.removeEventListener('mouseup', up, true);
      if (moved) return;
      u.stopImmediatePropagation();
      t.dispatchEvent(mk('mousedown', e, false)); t.dispatchEvent(mk('mouseup', u, false));
    };
    document.addEventListener('mousemove', move, true); document.addEventListener('mouseup', up, true);
  }, true);
  // Ctrl+V and the browser's menu would reach xterm's own paste, which removes nothing
  el.addEventListener('paste', (e) => { e.preventDefault(); e.stopPropagation(); paste(e.clipboardData?.getData('text/plain') || ''); }, true);
  el.addEventListener('contextmenu', (e) => {
    if (matchMedia('(pointer: coarse)').matches || e.altKey || !navigator.clipboard?.readText) return; // phones keep their own menu
    e.preventDefault(); e.stopPropagation(); pasteClipboard();
  }, true);

  const phone = { term, scroll, input, paste, copy, pasteClipboard, fit };
  touchScroll(root, phone);
  if (matchMedia('(pointer: coarse)').matches) softKeyboard(root, type);

  function connect() {
    clearTimeout(timer);
    if (ws) { ws.onclose = null; ws.close(); }
    const w = getWindow()?.index ?? startWindow; // the old view is gone after a disconnect, so remember the window
    onState('wait');
    const socket = ws = new WebSocket(wsUrl(location, { s: session, cols: term.cols, rows: term.rows, ...(w != null ? { w } : {}) }));
    socket.onopen = () => { retry = 0; onState('ok'); ctl({ t: 'resize', cols: term.cols, rows: term.rows }); };
    socket.onmessage = (e) => {
      if (typeof e.data === 'string' && e.data.startsWith('\x00TL')) {
        const m = JSON.parse(e.data.slice(3));
        if (m.t === 'view') { onView(m.name); term.reset(); setTimeout(refresh, 150); }
        return;
      }
      term.write(e.data);
    };
    socket.onclose = async (e) => {
      if (ws !== socket || disposed) return;
      onState('', retry);
      // this also notices an expired sign-in: a 401 here reloads to the sign-in screen
      const list = await tmux('/api/sessions').catch(() => null);
      if (ws !== socket || disposed) return;
      const ended = e.code === 4404 || e.code >= 4000; // tmux attach ended: the session is gone or we were detached
      if (ended && list && !list.some((s) => s.name === session)) return onGone();
      timer = setTimeout(connect, Math.min(10000, 500 * 2 ** retry++));
    };
  }

  // a phone waking or the network returning: don't sit out the backoff
  const wake = () => { if (!document.hidden && ws && ws.readyState > 1) { retry = 0; connect(); } };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);

  const resize = new ResizeObserver(fit);
  resize.observe(host);
  fit();
  connect();
  if (focus) term.focus();

  return {
    term, send: input, paste, fit, key: type, pasteClipboard,
    toggleMod: (name) => { mods[name] = !mods[name]; onMods({ ...mods }); },
    focus: () => term.focus(),
    reconnect: () => { retry = 0; connect(); },
    exitHistory: cancelScroll,
    dispose() {
      disposed = true; clearTimeout(timer); resize.disconnect(); recolour.disconnect(); phone.stop?.();
      document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', wake);
      if (ws) { ws.onclose = null; ws.close(); }
      term.dispose(); root.remove();
    },
  };
}
