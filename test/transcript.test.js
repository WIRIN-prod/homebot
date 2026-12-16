import test from 'node:test';
import assert from 'node:assert/strict';
import { ago, askAnswer, imageSource, shortened, stepSummary, toolKind, transcript } from '../lib/chat.js';

const user = (id) => ({ id, kind: 'user', text: id });
const tool = (id, name = 'Bash', status = 'ok') => ({ id, kind: 'tool', name, status });

test('three or more steps in a row fold into one row, and each reply is marked once', () => {
  const rows = transcript([user('u1'), tool('a'), { id: 'h', kind: 'thinking', text: 'hm' }, tool('b', 'Read'), { id: 't', kind: 'assistant', text: 'done' }, user('u2'), tool('c'), tool('d')], true);
  assert.deepEqual(rows.map((r) => [r.id, r.reply, r.steps?.length || 0]), [['u1', false, 0], ['a', true, 3], ['t', false, 0], ['u2', false, 0], ['c', true, 0], ['d', false, 0]]);
  assert.equal(stepSummary(rows[1].steps), 'Ran a command, read a file');
  assert.equal(stepSummary([tool('1'), tool('2'), tool('3', 'Edit')]), 'Ran 2 commands, edited a file');
  // the same file twice is one file
  assert.equal(stepSummary([{ ...tool('1', 'Read'), files: ['a'] }, { ...tool('2', 'Read'), files: ['a'] }, tool('3', 'Grep')]), 'Read a file, searched');
  assert.equal(stepSummary([{ id: 'h', kind: 'thinking' }]), '1 step');
});

test('what a show tool drew follows its step, also from inside a fold; a refused one draws nothing', () => {
  const show = (id, status = 'ok') => ({ ...tool(id, 'mcp__homebot__show_table', status), ui: { tool: 'show_table', data: {} } });
  const rows = transcript([user('u'), show('s1'), tool('a'), show('s2'), tool('b'), show('s3', 'error'), show('s4', 'running')], true);
  assert.deepEqual(rows.map((r) => [r.id, r.steps?.length || 0, !!r.ui]), [['u', 0, false], ['s1', 6, false], ['s1:ui', 0, true], ['s2:ui', 0, true]]);
  assert.deepEqual(transcript([user('u'), show('s')], true).map((r) => r.id), ['u', 's', 's:ui']);
});

test('an ask element stays with its answer; a typed reply also shows as the user\'s message; a refused call draws nothing', () => {
  const asked = (id, status, output) => ({ ...tool(id, 'mcp__homebot__ask_choice', status), output, ui: { tool: 'ask_choice', data: {} } });
  const rows = transcript([user('u'), asked('w', 'running', ''), asked('c', 'ok', '{"choice":["A"]}'), asked('r', 'ok', 'The user replied instead of using the element: {"replied":"no, B"}'),
    asked('n', 'ok', 'The user did not answer.'), asked('e', 'error', 'question: Required')], true);
  assert.deepEqual(rows.filter((r) => r.ui || r.id.endsWith(':said')).map((r) => [r.id, 'answer' in r ? r.answer : r.item.text]),
    [['w:ui', null], ['c:ui', { choice: ['A'] }], ['r:ui', { replied: 'no, B' }], ['r:said', 'no, B'], ['n:ui', { cancelled: true }]]);
  assert.equal(rows.find((r) => r.id === 'r:said').user, true);
  // only known, typed fields come through
  assert.deepEqual(askAnswer(asked('x', 'ok', '{"fields":{"a":"1","b":2,"c":true,"d":{"x":1}},"extra":1}')), { fields: { a: '1', b: 2, c: true } });
  assert.deepEqual(askAnswer(asked('x', 'ok', '{"confirmed":"yes"}')), { cancelled: true });
  assert.deepEqual(askAnswer(asked('x', 'ok', 'garbage')), { cancelled: true });
  assert.deepEqual(askAnswer(asked('x', 'error', '[Request interrupted by user for tool use]')), { cancelled: true });
  // a Codex call that failed on the way (the one real failure on record), or that the service no longer knew
  assert.deepEqual(askAnswer(asked('x', 'error', 'tool call error: tool call failed for `homebot/ask_choice`\n\nCaused by:\n    Transport closed')), { cancelled: true });
  assert.deepEqual(askAnswer(asked('x', 'error', 'That question is no longer waiting (the agent service restarted). Ask again.')), { cancelled: true });
  assert.deepEqual(askAnswer(asked('x', 'error', 'aborted')), { cancelled: true });
  assert.equal(askAnswer(asked('x', 'error', 'options: Too small: expected array to have >=2 items')), undefined);
});

test('hidden thinking and empty replies leave no row', () => {
  const rows = transcript([user('u'), { id: 'h', kind: 'thinking', text: 'hm' }, { id: 'e', kind: 'assistant', text: '' }, tool('a')], false);
  assert.deepEqual(rows.map((r) => [r.id, r.reply]), [['u', false], ['a', true]]);
});

test('paths are shown from the folder, or from home', () => {
  assert.equal(shortened('/home/sam/app/src/a.js', '/home/sam/app'), 'src/a.js');
  assert.equal(shortened('cat /home/sam/other/b', '/home/sam/app'), 'cat ~/other/b');
  assert.equal(shortened('/home/sam/app', ''), '~/app');
  assert.equal(shortened('/etc/hosts', '/'), '/etc/hosts');
  assert.deepEqual(['Bash', 'Edit files', 'Grep', 'mcp__x__y', 'Odd'].map(toolKind), ['shell', 'edit', 'search', 'mcp', 'other']);
});

test('how long ago, in one short word', () => {
  const now = 1e12;
  assert.deepEqual([0, 20_000, 120_000, 3 * 3_600_000, 50 * 3_600_000].map((d) => ago(now - d, now)), ['now', 'now', '2m', '3h', '2d']);
  assert.equal(ago(undefined, now), '');
});

test('a picture loads only from a data: image or a library file; a web picture is a link', () => {
  assert.deepEqual(imageSource('/docs', 'img/a.png', '/docs/p'), { url: '/api/raw?path=p%2Fimg%2Fa.png' });
  assert.deepEqual(imageSource('/docs', '/home/me/homebot-uploads/x.png', '/docs/p'), {});
  assert.deepEqual(imageSource('/docs', '../../etc/passwd', '/docs/p'), {});
  assert.deepEqual(imageSource('/docs', 'data:image/png;base64,AAAA'), { url: 'data:image/png;base64,AAAA' });
  assert.deepEqual(imageSource('/docs', 'data:image/svg+xml;base64,AAAA'), {});
  assert.deepEqual(imageSource('/docs', 'https://example.com/a.png'), { link: 'https://example.com/a.png' });
  assert.deepEqual(imageSource('/docs', 'javascript:alert(1)'), {});
});
