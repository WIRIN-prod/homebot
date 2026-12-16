// The UI tools the model fills with data: their schemas, limits and image paths.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TOOLS_UI, check, checkAnswer, imagePaths } from '../ui-tools.js';
import { UI_SAMPLES } from '../fake.js';
import { claudeProvider } from '../claude.js';
import { codexItem } from '../codex.js';
import { createHub } from '../hub.js';
import { fakeProvider } from '../fake.js';
import { createServer } from '../server.js';
import { createWorkspace } from '../workspace.js';

const NAMES = ['show_image', 'show_diagram', 'show_table', 'show_chart', 'show_card', 'ask_choice', 'ask_confirm', 'ask_form'];
const fails = (r, word) => { assert.ok(r.error, `expected an error, got ${JSON.stringify(r)}`); if (word) assert.match(r.error, new RegExp(word)); };

test('the eight tools exist with an object schema', () => {
  assert.deepEqual(TOOLS_UI.map((t) => t.name), NAMES);
  for (const t of TOOLS_UI) { assert.equal(t.inputSchema.type, 'object'); assert.ok(t.description.length < 300); assert.equal(t.inputSchema.$schema, undefined); }
});

test('every sample passes', () => {
  for (const name of NAMES) { const r = check(name, UI_SAMPLES[name]); assert.ok(r.data, `${name}: ${r.error}`); }
});

test('limits are enforced and named', () => {
  fails(check('show_table', { columns: ['a'], rows: Array.from({ length: 51 }, () => ['x']) }), '50');
  fails(check('show_table', { columns: Array(11).fill('c'), rows: [] }), '10');
  fails(check('show_chart', { type: 'bar', labels: ['a'], series: Array.from({ length: 7 }, (_, i) => ({ name: `s${i}`, values: [1] })) }), '6');
  fails(check('show_chart', { type: 'bar', labels: [], series: [{ name: 's', values: Array(51).fill(1) }] }), '50');
  fails(check('show_chart', { type: 'radar', labels: [], series: [{ name: 's', values: [1] }] }));
  fails(check('show_diagram', { source: 'x'.repeat(20_001) }), '20000');
  fails(check('show_card', { title: 'x'.repeat(4001) }), '4000');
  fails(check('show_image', { images: Array(13).fill({ src: 'a.png' }) }), '12');
  fails(check('ask_choice', { question: 'q', options: ['a'] }), '2');
  fails(check('ask_choice', { question: 'q', options: Array(9).fill('a') }), '8');
  fails(check('ask_form', { fields: Array.from({ length: 7 }, (_, i) => ({ name: `f${i}`, label: 'L', type: 'text' })) }), '6');
  fails(check('ask_form', { fields: [{ name: 'f', label: 'L', type: 'date' }] }));
  fails(check('show_nothing', {}));
  fails(check('show_table', null));
});

test('keys a tool does not have are refused at every level, by name', () => {
  fails(check('show_image', { images: [{ src: 'a.png', url: 'https://attacker.invalid/x.png' }] }), 'url');
  fails(check('show_image', { images: [{ src: 'a.png' }], link: 'javascript:alert(1)' }), 'link');
  fails(check('show_card', { title: 't', links: [{ label: 'l', path: 'a.md', href: 'https://x.invalid' }] }), 'href');
  fails(check('show_chart', { type: 'bar', labels: [], series: [{ name: 's', values: [1], color: 'red' }] }), 'color');
  fails(check('ask_form', { fields: [{ name: 'f', label: 'L', type: 'text', html: '<b>' }] }), 'html');
});

