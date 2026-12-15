# Rules for agents working on Homebot

## Worktrees and deploys (strict, owner rule 2026-12-15)

1. Before any build or deploy, run `git worktree list`. Run `git status` in every worktree.
2. Never leave work uncommitted in a worktree. Commit it on its branch, even if it isn't finished. Unfinished work gets a branch name or commit message that says so.
3. Deploy only from `main`. Whatever is deployed must be merged into `main` first: the web app, agents, tmuxlab, and the Android APK. Never deploy from a feature branch or a worktree.
4. After the deploy, check that `git branch --no-merged main` lists nothing you deployed.
5. Pushing to GitHub still needs the owner's OK.
