// A unified diff as files with numbered lines, so a line can be pointed at and commented on.
export function parseDiff(text) {
  const files = [];
  let file = null, o = 0, n = 0;
  for (const raw of String(text || '').split('\n')) {
    const head = raw.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (head) { file = { name: head[2], lines: [], add: 0, del: 0, fresh: false }; files.push(file); continue; }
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