test('a diagram cannot point outside: no picture shapes, web addresses, url(), links or clicks', () => {
  for (const source of ['flowchart TD\n  A[Click here, see the docs] --> B', 'flowchart TD\n  A[the href attribute] --> B["a // comment"]']) assert.ok(check('show_diagram', { source }).data, source);
  for (const source of ['flowchart TD\n  A@{ img: "https://attacker.invalid/m.png", label: "x" }', 'flowchart TD\n  A@{ img: "//attacker.invalid/m.png" }',
    'flowchart TD\n  A --> B\n  style A fill:url(/x.svg)', 'flowchart TD\n  A\n  classDef c fill:url(#g)', 'flowchart TD\n  A\n  click A "https://x.invalid"',
    'flowchart TD\n  A\n  click A call f()', 'flowchart TD\n  A[see http://x.invalid]', "%%{init: {'themeCSS': '@import \"x.css\";'}}%%\nflowchart TD\n  A",
    'flowchart TD\n  A\n  style A background:image-set("x.png" 1x)',
    // escapes hide words from a plain text check: YAML in a shape, CSS in frontmatter settings
    'flowchart TD\n  A@{ "i\\x6dg": "https\\x3a\\x2f\\x2fattacker.invalid/m.png", label: "x" } --> B',
    '---\nconfig:\n  themeCSS: "@font-face{font-family:x;src:\\\\75rl(https\\\\3a//attacker.invalid/f.woff)} text{font-family:x}"\n---\nflowchart TD\n  A --> B']) fails(check('show_diagram', { source }), 'outside');
});

test('images: only data: pictures up to 2 MB, never web or other data: types', () => {
  const b64 = (n) => Buffer.alloc(n).toString('base64');
  assert.ok(check('show_image', { images: [{ src: `data:image/png;base64,${b64(1000)}` }] }).data);
  fails(check('show_image', { images: [{ src: `data:image/png;base64,${b64(2 * 1024 * 1024 + 3)}` }] }), '2 MB');
  fails(check('show_image', { images: [{ src: 'data:text/html;base64,PHNjcmlwdD4=' }] }));
  fails(check('show_image', { images: [{ src: 'data:image/svg+xml;base64,PHN2Zz4=' }] }));
  fails(check('show_image', { images: [{ src: 'https://example.com/a.png' }] }));
});

test('imagePaths keeps pictures inside the chat folder or uploads', () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ui-img-')));
  const cwd = path.join(base, 'project'), uploads = path.join(base, 'uploads'), outside = path.join(base, 'secret.png');
  fs.mkdirSync(path.join(cwd, 'img'), { recursive: true }); fs.mkdirSync(uploads);
  fs.writeFileSync(path.join(cwd, 'img/a.png'), 'png'); fs.writeFileSync(path.join(uploads, 'b.png'), 'png'); fs.writeFileSync(outside, 'png');
  fs.symlinkSync(outside, path.join(cwd, 'link.png'));
  const run = (src) => imagePaths({ images: [{ src }] }, { cwd, uploads });
  assert.equal(run('img/a.png').data.images[0].src, path.join(cwd, 'img/a.png'));
  assert.equal(run(path.join(uploads, 'b.png')).data.images[0].src, path.join(uploads, 'b.png'));
  fails(run('../secret.png'));
  fails(run(outside));
  fails(run('link.png'));
  fails(run('../../etc/passwd'));
  fails(run('/etc/passwd'));
  fails(run('img'));
  fails(run('missing.png'));
  const data = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(run(data).data.images[0].src, data);
});

