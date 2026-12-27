// Who did what, when and from where. A row is written before what it records is done, so a change that cannot be
// recorded does not happen; a second row follows if it then fails or is refused. Never message text or a secret value.
import { requestId } from '../lib/trace.js';
import { fail } from './check.js';

const APP_TOOL_LOOKS = ['guide', 'list', 'get', 'logs', 'secrets'];

// every route of the agent service says here whether it is recorded: an action, false, or a function of the body
// that returns one. A route missing from this list cannot be registered (server.js).
const NOT = false;
export const ROUTES = {
  'GET /healthz': NOT, 'GET /readyz': NOT, 'GET /api/status': NOT,
  // apps' own addresses, webhooks, Caddy's question (whoIs records terminals itself)
  '* /gate': NOT, 'GET /api/busy': NOT, 'GET /open-app': NOT, 'POST /hook/:app/:token': NOT, 'GET /auth': NOT,
  // signing in records itself: who is asking is known only part of the way through
  'GET /api/auth/state': NOT, 'POST /api/auth/login': 'auth.login', 'POST /api/auth/setup': 'auth.setup', 'POST /api/auth/logout': 'auth.logout',
  'POST /api/auth/invitation': NOT, 'POST /api/auth/join': 'invitation.join', 'POST /api/auth/forgot': 'password.forgot', 'POST /api/auth/reset': 'password.reset',
  'POST /api/auth/two-step': 'auth.two-step', 'POST /api/auth/two-step/start': NOT, 'POST /api/auth/two-step/confirm': 'two-step.on',

  'GET /api/account': NOT, 'POST /api/account/name': NOT, 'POST /api/account/password': 'password.change',
  'POST /api/account/sessions/end': 'session.end', 'POST /api/account/sessions/end-others': 'session.end-others',
  'GET /api/two-step': NOT, 'POST /api/two-step/off': 'two-step.off', 'POST /api/two-step/codes': 'two-step.codes', 'POST /api/two-step/require': 'two-step.require',

  'GET /api/people': NOT, 'GET /api/people/access': 'access-list.export', 'POST /api/people/remove': 'person.remove', 'POST /api/people/suspend': 'person.suspend', 'POST /api/people/restore': 'person.restore',
  'POST /api/people/data': 'person.data', 'POST /api/people/role': 'role.set', 'POST /api/people/reset-link': 'password.reset-link', 'POST /api/people/reset-two-step': 'two-step.reset',
  'GET /api/people/one': NOT, 'POST /api/people/sessions/end': 'session.end',
  'GET /api/workspaces': NOT, 'POST /api/workspaces/stop': 'workspace.stop', 'POST /api/workspaces/sleep': 'workspace.sleep',
  'GET /api/space-rules': NOT, 'POST /api/space-rules': 'workspace.rules',
  'POST /api/invitations': 'invitation.make', 'POST /api/invitations/cancel': 'invitation.cancel',
  'GET /api/teams': NOT, 'POST /api/teams': 'team.make', 'POST /api/teams/rename': 'team.rename', 'POST /api/teams/archive': 'team.archive',
  'POST /api/teams/members': 'team.member.set', 'POST /api/teams/members/remove': 'team.member.remove',

  'GET /api/opencode/status': NOT, 'POST /api/opencode/install': 'provider.install', 'POST /api/opencode/restart': 'provider.restart',
  'GET /api/opencode/providers': NOT, 'GET /api/opencode/providers/known': NOT, 'GET /api/opencode/providers/uses': NOT,
  'POST /api/opencode/providers/save': 'provider.save', 'POST /api/opencode/providers/test': 'provider.test', 'POST /api/opencode/providers/models': 'provider.models',
  'POST /api/opencode/providers/remove': 'provider.remove', 'POST /api/opencode/providers/default': 'provider.default',
  'POST /api/opencode/providers/signin/start': 'provider.signin.start', 'POST /api/opencode/providers/signin/status': NOT,
  'POST /api/opencode/providers/signin/complete': 'provider.signin', 'POST /api/opencode/providers/signin/cancel': NOT,
  'POST /api/opencode/providers/accounts/activate': 'provider.account.use', 'POST /api/opencode/providers/accounts/remove': 'provider.account.remove',

  'GET /api/config/opencode': NOT, 'GET /api/config/mcp': NOT, 'GET /api/config/opencode/settings': NOT, 'GET /api/config/opencode/loaded': NOT,
  'GET /api/config/skills': NOT, 'GET /api/config/plugins': NOT, 'GET /api/config/plugins/search': NOT,
  'POST /api/config/opencode': 'settings.change', 'POST /api/config/opencode/add': 'settings.change', 'POST /api/config/opencode/undo': 'settings.change',
  'POST /api/config/opencode/edit': 'settings.change', 'POST /api/config/opencode/settings': 'settings.change', 'POST /api/config/opencode/check': NOT,
  'POST /api/config/opencode/trust': 'folder.trust', 'POST /api/config/mcp': 'mcp.add', 'POST /api/config/mcp/remove': 'mcp.remove', 'POST /api/config/mcp/check': 'mcp.check',
  'POST /api/config/plugins': 'plugin.change', 'POST /api/config/reload': NOT,

  'GET /api/defaults': NOT, 'POST /api/defaults': 'defaults.change',

  // reading someone else's chat is recorded where it happens (server.js, `seen`)
  'GET /api/chats': NOT, 'GET /api/chats/search': NOT, 'GET /api/chats/others': NOT, 'GET /api/chats/:id/events': NOT, 'GET /api/chats/:id/last': NOT, 'GET /api/chats/:id/older': NOT, 'GET /api/chats/:id/inside': NOT,
  'POST /api/chats/:id/stop': NOT, 'POST /api/chats/:id/unqueue': NOT, 'POST /api/chats/:id/restart': NOT, 'POST /api/chats/:id/control': NOT, 'POST /api/chats/:id/answer': 'approval.answer',
  'GET /api/build': NOT, 'GET /api/workspace': NOT, 'GET /api/notices': NOT, 'POST /api/uploads': NOT, 'GET /api/catalog': NOT, 'GET /api/usage': NOT, 'GET /api/usage/history': NOT, 'GET /api/usage/report': NOT, 'GET /api/prices': NOT, 'POST /api/prices': 'price.change',
  'GET /api/budgets': NOT, 'POST /api/budgets': (b) => (b.remove ? 'budget.remove' : 'budget.set'),
  'GET /library/files': NOT, 'GET /library/read': NOT, 'GET /library/raw': NOT, 'GET /library/asset': NOT, 'GET /library/page': NOT, 'GET /library/search': NOT,
  'GET /api/files': NOT, 'GET /api/changes': NOT, 'GET /api/git': NOT, 'GET /api/memory': NOT, 'POST /api/memory': 'memory.change',
  'GET /api/diff': NOT, 'GET /api/git/pr': NOT, 'GET /api/git/prs': NOT, 'GET /api/git/pr/detail': NOT, 'POST /api/git/message': NOT,
  'POST /api/git/commit': 'git.commit', 'POST /api/git/pr/create': 'git.pr', 'POST /api/git/pr/merge': 'merge', 'POST /api/git/switch': 'git.switch', 'POST /api/git/push': 'git.push', 'POST /api/git/pull': 'git.pull',
  'POST /api/shell': 'command.run',
  'GET /api/worktrees': NOT, 'POST /api/worktrees/remove': 'worktree.remove',
  'GET /api/quick': NOT, 'POST /api/quick': (b) => (b.remove ? 'quick.remove' : 'quick.save'),

  // the agents' tools
  'POST /api/terminal/run': 'command.run', 'POST /api/terminal/read': NOT, 'POST /api/ui/:name': NOT,
  'POST /api/apps/tool': (b) => !APP_TOOL_LOOKS.includes(b.tool) && 'agent.app', 'POST /api/tickets/tool': (b) => b.tool !== 'ticket_list' && 'agent.ticket',
  'POST /api/workflows/tool': NOT, 'POST /api/ticket-draft/tool': NOT,

  'GET /api/workflows/options': NOT, 'GET /api/workflows/:id/draft': NOT, 'POST /api/workflows/:id/draft': NOT, 'POST /api/workflows/:id/chat': NOT,
  'GET /api/ticket-draft': NOT, 'POST /api/ticket-draft': NOT, 'POST /api/ticket-draft/chat': NOT,
  'GET /api/apps': NOT, 'GET /api/apps/overview': NOT, 'GET /api/apps/runs': NOT, 'GET /api/apps/runs/:run': NOT, 'GET /api/apps/flows': NOT,
  'GET /api/apps/:id': NOT, 'GET /api/apps/:id/canvas': NOT, 'GET /api/apps/:id/runs/:run': NOT,
  'POST /api/apps/:id/run': 'app.run', 'POST /api/apps/:id/secrets': (b) => (b.remove ? 'secret.remove' : 'secret.set'), 'POST /api/apps/:id/settings': 'app.settings',
  'POST /api/apps/:id/pause': 'app.pause', 'POST /api/apps/:id/mute': NOT, 'POST /api/apps/:id/hook': 'app.access.webhook', 'POST /api/apps/:id/schedule': 'app.schedule',
  'POST /api/apps/:id/start': NOT, 'POST /api/apps/:id/back': 'app.back', 'POST /api/apps/:id/awake': 'app.awake', 'POST /api/apps/:id/anyone': 'app.access.anyone',
  'POST /api/apps/:id/devices': 'app.access.devices', 'POST /api/apps/:id/claude': 'app.access.claude', 'POST /api/apps/:id/share': 'app.access.share', 'POST /api/apps/:id/delete': 'app.delete',

  'GET /api/account/agents': NOT, 'POST /api/account/agents/signin': 'agent.signin', 'POST /api/account/agents/code': NOT,
  'POST /api/account/agents/signout': 'agent.signout', 'POST /api/org/personal-signin': 'agent.signin.allow',
  // the export records itself (server.js), with what was asked for
  'GET /api/audit': NOT, 'GET /api/audit/export': NOT, 'POST /api/audit/retention': 'audit.retention',
  'POST /api/account/notice': NOT,
  'GET /api/exports': NOT, 'POST /api/exports': 'data.export', 'GET /api/exports/:id/file': 'data.export.download',
  'GET /api/deletions': NOT, 'POST /api/deletions': 'data.delete', 'POST /api/deletions/cancel': 'data.delete.cancel', 'GET /api/retention': NOT, 'POST /api/retention': 'data.retention',
  'GET /api/secrets': NOT, 'POST /api/secrets': 'secret.set', 'POST /api/secrets/remove': 'secret.remove',
  'GET /api/pipelines': NOT, 'POST /api/pipelines': 'pipeline.edit', 'POST /api/pipelines/start': 'pipeline.start', 'GET /api/pipelines/:id': NOT,
  'POST /api/pipelines/:id/ok': 'deploy.ok', 'POST /api/pipelines/:id/stop': 'pipeline.stop', 'POST /api/pipelines/:id/again': 'pipeline.start',
  'GET /api/tasks': NOT, 'GET /api/tasks/:id': NOT, 'GET /api/tasks/:id/feedback': NOT, 'POST /api/tasks': NOT, 'POST /api/tasks/workflows': NOT, 'POST /api/tasks/board': NOT,
  'POST /api/tasks/:id/edit': NOT, 'POST /api/tasks/:id/move': NOT, 'POST /api/tasks/:id/approve': 'step.approve', 'POST /api/tasks/:id/answer': NOT,
  'POST /api/tasks/:id/continue': NOT, 'POST /api/tasks/:id/sendback': NOT, 'POST /api/tasks/:id/stop': NOT, 'POST /api/tasks/:id/remove': NOT,
  'POST /api/schedules': NOT, 'POST /api/projects': NOT, 'POST /api/sessions': NOT, 'POST /api/sessions/:sid': NOT,
  'POST /api/sessions/:sid/send': NOT, 'POST /api/sessions/:sid/resume': NOT, 'POST /api/sessions/:sid/unwait': NOT, 'POST /api/sessions/:sid/fork': NOT, 'POST /api/sessions/:sid/close': NOT,
};

