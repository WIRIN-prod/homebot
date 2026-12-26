// Why Homebot itself still needs a worktree: a project, a chat or a ticket. What git and the terminals say is git.js's.
import fs from 'node:fs';
import path from 'node:path';

const real = (dir) => { try { return fs.realpathSync(dir); } catch { return path.resolve(dir); } };

// of a ticket: its own folder, or one of its inner tickets'
export const ticketsOf = (tickets, dir) => tickets.filter((t) => t.cwd && (real(t.cwd) === real(dir) || dir.startsWith(`${t.cwd}--`)));

// why it must stay, or ''. `pullRequest(cwd, pr)`: asked where the folder is; null when it cannot be found out
export async function heldBy(dir, { projects, sessions, tickets, stateOf, pullRequest, seeChat = () => true }) {
  const at = real(dir), inside = (cwd) => !!cwd && `${real(cwd)}/`.startsWith(`${at}/`);
  if (projects.some((p) => inside(p.cwd))) return 'A project uses this folder.';
  // a ticket's step chats stay after it ends: they count while they are at work, and the ticket rules cover the rest
  const chat = sessions.find((s) => inside(s.cwd) && (!s.ticket || s.state === 'working' || s.state === 'needs' || s.waiting || s.resume));
  if (chat) return seeChat(chat) ? `The chat “${chat.name}” uses it. Close the chat first.` : 'A chat you cannot see uses it.';
  for (const t of ticketsOf(tickets, dir)) {
    const state = stateOf(t);
    if (state === 'running') return `Ticket #${t.n} is running.`;
    if (state !== 'done') return `Ticket #${t.n} is not finished, and could still be continued.`;
    if (!t.pr || t.merged) continue;
    const found = await pullRequest(t.cwd, t.pr).catch(() => null);
    if (!found) return `Homebot cannot find out whether the pull request of #${t.n} is still open.`;
    if (found.state === 'OPEN') return `The pull request of #${t.n} is still open.`;
  }
  return '';
}