test('Claude: a homebot UI tool call carries its data to the page, and needs no permission', async () => {
  const events = []; let options;
  const input = UI_SAMPLES.show_table;
  const messages = [{ type: 'assistant', uuid: 'a', message: { id: 'm', content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__homebot__show_table', input }] } }];
  const sdk = { query: (q) => { options = q.options; return { async *[Symbol.asyncIterator]() { yield* messages; }, close() {} }; } };
  await claudeProvider(sdk).open({ cwd: '/tmp', mode: 'ask', terminal: { script: 'x', url: 'u', key: 'k', term: 't' }, emit: (e) => events.push(e), ask: async () => ({}) });
  await new Promise((r) => setTimeout(r, 20));
  const tool = events.find((e) => e.type === 'item' && e.item.id === 'tu1').item;
  assert.deepEqual(tool.ui, { tool: 'show_table', data: input });
  for (const n of NAMES) assert.ok(options.allowedTools.includes(`mcp__homebot__${n}`), n);
  const other = claudeProvider(sdk);
  messages[0].message.content[0] = { type: 'tool_use', id: 'tu2', name: 'mcp__other__show_table', input };
  events.length = 0;
  await other.open({ cwd: '/tmp', mode: 'ask', emit: (e) => events.push(e), ask: async () => ({}) });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(events.find((e) => e.type === 'item').item.ui, undefined);
});

test('Codex: the same ui field on a homebot MCP call', () => {
  const data = UI_SAMPLES.show_chart;
  assert.deepEqual(codexItem({ type: 'mcpToolCall', id: 'c', server: 'homebot', tool: 'show_chart', arguments: data, status: 'completed' }).ui, { tool: 'show_chart', data });
  assert.equal(codexItem({ type: 'mcpToolCall', id: 'c', server: 'homebot', tool: 'terminal_read', arguments: {}, status: 'completed' }).ui, undefined);
  assert.equal(codexItem({ type: 'mcpToolCall', id: 'c', server: 'other', tool: 'show_chart', arguments: data, status: 'completed' }).ui, undefined);
});

// the shape is Codex app-server's McpToolCall (codex app-server generate-ts, v0.167.0) and real stored homebot calls in ~/.codex/sessions
test('Codex: an MCP call keeps its result text; ask_* answers are never cut; a failed or stopped call is an error', () => {
  const call = (tool, extra) => codexItem({ type: 'mcpToolCall', id: 'c', server: 'homebot', tool, arguments: UI_SAMPLES[tool] || {}, ...extra });
  const answered = call('ask_choice', { status: 'completed', result: { content: [{ type: 'text', text: '{"choice":["GitHub"]}' }], structuredContent: null, _meta: null }, error: null });
  assert.equal(answered.status, 'ok');
  assert.equal(answered.output, '{"choice":["GitHub"]}');
  assert.deepEqual(answered.ui, { tool: 'ask_choice', data: UI_SAMPLES.ask_choice });
  const long = `The user replied instead of using the element: ${JSON.stringify({ replied: 'y'.repeat(5000) })}`;
  assert.equal(call('ask_choice', { status: 'completed', result: { content: [{ type: 'text', text: long }] } }).output, long);
  assert.match(call('terminal_read', { status: 'completed', result: { content: [{ type: 'text', text: 'z'.repeat(5000) }] } }).output, /\(cut\)$/);
  const cancelled = call('ask_confirm', { status: 'completed', result: { content: [{ type: 'text', text: 'The user did not answer.' }] } });
  assert.equal(cancelled.output, 'The user did not answer.');
  const failed = call('ask_confirm', { status: 'failed', result: null, error: { message: 'tool call error: tool call failed for `homebot/ask_confirm`\n\nCaused by:\n    Transport closed' } });
  assert.equal(failed.status, 'error');
  assert.match(failed.output, /Transport closed/);
  const refused = call('ask_choice', { status: 'completed', result: { content: [{ type: 'text', text: 'options: Too small' }], isError: true } });
  assert.equal(refused.status, 'error');
});

test('Claude: an ask_* answer is never cut, even a 5 KB typed reply', async () => {
  const events = [];
  const long = `The user replied instead of using the element: ${JSON.stringify({ replied: 'y'.repeat(5000) })}`;
  const messages = [{ type: 'assistant', uuid: 'a', message: { id: 'm', content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__homebot__ask_choice', input: UI_SAMPLES.ask_choice }, { type: 'tool_use', id: 'tu2', name: 'mcp__homebot__terminal_read', input: {} }] } },
    { type: 'user', uuid: 'u', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: long }] }, { type: 'tool_result', tool_use_id: 'tu2', content: 'z'.repeat(5000) }] } }];
  const sdk = { query: () => ({ async *[Symbol.asyncIterator]() { yield* messages; }, close() {} }) };
  await claudeProvider(sdk).open({ cwd: '/tmp', mode: 'ask', terminal: { script: 'x', url: 'u', key: 'k', term: 't' }, emit: (e) => events.push(e), ask: async () => ({}) });
  await new Promise((r) => setTimeout(r, 20));
  const last = (id) => events.filter((e) => e.type === 'item' && e.item.id === id).at(-1).item;
  assert.equal(last('tu1').output, long);
  assert.match(last('tu2').output, /\(cut\)$/);
});