// what a request was about, from the fields that name things. Anything that may carry a secret or a message
// (value, password, code, key, token, command, text) is not one of them.
const NAMES = ['id', 'model', 'person', 'team', 'role', 'to', 'data', 'project', 'name', 'kind', 'owner', 'app', 'tool', 'agent', 'scope', 'cwd', 'chat', 'sid', 'pr', 'branch', 'action', 'step', 'run', 'decision', 'on', 'archived', 'shared', 'email', 'period', 'money', 'tokens', 'warnAt', 'stopRunning', 'unknown', 'remove', 'days', 'whose', 'via'];
export function targetOf(...found) {
  const all = Object.assign({}, ...found);
  const named = NAMES.filter((n) => ['string', 'number', 'boolean'].includes(typeof all[n]) && all[n] !== '');
  // every field gets its share of what is kept, so a long one cannot push another out; anything but a plain word is quoted
  const share = Math.min(120, Math.floor(KEPT / (named.length || 1)) - 12); // at least 27, with every name there is
  return named.map((n) => { const v = String(all[n]); return `${n}=${/^[\w.,:@/+#-]*$/.test(v) && v.length <= share ? v : quoted(v, share)}`; }).join(' ');
}
const KEPT = 1500;
const quoted = (v, max) => {
  let q = JSON.stringify(v);
  for (let n = max; q.length > max; n -= 4) q = JSON.stringify(`${v.slice(0, Math.max(0, n))}…`);
  return q;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const uuid = (v) => (typeof v === 'string' && UUID.test(v) ? v : null);
const text = (v, max = 500) => String(v ?? '').replaceAll('\0', '').slice(0, max);

// `client`: to write inside a transaction under way, so that the row and the change stand or fall together.
// With no database there are no accounts, and nobody to record.
export const createAudit = (db) => async ({ action, target, result = 'allowed', actor = 'person', user, org, team, ref, address, session, request = requestId() }, client) => {
  if (!db) return;
  const sql = 'insert into audit (org_id, actor, user_id, ref, team_id, action, target, result, address, session, request) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)';
  const values = [uuid(org), actor, uuid(user), text(ref), uuid(team), action, text(target, KEPT), result, text(address).slice(0, 100), uuid(session), uuid(request)];
  try { await (client ? client.query(sql, values) : db.query(sql, values)); } catch (e) {
    console.error(`audit: ${e.message}`);
    throw fail(503, 'This could not be written to the audit log, so it was not done.');
  }
};
