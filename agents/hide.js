// The one place that hides secret values in text on its way out: logs, errors, notices, pipeline output, tool results.
import { SECRETS } from './branch-check.js';

export const HIDDEN = '•••';

// secrets first, then any cut, so no half of one is left; also as they look inside JSON and in an address
export function hider(secrets) {
  const forms = [...new Set(secrets.filter((v) => typeof v === 'string' && v.length >= 4)
    .flatMap((v) => [v, ...v.split(/\r?\n/).filter((l) => l.length >= 8), JSON.stringify(v).slice(1, -1), encodeURIComponent(v.toWellFormed())]))].sort((a, b) => b.length - a.length);
  return (s) => forms.reduce((t, v) => t.replaceAll(v, HIDDEN), s);
}

// what looks like a key whoever's it is (a private key is several lines: pipeline-run.js hides it whole)
const PATTERNS = SECRETS.filter(([what]) => what !== 'a private key').map(([, re]) => new RegExp(re.source, 'g'));
export const hidePatterns = (text, mark = HIDDEN) => PATTERNS.reduce((t, re) => t.replace(re, mark), text);

// every value this process has been handed from the secret store (secrets.js)
const known = new Set();
let knownHider = hider([]);
export function remember(value) {
  // Everyone's text is searched for these, whoever's the value is: a short or everyday one would rewrite other people's.
  const plain = String(value).trim();
  if (plain.length < 8 || /^[a-z\s]{0,15}$/i.test(plain)) return;
  if (!known.has(value)) { known.add(value); knownHider = hider([...known]); }
}
// for what an agent reads and may write back, such as code: only values we know, never a guess by its look
export const hideKnown = (text) => knownHider(String(text));
export const hide = (text) => hidePatterns(hideKnown(text));