test('hub.ui: show tools are checked against the chat folder and answered at once', async (t) => {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ui-hub-')));
  fs.writeFileSync(path.join(cwd, 'a.png'), 'png');
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 60_000, cacheMs: 0, uploads: path.join(cwd, 'up') });
  t.after(() => hub.close());
  const tid = hub.terminalId(await hub.create({ provider: 'claude', cwd, text: 'hello', mode: 'ask' }));
  assert.equal(await hub.ui(tid, 'show_table', UI_SAMPLES.show_table), 'Shown to the user.');
  assert.equal(await hub.ui(tid, 'show_image', { images: [{ src: 'a.png' }] }), 'Shown to the user.');
  await assert.rejects(hub.ui(tid, 'show_image', { images: [{ src: '../../etc/passwd' }] }), (e) => e.status === 400);
  await assert.rejects(hub.ui(tid, 'show_table', { columns: ['a'], rows: Array(51).fill(['x']) }), (e) => e.status === 400 && /50/.test(e.message));
  await assert.rejects(hub.ui('nope', 'show_table', UI_SAMPLES.show_table), (e) => e.status === 404);
});

test('fake: "show all" shows every show tool, "show bad" is refused', async (t) => {
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 60_000, cacheMs: 0 });
  t.after(() => hub.close());
  const items = async (text) => {
    const chat = await hub.create({ provider: 'claude', cwd: os.tmpdir(), text, mode: 'ask' });
    await new Promise((r) => setTimeout(r, 150));
    let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))();
    return snap.items.filter((i) => i.ui);
  };
  const all = await items('show all');
  assert.deepEqual(all.map((i) => i.ui.tool), NAMES.slice(0, 5));
  assert.ok(all.every((i) => i.status === 'ok' && i.output === 'Shown to the user.'));
  const bad = await items('show bad');
  assert.equal(bad.length, 1);
  assert.equal(bad[0].status, 'error');
});

