// A chat's first words as its title: cut between words, and it says so.
export function cut(text, max = 60) {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= max) return line;
  const part = line.slice(0, max - 1), at = part.lastIndexOf(' ');
  return `${(at > max / 2 && line[max - 1] !== ' ' ? part.slice(0, at) : part).replace(/[\s,;:.\u2013\u2014-]+$/, '')}…`;
}
// the names in a list that start like another one: cut to one line they would look the same
export function alike(names) {
  const starts = names.map((n) => n.slice(0, 20));
  return new Set(names.filter((n, i) => n.length > 20 && starts.some((s, j) => j !== i && s === starts[i])));
}
