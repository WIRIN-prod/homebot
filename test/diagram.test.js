import test from 'node:test';
import assert from 'node:assert/strict';
import { OUTSIDE, svgOutside } from '../lib/diagram.js';

// a stand-in for a parsed document: enough of the DOM for the check
const el = (localName, attrs = {}, textContent = '') => ({ localName, textContent, attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })) });
const doc = (...els) => ({ querySelectorAll: () => els });

test('a drawn diagram that would load or run anything is refused', () => {
  const plain = [el('svg', { viewBox: '0 0 10 10' }), el('style', {}, '#m .node rect{fill:#eee;font-family:"trebuchet ms",verdana}'), el('path', { 'marker-end': 'url(#arrow)' }), el('use', { href: '#a' })];
  assert.equal(svgOutside(doc(...plain)), '');
  for (const bad of [el('image', { href: 'x.png' }), el('img'), el('script'), el('rect', { onclick: 'x()' }), el('a', { href: 'https://x.invalid' }),
    el('a', { 'xlink:href': 'javascript:x' }), el('rect', { fill: 'url(https://x.invalid/f.svg)' }), el('rect', { style: 'fill:url( "//x.invalid/f.svg")' }),
    el('style', {}, '@import "x.css";'), el('style', {}, '@font-face{src:local(x)}'), el('style', {}, 'text{font-family:\\78}'), el('rect', { style: 'fill:\\75rl(x)' })]) {
    assert.ok(svgOutside(doc(...plain, bad)), JSON.stringify(bad));
  }
});

test('the source check refuses escapes and settings, not ordinary labels', () => {
  for (const ok of ['flowchart TD\n  A[Click here, see the docs] --> B', 'flowchart TD\n  A[the href attribute] --> B["a // comment"]', 'sequenceDiagram\n  A->>B: hi']) assert.ok(!OUTSIDE.test(ok), ok);
  for (const bad of ['flowchart TD\n  A@{ img: "x.png" }', "flowchart TD\n  A@{ 'img': x }", 'flowchart TD\n  A@{ "i\\x6dg": "x" }', '---\nconfig:\n  theme: dark\n---\nflowchart TD\n  A',
    'flowchart TD\n  A\n  style A fill:\\75rl(x)', 'flowchart TD\n  A\n  click A cb', '%%{init: {}}%%\nflowchart TD\n  A', 'flowchart TD\n  A[http://x]']) assert.ok(OUTSIDE.test(bad), bad);
});
