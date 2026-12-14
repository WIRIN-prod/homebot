import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addWorktree, commitAll, diffOf, suggestMessage } from '../git.js';
import { notify } from '../notify.js';
import { usageHistory } from '../usage-history.js';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';

Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' });
const temp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const sh = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { stdio: 'pipe' }).toString();
function repoWith() {
  const dir = temp('rv-'); sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(`${dir}/a.txt`, 'one\n'); sh(dir, 'add', '.'); sh(dir, 'commit', '-qm', 'first');
  return dir;
}

test('the diff shows edits and new files, a branch against main, and one commit', async () => {
  const dir = repoWith();
  fs.writeFileSync(`${dir}/a.txt`, 'two\n'); fs.writeFileSync(`${dir}/new.txt`, 'fresh\n');
  const { diff } = await diffOf(dir);
  assert.match(diff, /-one\n\+two/); assert.match(diff, /new file mode[\s\S]*\+fresh/);
  sh(dir, 'switch', '-qc', 'work'); sh(dir, 'add', '.'); sh(dir, 'commit', '-qm', 'second');
  assert.match((await diffOf(dir, 'branch')).diff, /\+fresh/);
  const hash = sh(dir, 'rev-parse', '--short', 'HEAD').trim();
  assert.match((await diffOf(dir, 'commit', hash)).diff, /\+two/);
  await assert.rejects(diffOf(dir, 'commit', '; rm -rf'), /Bad commit/);
  await assert.rejects(diffOf(os.tmpdir(), 'uncommitted'), /not a git repository/);
});

test('commit saves everything with the message, and refuses an empty one or nothing to commit', async () => {
  const dir = repoWith();
  await assert.rejects(commitAll(dir, 'x'), /Nothing to commit/);
  fs.writeFileSync(`${dir}/b.txt`, 'b\n');
  await assert.rejects(commitAll(dir, '  '), /commit message/);
  await commitAll(dir, 'Add b');
  assert.equal(sh(dir, 'log', '-1', '--format=%s').trim(), 'Add b');
  assert.equal(sh(dir, 'status', '--porcelain').trim(), '');
});

test('the suggested message is the model’s first line, or a plain count when it fails', async () => {
  const dir = repoWith(); fs.writeFileSync(`${dir}/a.txt`, 'two\n');
  assert.equal(await suggestMessage(dir, async () => '"Change one to two"\nmore'), 'Change one to two');
  assert.equal(await suggestMessage(dir, async () => { throw new Error('no model'); }), 'Update 1 file');
});

test('a worktree is a new folder on its own branch', async () => {
  const dir = repoWith();
  const wt = await addWorktree(dir, 'Fix the Thing!');
  assert.match(path.basename(wt), /^fix-the-thing-/);
  assert.match(sh(wt, 'branch', '--show-current'), /^homebot\/fix-the-thing-/);
});

test('phone alerts name what needs you, strip what ntfy cannot carry, and do nothing without a topic', async () => {
  const sent = [];
  const fake = async (url, o) => { sent.push([url, o]); return { ok: true }; };
  assert.equal(await notify({ kind: 'needs', title: 'Fix ünï', text: 'Run ls?' }, fake, ''), false);
  assert.equal(await notify({ kind: 'needs', title: 'Fix ünï', text: 'Run ls?' }, fake, 'https://ntfy.example/t'), true);
  assert.equal(sent[0][1].headers.Title, 'Needs you: Fix n'); assert.equal(sent[0][1].body, 'Run ls?');
});

test('usage history sums tokens per day for both agents and counts a reply once', async () => {
  const home = temp('uh-'); const today = new Date().toISOString();
  fs.mkdirSync(`${home}/.claude/projects/x`, { recursive: true }); fs.mkdirSync(`${home}/.codex/sessions/2026/01/01`, { recursive: true });
  const row = (id) => JSON.stringify({ timestamp: today, message: { id, usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 1 } } });
  fs.writeFileSync(`${home}/.claude/projects/x/s.jsonl`, `${row('m1')}\n${row('m1')}\n${row('m2')}\n`);
  fs.writeFileSync(`${home}/.codex/sessions/2026/01/01/r.jsonl`, `${JSON.stringify({ payload: { info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 7 } } } })}\n`);
  const { days } = await usageHistory(7, home);
  assert.equal(days.length, 1); assert.equal(days[0].claude, 32); assert.equal(days[0].codex, 67);
});

test('declining a waiting command with your words; a pin, settle and snooze are kept', async (t) => {
  const hub = createHub({ claude: fakeProvider('claude'), codex: fakeProvider('codex') }, { idleMs: 60_000, cacheMs: 0 });
  const ws = createWorkspace({ hub, file: path.join(temp('rv-ws-'), 'w.json') });
  t.after(() => hub.close());
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  ws.updateSession(s.id, { pinned: true, snooze: 123 });
  assert.equal(ws.view().sessions[0].pinned, true); assert.equal(ws.view().sessions[0].snooze, 123);
  ws.updateSession(s.id, { pinned: false, snooze: 0 });
  assert.equal('pinned' in ws.view().sessions[0], false);
  assert.throws(() => ws.updateSession(s.id, { pinned: 'yes' }), /Bad request/);
  const { chat } = await ws.send(s.id, { text: 'run the tests' });
  await new Promise((r) => setTimeout(r, 300));
  const snap = await new Promise((r) => hub.subscribe(chat, (e) => e.type === 'snapshot' && r(e)));
  assert.ok(snap.asks.some((a) => a.kind === 'permission'));
  const out = await ws.send(s.id, { text: 'use ls instead', decline: true });
  assert.equal(out.declined, true);
});
