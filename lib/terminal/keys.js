// The extra keys phones lack, in tmuxlab's order. [label, what it does, accessible name, repeats when held]
export const KEYS = [
  ['Esc', '\x1b'], ['Tab', '\t'], ['⇧Tab', '\x1b[Z', 'Shift Tab'], ['Ctrl', 'ctrl'], ['Alt', 'alt'], null,
  ['←', '\x1b[D', 'Left', true], ['↓', '\x1b[B', 'Down', true], ['↑', '\x1b[A', 'Up', true], ['→', '\x1b[C', 'Right', true], ['⏎', '\r', 'Enter'], null,
  ['Paste', 'paste'], ['^C', '\x03'], ['^D', '\x04'], ['^Z', '\x1a'], ['^R', '\x12'], ['^L', '\x0c'], ['^B', '\x02'], null,
  ['|', '|'], ['~', '~'], ['/', '/'], ['-', '-'], ['_', '_'], [':', ':'], ['`', '`'], ['Home', '\x1b[H'], ['End', '\x1b[F'], ['PgUp', '\x1b[5~'], ['PgDn', '\x1b[6~'],
];

// Applies a latched Ctrl/Alt to what is being typed, then releases both.
export function applyMods(d, mods) {
  if (mods.ctrl && d.length === 1) {
    const c = d.toUpperCase().charCodeAt(0);
    if (c >= 64 && c <= 95) d = String.fromCharCode(c & 0x1f);
    else if (d === ' ') d = '\x00';
  }
  if (mods.alt) d = '\x1b' + d;
  mods.ctrl = mods.alt = false;
  return d;
}

// Pasted text only types: no control characters (an end-of-paste marker would let the rest run), and every line break
// is Enter, inside a bracket so that the shell waits for your own.
export function pasteText(text) {
  const t = String(text).replace(/\r\n?|\n/g, '\r').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '');
  return t.includes('\r') ? `\x1b[200~${t}\x1b[201~` : t;
}
