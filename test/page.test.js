import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pagePolicy, selfContained } from '../agents/page.js';

async function site() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'page-'));
  const put = async (name, text) => { await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true }); await fs.writeFile(path.join(root, name), text); };
  await put('secret.js', 'outside');
  await put('site/css/a.css', 'body { background: url("../img/dot.png") }');
  await put('site/img/dot.png', 'PNG');
  await put('site/app.js', 'run()');
  await put('site/.env', 'KEY=1');
  await put('site/notes.txt', 'private');
  await fs.symlink(path.join(root, 'secret.js'), path.join(root, 'site/link.js'));
  return path.join(root, 'site');
}
const data = (type, text) => `data:${type};base64,${Buffer.from(text).toString('base64')}`;

test('files beside a page travel with it, with their own images', async () => {
  const folder = await site();
  const html = await selfContained('<link rel="stylesheet" href="css/a.css"><script defer src="./app.js?v=2"></script><img alt="x" src=\'img/dot.png\'><style>i{background:url(img/dot.png)}</style>', folder);
  const css = `body { background: url("${data('image/png', 'PNG')}") }`;
  assert.ok(html.includes(`href="${data('text/css', css)}"`), html);
  assert.ok(html.includes(`<script defer src="${data('text/javascript', 'run()')}">`));
  assert.ok(html.includes(`src="${data('image/png', 'PNG')}"`));
  assert.ok(html.includes(`i{background:url("${data('image/png', 'PNG')}")}`));
});

test('nothing outside the page’s folder, hidden, of another kind or elsewhere is taken in', async () => {
  const folder = await site();
  const html = ['<script src="../secret.js"></script>', '<script src="link.js"></script>', '<script src=".env"></script>', '<img src="notes.txt">',
    '<img src="https://example.com/a.png">', '<img src="/etc/a.png">', '<img src="missing.png">', '<a href="app.js">code</a>'].join('');
  assert.equal(await selfContained(html, folder), html);
});

test('the page may run scripts but reaches nothing outside unless you allow it', () => {
  assert.match(pagePolicy(false), /^sandbox allow-scripts;/);
  assert.doesNotMatch(pagePolicy(false), /https:|allow-same-origin|connect-src/);
  assert.match(pagePolicy(true), /script-src[^;]*https:/);
  assert.doesNotMatch(pagePolicy(true), /allow-same-origin/);
});

test('stylesheets that take each other in stop, and only so deep', async () => {
  const folder = await site();
  await fs.writeFile(path.join(folder, 'self.css'), 'a{b:url(self.css)}');
  await fs.writeFile(path.join(folder, 'one.css'), 'a{b:url(two.css) url(two.css)}');
  await fs.writeFile(path.join(folder, 'two.css'), 'a{b:url(one.css) url(one.css)}');
  const html = await selfContained('<link rel="stylesheet" href="self.css"><link rel="stylesheet" href="one.css">', folder);
  assert.ok(html.includes(data('text/css', 'a{b:url(self.css)}')), html);
  assert.ok(html.length < 2000);
});

test('long awkward input is handled quickly', { timeout: 10_000 }, async () => {
  const folder = await site();
  const started = Date.now();
  for (const text of [`<style>url(${' '.repeat(200_000)}</style>`, `<style>${'url("'.repeat(100_000)}</style>`, `<style>${'url('.repeat(100_000)}</style>`,
    '<img '.repeat(200_000), '<style>'.repeat(200_000), '<style '.repeat(200_000)]) await selfContained(text, folder);
  assert.ok(Date.now() - started < 3000);
});