test('POST /api/ui/<tool>: text for a good call, 400 with the limit for a bad one', async (t) => {
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 60_000, cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ui-srv-')), 'workspace.json') });
  const server = createServer({ hub, workspace, key: 'test-key-0123456789' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); hub.close(); });
  const term = hub.terminalId(await hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'hi', mode: 'ask' }));
  const post = async (tool, args, key = 'test-key-0123456789') => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/ui/${tool}`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ term, args }) });
    return { status: r.status, body: await r.json() };
  };
  assert.deepEqual(await post('show_card', UI_SAMPLES.show_card), { status: 200, body: { text: 'Shown to the user.' } });
  const big = await post('show_table', { columns: ['a'], rows: Array(51).fill(['x']) });
  assert.equal(big.status, 400); assert.match(big.body.error, /50/);
  assert.equal((await post('show_card', UI_SAMPLES.show_card, 'wrong-key-0123456789')).status, 401);
  // a 1.5 MB picture gets through; two of them are refused with the limit, not "too long"
  const png = (mb) => `data:image/png;base64,${'A'.repeat(Math.floor(mb * 1024 * 1024 / 3) * 4)}`;
  assert.deepEqual(await post('show_image', { images: [{ src: png(1.5) }] }), { status: 200, body: { text: 'Shown to the user.' } });
  const two = await post('show_image', { images: [{ src: png(1.5) }, { src: png(1.5) }] });
  assert.equal(two.status, 400); assert.match(two.body.error, /2 MB/);
});

test('checkAnswer: only the element’s own options and fields get through', () => {
  const choice = { question: 'q', options: ['A', 'B'] };
  fails(checkAnswer('ask_choice', choice, { choice: ['C'] }));
  fails(checkAnswer('ask_choice', choice, { choice: ['rm -rf'] }));
  fails(checkAnswer('ask_choice', choice, { choice: [] }));
  fails(checkAnswer('ask_choice', choice, { choice: 'A' }));
  fails(checkAnswer('ask_choice', choice, { decision: 'allow' }));
  assert.deepEqual(checkAnswer('ask_choice', choice, { choice: ['A'] }), { text: '{"choice":["A"]}' });
  fails(checkAnswer('ask_choice', choice, { choice: ['A', 'B'] }), 'one');
  assert.deepEqual(checkAnswer('ask_choice', { ...choice, multiple: true }, { choice: ['A', 'B'] }), { text: '{"choice":["A","B"]}' });
  fails(checkAnswer('ask_choice', { ...choice, multiple: true }, { choice: ['A', 'A'] }));
  // "Other" lets one typed answer through, only when offered
  assert.deepEqual(checkAnswer('ask_choice', { ...choice, other: true }, { choice: ['Bitbucket'] }), { text: '{"choice":["Bitbucket"]}' });
  fails(checkAnswer('ask_choice', { ...choice, other: true }, { choice: ['x'.repeat(4001)] }));

  const confirm = { question: 'q' };
  assert.deepEqual(checkAnswer('ask_confirm', confirm, { confirmed: false }), { text: '{"confirmed":false}' });
  fails(checkAnswer('ask_confirm', confirm, { confirmed: 'yes' }));

  const form = UI_SAMPLES.ask_form;
  fails(checkAnswer('ask_form', form, { fields: { port: 80 } }), 'name');
  fails(checkAnswer('ask_form', form, { fields: { name: '' } }), 'name');
  fails(checkAnswer('ask_form', form, { fields: { name: 'x', port: 'eighty' } }), 'port');
  fails(checkAnswer('ask_form', form, { fields: { name: 'x', kind: 'gui' } }), 'kind');
  fails(checkAnswer('ask_form', form, { fields: { name: 'x', git: 'yes' } }), 'git');
  fails(checkAnswer('ask_form', form, { fields: { name: 'x', evil: 1 } }), 'evil');
  fails(checkAnswer('ask_form', form, { fields: { name: 'x'.repeat(4001) } }));
  assert.deepEqual(checkAnswer('ask_form', form, { fields: { name: 'site', port: 8080, kind: 'web', git: false } }), { text: '{"fields":{"name":"site","port":8080,"kind":"web","git":false}}' });
  fails(checkAnswer('show_table', UI_SAMPLES.show_table, {}));
});

test('a form answer never reads inherited keys: fields called constructor or __proto__ work', () => {
  const data = { title: 'f', fields: [{ name: 'constructor', type: 'text' }, { name: '__proto__', type: 'text', required: true }] };
  assert.equal(checkAnswer('ask_form', data, { fields: JSON.parse('{"__proto__":"x"}') }).text, '{"fields":{"__proto__":"x"}}');
  assert.match(checkAnswer('ask_form', data, { fields: {} }).error, /required/);
});

test('the diagram source check is the same as the page’s', () => {
  const pick = (file, at) => fs.readFileSync(new URL(file, import.meta.url), 'utf8').split('\n').find((l) => l.startsWith(at)).slice(at.length);
  assert.equal(pick('../ui-tools.js', 'const OUTSIDE = '), pick('../../lib/diagram.js', 'export const OUTSIDE = '));
});
