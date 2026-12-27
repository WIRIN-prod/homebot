import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runTests, secretsIn } from '../branch-check.js';
import { claudeReader } from '../claude.js';
import { notify } from '../notify.js';
import { readPlain } from '../safe-fs.js';
import { createOpencodeConfig, hidden } from '../opencode-config.js';
import { mergePullRequest, prDetail, suggestMessage } from '../git.js';
import { loaded, narrowed, noTerminal, sessionRules } from '../opencode.js';
import { createPipelines } from '../pipelines.js';
import { createSettings } from '../opencode-settings.js';
import { check } from '../ui-tools.js';

const temp = (t, name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const repository = (t) => {
  const dir = temp(t, 'hard-');
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'start');
  return { dir, git };
};

test('the secret scan reads a whole line, whatever separators are in it', async (t) => {
  const { dir, git } = repository(t);
  git('switch', '-q', '-c', 'work');
  fs.writeFileSync(path.join(dir, 'a.txt'), `one\r${['ghp', 'a1'.repeat(18)].join('_')}\ntwo\u2028${['AKIA', 'ABCDEFGHIJKLMNOP'].join('')}\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'add');
  assert.deepEqual((await secretsIn(dir)).map((s) => s.what).sort(), ['a GitHub token', 'an AWS access key']);
});

test('a project’s tests do not get the GitHub token', async (t) => {
  process.env.GH_TOKEN = 'from-the-service';
  t.after(() => delete process.env.GH_TOKEN);
  const out = await runTests('echo "[${GH_TOKEN-}${GITHUB_TOKEN-}]"', temp(t, 'hard-'));
  assert.match(out.output, /\[\]$/);
});

test('a typed message that starts with < is kept', () => {
  const items = [];
  const read = claudeReader((e) => items.push(e.item));
  read({ type: 'user', uuid: '1', message: { content: '<div> is not centred' } });
  read({ type: 'user', uuid: '2', message: { content: '<command-name>/x</command-name>' } });
  read({ type: 'user', uuid: '3', message: { content: '<system-reminder>hm</system-reminder>' } });
  assert.deepEqual(items.map((i) => i.text), ['<div> is not centred', '/x']);
});

test('only a plain file of a sensible size is read', (t) => {
  const dir = temp(t, 'hard-');
  fs.symlinkSync('/dev/zero', path.join(dir, 'zero'));
  fs.writeFileSync(path.join(dir, 'big'), 'x'.repeat(20));
  assert.throws(() => readPlain(path.join(dir, 'zero')), /plain file/);
  assert.throws(() => readPlain(path.join(dir, 'big'), 10), /plain file/);
  assert.equal(readPlain(path.join(dir, 'big')), 'x'.repeat(20));
});

test('a project’s OpenCode config is read only from inside the project', (t) => {
  const dir = temp(t, 'hard-'), home = temp(t, 'hard-');
  fs.writeFileSync(path.join(home, 'elsewhere.json'), '{}');
  fs.symlinkSync(path.join(home, 'elsewhere.json'), path.join(dir, 'opencode.json'));
  const config = createOpencodeConfig({ home, env: {} });
  assert.throws(() => config.read(dir, [dir]), /outside the project/);
});

test('notices to a phone hide secrets', async () => {
  const token = ['ghp', 'a1'.repeat(18)].join('_');
  let sent;
  await notify({ kind: 'needs', title: `run ${token}`, text: `echo ${token}` }, async (url, o) => { sent = o; return { ok: true }; }, 'http://ntfy.invalid/t');
  assert.ok(!JSON.stringify(sent).includes(token));
});

test('masking stays quick on long values', () => {
  const before = Date.now();
  hidden(`${' '.repeat(200_000)}x`);
  hidden('{env:'.repeat(50_000));
  assert.ok(Date.now() - before < 2000, `${Date.now() - before} ms`);
});

test('a pull request link must belong to the folder’s repository', async (t) => {
  const { dir, git } = repository(t);
  git('remote', 'add', 'origin', 'git@github.com:me/fork.git');
  git('remote', 'add', 'upstream', 'https://github.com/Them/Project.git');
  const calls = [];
  const run = (url) => async (cwd, args) => { calls.push(args[1]); return JSON.stringify(args[0] === 'repo' ? {} : { url, state: 'OPEN' }); };
  for (const url of ['https://github.com/me/fork/pull/1', 'https://github.com/them/project/pull/2']) assert.equal((await prDetail(dir, url, run(url))).url, url);
  const other = 'https://github.com/else/where/pull/3';
  await assert.rejects(prDetail(dir, other, run(other)), (e) => e.status === 403);
  calls.length = 0;
  await assert.rejects(mergePullRequest(dir, { pr: other }, run(other)), (e) => e.status === 403);
  assert.deepEqual(calls, ['view']);
});

test('a commit message is suggested from where the folder is', async () => {
  const seen = [];
  const said = await suggestMessage('/not/on/this/server', async (prompt) => { seen.push(prompt); return 'Add a thing'; },
    { repo: async () => ({ repo: true, dirty: 1 }), diffOf: async () => ({ diff: 'the workspace diff' }) });
  assert.equal(said, 'Add a thing');
  assert.match(seen[0], /the workspace diff/);
});

test('an agent’s ask never reopens what the chat denies', () => {
  const last = (rules, action) => rules.findLast((r) => (r.action === action || r.action === '*') && r.resource === '*').effect;
  for (const action of ['edit', '*']) assert.equal(last(narrowed(sessionRules('read', []), [{ action, resource: '*', effect: 'ask' }]), 'edit'), 'deny');
});

test('a step’s lists hold under Claude’s names', () => {
  const rules = sessionRules('auto', [], [], '', '', { block: ['Bash', 'Bash(git push:*)', 'mcp__mail__send', 'Task'] });
  const denied = rules.filter((r) => r.effect === 'deny').map((r) => `${r.action} ${r.resource}`);
  for (const want of ['shell *', 'shell git push *', 'mail_send *', 'subagent *']) assert.ok(denied.includes(want), want);
});

test('an agent without a free shell gets no shared terminal', () => {
  const gone = (o) => noTerminal([], o).some((r) => r.action === 'homebot_terminal_run' && r.effect === 'deny');
  assert.ok(gone({ only: [{ action: 'read', resource: '*', effect: 'allow' }] }));
  assert.ok(gone({ denies: [{ action: 'shell', resource: '*', effect: 'deny' }] }));
  assert.ok(!gone({ only: [{ action: 'shell', resource: '*', effect: 'allow' }] }));
  assert.ok(!gone({}));
});

test('OpenCode loads no folder without a trust check', async () => {
  await assert.rejects(loaded({}, { directory: '/x' }), /without a trust check/);
});

test('one project’s pull request does not use up another’s start', (t) => {
  const file = path.join(temp(t, 'hard-'), 'pipelines.json');
  const step = { name: 'go', command: 'true' };
  fs.writeFileSync(file, JSON.stringify({ pipelines: { a: [step], b: [step] }, runs: [], seen: [] }));
  const pipelines = createPipelines({ file, workspace: { project: (id) => ({ id, cwd: '/x' }) }, homebot: 'h', key: 'k' });
  const pr = 'https://github.com/o/r/pull/1';
  for (const project of ['a', 'b', 'b']) { try { pipelines.merged({ project, pr, base: 'main' }); } catch { /* the run itself needs more than this stand-in */ } }
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).seen.slice(-2), [`a ${pr}`, `b ${pr}`]);
});

test('settings ask the workspace’s own trust check before loading a folder', async () => {
  const asked = [];
  const oc = { installed: () => true, home: '/h', client: async () => ({}), guard: async (dir) => { asked.push(dir); throw new Error('not trusted'); } };
  const settings = createSettings({ config: { read: () => ({}) }, oc });
  await assert.rejects(settings.loaded('/w/project', ['/w/project']), /not trusted/);
  assert.deepEqual(asked, ['/w/project']);
});

test('button labels of the ask tools take no control or text-direction characters', () => {
  for (const bad of ['a\nb', 'a\u0007', 'a\u202eb', 'a\u2066b', 'a\u200fb', 'a\u2028b']) {
    assert.ok(check('ask_confirm', { question: 'q', yes: bad }).error, JSON.stringify(bad));
    assert.ok(check('ask_confirm', { question: 'q', no: bad }).error, JSON.stringify(bad));
    assert.ok(check('ask_choice', { question: 'q', options: ['ok', bad] }).error, JSON.stringify(bad));
    assert.ok(check('ask_form', { fields: [{ name: 'f', label: bad, type: 'text' }] }).error, JSON.stringify(bad));
    assert.ok(check('ask_form', { fields: [{ name: 'f', label: 'L', type: 'select', options: [bad] }] }).error, JSON.stringify(bad));
  }
  assert.ok(check('ask_choice', { question: 'two\nlines', options: ['👨‍👩‍👧 family', 'हाँ'] }).data);
});
