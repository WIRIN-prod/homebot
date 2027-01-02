import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { memoryFolder, readMemory, writeMemory } from '../memory.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mem-'));
const cwd = '/work/my.app';
function setup() {
  const home = tmp();
  const dir = memoryFolder(home, cwd);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'user_role.md'), '---\nname: user-role\ndescription: Who the user is\nmetadata:\n  type: user\n---\nThe user is a developer.\n');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  fs.symlinkSync('/etc/hostname', path.join(dir, 'link.md'));
  fs.writeFileSync(path.join(dir, 'big.md'), 'a'.repeat(5 * 1024 * 1024));
  fs.writeFileSync(path.join(dir, 'MEMORY.md'), '- [role](user_role.md)\n');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude/CLAUDE.md'), 'global');
  const project = tmp();
  fs.writeFileSync(path.join(project, 'CLAUDE.md'), 'project');
  return { home, project };
}

test('memoryFolder sanitizes the cwd like Claude Code', () => {
  assert.equal(memoryFolder('/h', '/home/w1/homebot'), '/h/.claude/projects/-home-w1-homebot/memory');
  assert.equal(memoryFolder('/h', '/tmp/a b/it.s'), '/h/.claude/projects/-tmp-a-b-it-s/memory');
});

test('readMemory parses frontmatter, sorts newest first, ignores non-md, symlinks and cuts big files', async () => {
  const { home } = setup();
  const dir = memoryFolder(home, cwd);
  fs.utimesSync(path.join(dir, 'MEMORY.md'), new Date(), new Date(Date.now() + 5000));
  const r = await readMemory(home, cwd);
  assert.deepEqual(r.memories.map((m) => m.file).sort(), ['MEMORY.md', 'big.md', 'user_role.md']);
  assert.equal(r.memories[0].file, 'MEMORY.md');
  const role = r.memories.find((m) => m.file === 'user_role.md');
  assert.equal(role.type, 'user'); assert.equal(role.name, 'user-role'); assert.equal(role.description, 'Who the user is'); assert.match(role.body, /^The user/);
  const big = r.memories.find((m) => m.file === 'big.md');
  assert.equal(big.cut, true); assert.ok(big.body.length <= 256 * 1024);
});

test('readMemory with no folder returns empty lists, not an error', async () => {
  assert.deepEqual((await readMemory(tmp(), '/nowhere')).memories, []);
});

test('readMemory includes ~/.claude/CLAUDE.md and <cwd>/CLAUDE.md when present', async () => {
  const { home, project } = setup();
  const r = await readMemory(home, project);
  assert.deepEqual(r.instructions.map((i) => i.label), ['Your CLAUDE.md', 'Project CLAUDE.md', 'Your AGENTS.md (OpenCode)']);
});

test('writeMemory edits memories and rule files by name only, never through a link or out of their folders', async () => {
  const { home, project } = setup();
  await writeMemory(home, project, { file: 'feedback_terse.md', body: '---\nname: terse\ntype: feedback\n---\nBe terse.\n' });
  let r = await readMemory(home, project);
  assert.equal(r.memories.find((m) => m.file === 'feedback_terse.md').type, 'feedback');
  assert.equal((fs.statSync(path.join(memoryFolder(home, project), 'feedback_terse.md')).mode & 0o777), 0o600);
  await writeMemory(home, project, { rule: 'project', body: 'new rules' });
  assert.equal(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8'), 'new rules');
  await writeMemory(home, project, { rule: 'rule:project:style.md', body: 'Use tabs.' });
  r = await readMemory(home, project);
  assert.ok(r.instructions.some((i) => i.id === 'rule:project:style.md' && i.body === 'Use tabs.' && i.scope === 'Project'));
  await writeMemory(home, project, { file: 'feedback_terse.md', remove: true });
  assert.ok(!(await readMemory(home, project)).memories.some((m) => m.file === 'feedback_terse.md'));
  for (const bad of [{ file: '../x.md', body: '' }, { file: 'a/b.md', body: '' }, { file: 'x.txt', body: '' }]) await assert.rejects(writeMemory(home, project, bad), /file name/);
  await assert.rejects(writeMemory(home, project, { rule: '/etc/passwd', body: '' }), /No such rule/);
  await assert.rejects(writeMemory(home, project, { rule: 'rule:project:../../x.md', body: '' }), /No such rule/);
  fs.symlinkSync('/etc/hostname', path.join(memoryFolder(home, project), 'linked.md'));
  await assert.rejects(writeMemory(home, project, { file: 'linked.md', body: 'x' }), /link/);
  await assert.rejects(writeMemory(home, project, { file: 'big.md', body: 'a'.repeat(300 * 1024) }), /256 KB/);
});

test('writeMemory does not overwrite what changed since you opened it', async () => {
  const { home, project } = setup();
  await assert.rejects(writeMemory(home, project, { rule: 'project', body: 'mine', was: 'older' }), (e) => e.status === 409 && /^Changed since/.test(e.message));
  assert.equal(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8'), 'project');
  await writeMemory(home, project, { rule: 'project', body: 'mine', was: 'project' });
  await writeMemory(home, project, { rule: 'local', body: 'new', was: '' }).catch((e) => assert.match(e.message, /No such rule/)); // listed only once it exists
  await writeMemory(home, project, { rule: 'rule:project:new.md', body: 'x', was: '' });
});

test('readMemory lists both CLAUDE.md files even when missing, so they can be started', async () => {
  const r = await readMemory(tmp(), tmp());
  assert.deepEqual(r.instructions.map((i) => [i.id, i.exists]), [['global', false], ['project', false], ['opencode', false]]);
});
