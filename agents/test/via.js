// The git, folder, build and terminal functions as the tests call them: straight, or with HOMEBOT_TEST_RUNNER set,
// through a runner on a socket, as they are asked for in a workspace (runner.test.js runs them that way).
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import * as checks from '../branch-check.js';
import * as git from '../git.js';
import { host, remote } from '../places.js';
import { createRunner } from '../runner.js';

// the workspace a board or a pipeline is told to work in (null: this server)
export let away = null;
export const api = { ...host, githubRepo: git.githubRepo, joinWorktree: git.joinWorktree, closeWorktree: git.closeWorktree, checkBranch: checks.checkBranch, NEEDS_YOU: (await import('../terminal.js')).NEEDS_YOU };

if (process.env.HOMEBOT_TEST_RUNNER) {
  if (!process.env.TMUXLAB_SOCKET?.startsWith('hbr')) throw new Error('A tmux socket of the test’s own, never yours.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'via-')), keyFile = path.join(dir, 'key'), socket = path.join(dir, 's');
  fs.writeFileSync(keyFile, 'k');
  const server = createRunner({ root: os.tmpdir(), keyFile, jobs: path.join(dir, 'jobs') });
  await new Promise((ok) => server.listen(socket, ok));
  server.unref();
  const there = remote({ connect: async () => net.connect(socket), key: 'k', root: os.tmpdir() });
  // a stand-in passed to a function (a fake gh, a fake model) cannot cross a connection
  away = there;
  api.checkBranch = there.checkBranch;
  for (const name of Object.keys(there)) if (api[name]) api[name] = (...args) => (args.some((a) => typeof a === 'function') ? git[name] : there[name])(...args);
}
export const { addWorktree, changes, closeWorktree, commitAll, diffOf, githubRepo, joinWorktree, latestBuild, mergePullRequest, NEEDS_YOU, openPulls, prDetail, prFeedback, pullBranch, pullRequest, pushBranch, removeWorktree, repo, run, screen, shell, suggestMessage, switchBranch, checkBranch, worktrees } = api;
