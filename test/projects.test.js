import test from 'node:test';
import assert from 'node:assert/strict';
import { blockedPath, skipInSearch } from '../agents/library.js';
import { agentsOf, newProject, projectFor, relOf } from '../lib/chat.js';

test('with the whole server mounted, kernel and device folders are never served', () => {
  for (const p of ['proc', 'proc/1/environ', 'sys/kernel', 'dev/sda']) assert.equal(blockedPath(true, p), true, p);
  for (const p of ['', 'home/w1', 'procurement', 'home/proc']) assert.equal(blockedPath(true, p), false, p);
  assert.equal(blockedPath(false, 'dev/app.js'), false); // an ordinary folder called dev
});

test('searching the whole server skips the system folders at the top', () => {
  assert.equal(skipInSearch(true, '', 'usr'), true);
  assert.equal(skipInSearch(true, '', 'home'), false);
  assert.equal(skipInSearch(true, 'home/w1', 'lib'), false);
  assert.equal(skipInSearch(false, '', 'usr'), false);
});

test('a folder as the library sees it', () => {
  assert.equal(relOf('/', '/'), '');
  assert.equal(relOf('/', '/home/w1'), 'home/w1');
  assert.equal(relOf('/home/w1/', '/home/w1'), '');
  assert.equal(relOf('/home/w1', '/etc'), null);
});

test('the closest project holds a folder, and new ids never clash', () => {
  const projects = [{ id: 'root', cwd: '/' }, { id: 'w1', cwd: '/home/w1' }, { id: 'none', cwd: '' }];
  assert.equal(projectFor(projects, '/home/w1/app').id, 'w1');
  assert.equal(projectFor(projects, '/home/w10').id, 'root');
  assert.equal(projectFor([{ id: 'w1', cwd: '/home/w1' }], '/srv'), undefined);
  assert.deepEqual(newProject([{ id: 'my-app' }], ' My App ', '/x'), { id: 'my-app-2', label: 'My App', cwd: '/x' });
  assert.equal(newProject([], '—', '/x').id, 'project');
});

test('open chat sessions become agents for notices', () => {
  assert.deepEqual(agentsOf([{ id: 's_1', provider: 'codex', name: 'planner', state: 'needs', line: 'rm?' }]),
    [{ key: 's_1', session: 's_1', agent: 'Codex', label: 'planner', state: 'blocked', line: 'rm?', since: 'blocked', chat: true }]);
});

test('side chats are not listed as agents', () => {
  assert.deepEqual(agentsOf([{ id: 'a', provider: 'claude', name: 'A', state: 'idle' }, { id: 'b', provider: 'claude', name: 'B', state: 'needs', side: 'a' }]).map((x) => x.key), ['a']);
});

import { arrange, shownProjects } from '../lib/chat.js';
const P = (id, extra = {}) => ({ id, label: id, cwd: `/${id}`, ...extra });
test('projects: favourites stay on top, hidden ones are left out, up and down swap within a group', () => {
  const list = [P('a'), P('b', { fav: true }), P('c'), P('d', { hidden: true }), P('e', { fav: true })];
  assert.deepEqual(shownProjects(list).map((p) => p.id), ['b', 'e', 'a', 'c']);
  assert.deepEqual(shownProjects(list, true).map((p) => p.id), ['b', 'e', 'a', 'c', 'd']);
  assert.deepEqual(arrange(list, 'c', 'up').map((p) => p.id), ['c', 'b', 'a', 'd', 'e']);
  assert.deepEqual(arrange(list, 'a', 'down').map((p) => p.id), ['c', 'b', 'a', 'd', 'e']);
  assert.equal(arrange(list, 'b', 'up'), list); // already first among favourites
  assert.equal(arrange(list, 'c', 'down'), list); // already last
  assert.equal(arrange(list, 'a', 'fav').find((p) => p.id === 'a').fav, true);
  assert.equal('fav' in arrange(list, 'b', 'fav').find((p) => p.id === 'b'), false);
  assert.equal(arrange(list, 'a', 'hide').find((p) => p.id === 'a').hidden, true);
});

import { addNote, commentsText, parseDiff } from '../lib/diff.js';
test('a diff becomes files with numbered lines, and comments become a message', () => {
  const files = parseDiff('diff --git a/a.txt b/a.txt\nindex 1..2 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\ndiff --git a/n.txt b/n.txt\nnew file mode 100644\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1 @@\n+fresh\n');
  assert.deepEqual(files.map((f) => [f.name, f.add, f.del, f.fresh]), [['a.txt', 1, 1, false], ['n.txt', 1, 0, true]]);
  assert.deepEqual(files[0].lines.map((l) => [l.k, l.n, l.o]), [['hunk', undefined, undefined], ['ctx', 1, 1], ['del', undefined, 2], ['add', 2, undefined]]);
  assert.equal(commentsText([{ file: 'a.txt', k: 'add', line: 2, code: ' new', text: ' rename this ' }]), 'In a.txt line 2: `new`\nrename this');
});

test('line comments are added under what is typed in a ticket\'s note, nothing cut', () => {
  assert.equal(addNote('  ', 'In a: x'), 'In a: x');
  assert.equal(addNote('mind the tests\n', 'In a: x'), 'mind the tests\n\nIn a: x');
  assert.equal(addNote('n'.repeat(4000), 'more').length, 4006);
});
