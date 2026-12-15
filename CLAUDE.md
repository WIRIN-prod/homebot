# Rules for agents working on Homebot

## Worktrees and deploys (strict, owner rule 2026-12-15)

1. Before any build or deploy, run `git worktree list`. Run `git status` in every worktree.
2. Never leave work uncommitted in a worktree. Commit it on its branch, even if it isn't finished. Unfinished work gets a branch name or commit message that says so.
3. Do the work in worktrees, but build and deploy only from `main`, after the branch is merged. That covers the web app, the agents, tmuxlab, and the Android APK in `dist/`. Never build for real use from a feature branch or a worktree. The only exception is a throwaway check build written outside `dist/`, such as `/tmp`.
4. After the deploy, check that `git branch --no-merged main` lists nothing you deployed.
5. Pushing to GitHub still needs the owner's OK.
