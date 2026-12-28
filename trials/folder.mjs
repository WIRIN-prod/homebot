// Task 2: may a project's folder on the server be mounted into its worker, at the same path?
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { box, check, cleanUp } from './box.mjs';

const ROOT = '/tmp/hbtrial-project';
if (process.getuid() !== 1000) throw new Error('This trial takes the server’s user to be number 1000, as here.');
fs.rmSync(ROOT, { recursive: true, force: true });
const sh = (cwd, command) => execFileSync('sh', ['-c', command], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const who = 'git config user.name t && git config user.email t@t.test';
const project = (name) => { const dir = path.join(ROOT, name); fs.mkdirSync(dir, { recursive: true }); sh(dir, `git init -q -b main && ${who} && echo one > a.txt && git add . && git commit -qm one`); return dir; };
const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;

try {
  const mine = project('mine'), other = project('other');
  sh(mine, 'git worktree add -q .worktrees/w1 -b w1');
  fs.symlinkSync('/etc/hostname', path.join(mine, 'link'));
  const b = await box({ name: 'folder', mounts: [{ from: mine, to: mine }] });
  const inside = async (command, o) => { const r = await b.exec(['sh', '-c', command], o); return { ...r, out: r.out.trim() }; };

  const main = await inside(`cd ${mine} && git status --porcelain --ignored && echo two >> a.txt && git commit -qam two && git log --oneline | wc -l`);
  const tree = await inside(`cd ${mine}/.worktrees/w1 && git status --porcelain && echo w >> a.txt && git commit -qam w && git log --oneline | wc -l`);
  check('same path: git works in the folder', main.code === 0 && main.out.endsWith('2'), main.out + main.err);
  check('same path: git works in a worktree made on the server', tree.code === 0 && tree.out === '2', tree.out + tree.err);
  check('same path: the server sees both commits', sh(mine, 'git log --all --oneline | wc -l') === '3');

  await inside(`echo x > ${mine}/made`);
  check('owner: a file made in the box is the server user’s', fs.statSync(path.join(mine, 'made')).uid === process.getuid());
  const seen = await inside(`ls ${other}; ls ${ROOT}`);
  check('other project: not there', !/other/.test(seen.out) && /No such file/.test(seen.err), seen.out);
  const link = await inside(`cat ${mine}/link; hostname`);
  const [through, own] = link.out.split('\n');
  check('link out: leads to the box’s own file', through === own && through !== sh('/', 'cat /etc/hostname'), link.out);

  // one writer that flushes each line, stopped in the middle of its work
  await inside(`cat > ${mine}/w.mjs <<'X'
import fs from 'node:fs';
const f = fs.openSync('lines.txt', 'a');
for (let i = 0; i < 200; i++) { fs.writeSync(f, 'line ' + i + ' ' + 'x'.repeat(5000) + '\\n'); fs.fsyncSync(f); await new Promise((r) => setTimeout(r, 20)); }
X
cd ${mine} && (setsid node w.mjs >/dev/null 2>&1 &)`);
  while (!(fs.statSync(path.join(mine, 'lines.txt'), { throwIfNoEntry: false })?.size > 20 * 5010)) await new Promise((r) => setTimeout(r, 50));
  await b.stop(); await b.start();
  const text = fs.readFileSync(path.join(mine, 'lines.txt'), 'utf8'), lines = text.split('\n').slice(0, -1);
  const whole = text.endsWith('\n') && lines.every((l, i) => l === `line ${i} ${'x'.repeat(5000)}`);
  check('sleep: stopped in the middle of writing, no line is cut', whole && lines.length < 200, `${lines.length} lines`);
  check('sleep: the folder is there after waking', (await inside(`wc -l < ${mine}/lines.txt`)).out === String(lines.length));

  await inside(`cat > ${mine}/s.mjs <<'X'
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('t.db', { timeout: 20000 });
for (let i = 0; i < 3000; i++) db.exec("insert into l values ('" + process.argv[2] + "', " + i + ")");
X
cd ${mine} && node -e "const {DatabaseSync:D}=require('node:sqlite');new D('t.db').exec('pragma journal_mode=wal;create table l(w,i)')"`);
  const rows = await inside(`cd ${mine} && (node s.mjs a & node s.mjs b & wait) && node -p "const {DatabaseSync:D}=require('node:sqlite');new D('t.db').prepare('select count(*) n from l').get().n"`, { ms: 40_000 });
  check('sqlite: two programs in one box lose nothing', rows.out === '6000', rows.out + rows.err.slice(-300));

  await inside(`printf '#!/bin/sh\\nid -u > /tmp/hbtrial-project/ran-on-server\\n' > ${mine}/.git/hooks/pre-commit && chmod +x ${mine}/.git/hooks/pre-commit`);
  // gVisor keeps files it wrote open for a while, and Linux runs no file that is open for writing
  let busy = '';
  try { sh(mine, 'git commit -q --allow-empty -m x'); } catch (e) { busy = String(e.stderr); }
  check('busy: a script written in the box cannot be run on the server until the box lets go of it (true proves the warning)', /Text file busy/.test(busy), busy);
  await b.stop();
  sh(mine, 'git commit -q --allow-empty -m x');
  check('hook: one written in the box runs on the server (true proves the warning)', fs.existsSync(path.join(ROOT, 'ran-on-server')));

  const odd = project('Prøve og test'), c = await box({ name: 'name', mounts: [{ from: odd, to: odd }] });
  const named = await c.exec(['sh', '-c', `cd ${quote(odd)} && echo ü > ${quote('blåbær 1.txt')} && git add . && git commit -qm two && git log --oneline | wc -l`]);
  check('name: spaces and other letters work the same', named.out.trim() === '2' && fs.existsSync(path.join(odd, 'blåbær 1.txt')), named.err);
} finally { await cleanUp(); fs.rmSync(ROOT, { recursive: true, force: true }); }
