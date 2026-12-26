import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guard, trust, untrusted } from '../opencode-trust.js';
import { createOpencodeConfig, hidden, MASK } from '../opencode-config.js';
import { createSettings } from '../opencode-settings.js';
import { writeMemory } from '../memory.js';
import { withoutSecrets } from '../opencode-plugin/index.js';

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-files-')));
process.env.HOME = home;
delete process.env.XDG_CONFIG_HOME;
const put = (file, text = '') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
let n = 0;
const project = () => { const dir = path.join(home, `p${n++}`); fs.mkdirSync(dir); return dir; };

test('a folder that brings more than permission rules is loaded only once trusted', () => {
  const plain = project();
  put(path.join(plain, 'opencode.json'), '{ "permissions": [] }');
  put(path.join(plain, '.opencode/plan/a.md'));
  assert.deepEqual(untrusted(plain), []);
  for (const [file, text] of [['opencode.json', '{ "providers": {} }'], ['opencode.jsonc', '{ broken'], ['.opencode/plugins/a.js'], ['.opencode/commands/a.md']]) {
    const dir = project();
    put(path.join(dir, file), text);
    assert.throws(() => guard(path.join(dir)), /trust the folder/, file);
    trust(dir);
    guard(dir);
  }
  const parent = project(), inner = path.join(parent, 'a');
  put(path.join(parent, '.opencode/plugins/a.js'));
  fs.mkdirSync(inner);
  assert.deepEqual(untrusted(inner), [parent]);
  // your own home is yours
  put(path.join(home, '.opencode/plugins/a.js'));
  assert.deepEqual(untrusted(project()), []);
});

test('a linked worktree shares its repository’s trust, and a stray .git file does not borrow it', () => {
  const repo = project(), tree = project(), stray = project();
  put(path.join(repo, '.opencode/agents/a.md'));
  put(path.join(tree, '.opencode/agents/a.md'));
  put(path.join(stray, '.opencode/agents/a.md'));
  put(path.join(repo, '.git/worktrees/t/gitdir'), `${path.join(tree, '.git')}\n`);
  for (const dir of [tree, stray]) put(path.join(dir, '.git'), `gitdir: ${path.join(repo, '.git/worktrees/t')}\n`);
  trust(repo);
  assert.deepEqual(untrusted(tree), []);
  assert.deepEqual(untrusted(stray), [stray]);
});

test('project files are not written through links that leave the project', async () => {
  const dir = project(), away = project(), victim = put(path.join(away, 'victim.md'), 'mine');
  put(path.join(away, 'agents/x.md'), 'mine');
  fs.mkdirSync(path.join(dir, '.opencode'));
  fs.symlinkSync(path.join(away, 'agents'), path.join(dir, '.opencode/agents'));
  fs.symlinkSync(path.join(away, 'config.json'), path.join(dir, 'opencode.json'));
  const config = createOpencodeConfig({ home, env: {} }), settings = createSettings({ config });
  assert.deepEqual(settings.view(dir, [dir]).files, []);
  assert.throws(() => settings.save({ project: dir, section: 'files', op: 'save', kind: 'agents', name: 'y', text: 'hi' }, [dir]), /link/);
  assert.throws(() => config.save(dir, '{}', 'new', [dir]), /outside the project/);
  assert.ok(!fs.existsSync(path.join(away, 'config.json')));

  fs.mkdirSync(path.join(dir, '.claude'));
  fs.symlinkSync(away, path.join(dir, '.claude/rules'));
  await assert.rejects(writeMemory(home, dir, { rule: 'rule:project:new.md', body: 'hi' }), /link/);
  // a link left where a temporary file used to go is not followed
  fs.symlinkSync(victim, path.join(dir, 'CLAUDE.md.tmp'));
  await writeMemory(home, dir, { rule: 'project', body: 'hi' });
  put(path.join(dir, '.opencode/commands/c.md'), 'old');
  fs.symlinkSync(victim, path.join(dir, '.opencode/commands/c.md.tmp'));
  settings.save({ project: dir, section: 'files', op: 'save', kind: 'commands', id: 'commands/c.md', text: 'new' }, [dir]);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'mine');
});

test('secrets in addresses are still hidden, and long lines are masked quickly', () => {
  assert.equal(hidden('https://a.example/v1?x=1&api_key=abc;def&y=2'), `https://a.example/v1?x=1&api_key=${MASK}&y=2`);
  assert.equal(hidden('https://a.example/v1?x=1;token=abc'), `https://a.example/v1?x=1;token=${MASK}`);
  assert.equal(hidden('api_key: abc', false, 'x'), `api_key: ${MASK}`);
  const before = Date.now();
  for (const part of ['?key', 'sk-', 'key', '?a=;', '#token']) { hidden(part.repeat(60_000)); hidden(part.repeat(60_000), false, 'x'); }
  assert.ok(Date.now() - before < 5000, `${Date.now() - before} ms`);
});

test('search results leave out secret files', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grep-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const d of ['a', 'opencode-bridge', 'private']) fs.mkdirSync(path.join(dir, d));
  for (const f of ['.env', 'a/.env.local', 'prod.env', 'a/x.env.local', '.env.example', 'a.envrc', 'a.txt', 'opencode-bridge/key', 'private/notes']) fs.writeFileSync(path.join(dir, f), 'x');
  fs.symlinkSync(path.join(dir, 'opencode-bridge'), path.join(dir, 'link'));
  fs.symlinkSync(path.join(dir, 'prod.env'), path.join(dir, 'a/inner'));
  const run = (entries, permissions = []) => {
    const e = { tool: 'grep', input: {}, result: { output: entries.map((x) => ({ entry: { path: x }, line: 1, text: `in ${x}\n` })), metadata: {} } };
    withoutSecrets(e, { directory: dir, permissions });
    return e.result.output.map((m) => m.entry.path);
  };
  assert.deepEqual(run(['.env', 'a/.env.local', 'prod.env', 'a/x.env.local', '.env.example', 'a.envrc', 'a.txt', 'link/key', 'a/inner', 'gone']), ['.env.example', 'a.envrc', 'a.txt']);
  const rules = [{ action: '*', resource: '*', effect: 'allow' }, { action: 'read', resource: 'private/*', effect: 'deny' }, { action: 'read', resource: '*.txt', effect: 'ask' }];
  assert.deepEqual(run(['a.txt', 'private/notes', 'a.envrc'], rules), ['a.envrc']);
});
