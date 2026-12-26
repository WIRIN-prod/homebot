// git puts a name with a quote, backslash, tab or line break in quotes, escaped as in C
const unquote = (s) => (s.startsWith('"') ? s.slice(1, -1).replace(/\\([0-7]{1,3}|.)/g, (_, c) => (/^[0-7]/.test(c)
  ? String.fromCharCode(parseInt(c, 8)) : { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' }[c] ?? c)) : s);
const HEAD = /^diff --git ("(?:[^"\\]|\\.)*"|a\/.+?) ("(?:[^"\\]|\\.)*"|b\/.+)$/;
// the name a header speaks of; a header not understood still starts its own file
function headName(raw) {
  const same = raw.match(/^diff --git a\/(.+) b\/\1$/); // a name may itself hold " b/"
  if (same) return same[1];
  const m = raw.match(HEAD);
  return m ? unquote(m[2]).replace(/^b\//, '') : raw.slice('diff --git '.length);
}

// A unified diff as files with numbered lines, so a line can be pointed at and commented on.
export function parseDiff(text) {
  const files = [];
  let file = null, o = 0, n = 0;
  for (const raw of String(text || '').split('\n')) {
    if (raw.startsWith('diff --git ')) { file = { name: headName(raw), lines: [], add: 0, del: 0, fresh: false }; files.push(file); continue; }
    if (!file) continue;
    const hunk = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (hunk) { o = Number(hunk[1]); n = Number(hunk[2]); file.lines.push({ k: 'hunk', text: raw }); continue; }
    if (raw.startsWith('new file mode')) { file.fresh = true; continue; }
    if (!file.lines.length) continue; // index, ---, +++ and the like, before the first hunk
    if (raw.startsWith('+')) { file.add++; file.lines.push({ k: 'add', text: raw.slice(1), n: n++ }); }
    else if (raw.startsWith('-')) { file.del++; file.lines.push({ k: 'del', text: raw.slice(1), o: o++ }); }
    else if (raw.startsWith(' ')) file.lines.push({ k: 'ctx', text: raw.slice(1), n: n++, o: o++ });
  }
  return files;
}

// what goes into the message box: where, the line itself, and what you said about it
export const commentsText = (comments) => comments.map((c) => `In ${c.file} ${c.k === 'del' ? `(removed, line ${c.line})` : `line ${c.line}`}: \`${c.code.trim().slice(0, 120)}\`\n${c.text.trim()}`).join('\n\n');

// a ticket's Continue note takes this much (agents/tasks.js); comments are added under what is typed, never cut
export const NOTE_MAX = 4000;
export const addNote = (note, text) => [note.trim(), text].filter(Boolean).join('\n\n');
