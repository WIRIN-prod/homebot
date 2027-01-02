// The Graphite look's text and control edges against WCAG AA. LOOK_TABLE=1 prints every ratio.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
const block = (selector) => Object.fromEntries([...css.split(`\n${selector} {`)[1].split('\n}')[0].matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const lum = (hex) => {
  assert.match(hex, /^#[0-9a-f]{6}$/i, `not a solid colour: ${hex}`);
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
};
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

const SURFACES = ['background', 'card', 'popover', 'muted', 'sidebar', 'bubble'];
const on = (fg, bgs, min = 4.5) => bgs.map((bg) => [fg, bg, min]);
const ANSI = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].flatMap((c) => [c, `bright-${c}`]);
const pairs = (dark) => [
  ...['foreground', 'muted-foreground', 'primary', 'sidebar-primary', 'destructive', 'success', 'warning', 'link', 'claude', 'codex', 'opencode', 'shell'].flatMap((fg) => on(fg, [...SURFACES, 'accent'])),
  ...on('muted-foreground', ['sidebar-accent']),
  ...['card', 'popover', 'primary', 'secondary', 'accent', 'sidebar', 'sidebar-primary', 'sidebar-accent'].map((s) => [`${s}-foreground`, s, 4.5]),
  ...['comment', 'keyword', 'control', 'string', 'number', 'function', 'type', 'variable'].flatMap((s) => on(`syn-${s}`, ['background', 'sidebar'])),
  ...['input', 'ring'].flatMap((edge) => on(edge, ['background', 'card', 'popover', 'sidebar'], 3)),
  ...['foreground', 'cursor', ...ANSI, 'bright-black', ...(dark ? [] : ['black'])].flatMap((c) => on(`term-${c}`, ['term-background'])), // black on a dark terminal is a background
  ['term-foreground', 'term-selection', 4.5],
];

for (const [name, selector, dark] of [['light', ':root[data-look="graphite"]', false], ['dark', ':root[data-look="graphite"].dark', true]]) {
  test(`the ${name} Graphite look is readable`, () => {
    const v = block(selector);
    const measured = pairs(dark).map(([fg, bg, min]) => ({ fg, bg, min, got: ratio(v[fg], v[bg]) }));
    if (process.env.LOOK_TABLE) console.log(`TABLE ${name} ${JSON.stringify(measured)}`);
    if (dark) { // fields are filled with --input at 30% (components/ui/input.jsx); their placeholder sits on that
      const fill = `#${[1, 3, 5].map((i) => Math.round(0.3 * parseInt(v.input.slice(i, i + 2), 16) + 0.7 * parseInt(v.card.slice(i, i + 2), 16)).toString(16).padStart(2, '0')).join('')}`;
      assert.ok(ratio(v['muted-foreground'], fill) >= 4.5, `placeholder on a filled field: ${ratio(v['muted-foreground'], fill).toFixed(2)}`);
    }
    assert.deepEqual(measured.filter((m) => m.got < m.min).map((m) => `${m.fg} on ${m.bg}: ${m.got.toFixed(2)} < ${m.min}`), []);
  });
}

test('Graphite sets every colour the VS Code look has', () => {
  const sizes = ['row', 'tabs', 'status', 'radius']; // not colours
  for (const [ours, theirs] of [[':root[data-look="graphite"]', ':root'], [':root[data-look="graphite"].dark', ':root.dark']]) {
    const want = Object.keys(block(theirs)).filter((n) => !sizes.includes(n));
    assert.ok(want.includes('background'), theirs);
    assert.deepEqual(want.filter((n) => !(n in block(ours))), [], theirs);
  }
});

for (const dark of [false, true]) {
  test(`Obsidian ${dark ? 'dark' : 'light'} preserves readable surface and focus contrast`, () => {
    const theme = ':root[data-look="obsidian"]';
    const colors = { ...block(':root'), ...(!dark && block(theme + ':not(.dark)')), ...(dark && block(':root.dark')), ...block(theme), ...(dark && block(theme + '.dark')) };
    const resolve = key => colors[key].replace(/^var\(--([\w-]+)\)$/, (_, token) => colors[token]);
    const failures = [];
    for (const [fg, bg, min] of pairs(dark).filter(([key]) => !key.startsWith('term-'))) {
      const measured = ratio(resolve(fg), resolve(bg));
      if (measured < min) failures.push(`${fg} on ${bg}: ${measured.toFixed(2)}`);
    }
    assert.deepEqual(failures, []);
  });
}
