// Which settings screens are Admin's and which are not, and what an Admin screen says before it ends something.

// each Admin screen and the permission it takes to have it
export const ADMIN = { people: 'people', teams: 'team.members', organisation: 'people', workspaces: 'team.members', members: 'chats.others', audit: 'audit', data: 'data', status: 'server', costs: 'team.members' };

// `me` as /api/workspace says it (null: nobody has said, so nothing is hidden). Someone alone has no Admin area and
// none of what only several people need; so does someone who looks after nobody.
export function areas(tabs, me) {
  const can = (p) => !me?.why?.[p];
  const hidden = new Set([
    ...(me?.alone ? ['teams', 'members', 'organisation'] : []),
    ...(me && !me.spaces ? ['workspaces'] : []),
    // one you may not use is not shown; Teams, Data and Usage and costs have something for everyone
    ...Object.keys(ADMIN).filter((tab) => !['teams', 'data', 'costs'].includes(tab) && !can(ADMIN[tab])),
  ]);
  const shown = tabs.filter((t) => !hidden.has(t));
  const split = !!me && !me.alone && can('team.members');
  const admin = split ? Object.keys(ADMIN).filter((t) => shown.includes(t) && can(ADMIN[t])) : [];
  return { admin, rest: shown.filter((t) => !admin.includes(t)) };
}

// the permission each other settings screen takes; a screen not named is for everyone
const NEEDS = { ...ADMIN, costs: 'see', teams: 'see', data: 'account', connectors: 'tools', providers: 'providers', opencode: 'tools', shared: 'tools', secrets: 'secrets', security: 'account' };
const AGENTS = ['connectors', 'providers', 'opencode', 'shared'];
const YOU = ['security', 'notifications', 'appearance'];

// the settings list, the same at both sizes: ids (in the list's order) as [group, ids], empty groups included
export function settingsGroups(ids, me) {
  const { admin, rest } = areas(ids, me);
  return [['Agents', ids.filter((id) => AGENTS.includes(id))], ['You', ids.filter((id) => YOU.includes(id))], ['Admin', ids.filter((id) => admin.includes(id))],
    ['This server', ids.filter((id) => rest.includes(id) && !AGENTS.includes(id) && !YOU.includes(id))]];
}
// what the Settings button opens on a desktop
export const firstScreen = (ids, me) => settingsGroups(ids, me).flatMap(([, list]) => list).find((id) => !me?.why?.[NEEDS[id]]);

const some = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// "ends 3 sessions and 2 running tickets", from what people/one says
export function ends({ sessions = [], chats = 0, tickets = 0, pipelines = 0 }) {
  const parts = [
    sessions.length && some(sessions.length, 'session'),
    chats && some(chats, 'working chat'),
    tickets && some(tickets, 'running ticket'),
    pipelines && some(pipelines, 'queued pipeline run'),
  ].filter(Boolean);
  if (!parts.length) return 'They have no session and nothing running now.';
  return `This ends ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]}.`;
}

// the form of a workspace's rules (GB, one address a line) and what the service takes (MB, lists)
const lines = (text) => text.split(/[\s,]+/).filter(Boolean);
export const rulesForm = ({ limits = {}, only = null, allow = [] } = {}) => ({
  cpus: String(limits.cpus ?? ''), memory: limits.memoryMb ? String(limits.memoryMb / 1024) : '', disk: String(limits.diskGb ?? ''),
  only: (only || []).join('\n'), allow: allow.map((a) => `${a.address}:${a.port}`).join('\n'),
});
export const rulesBody = (f) => ({
  limits: Object.fromEntries([['cpus', f.cpus, 1], ['memoryMb', f.memory, 1024], ['diskGb', f.disk, 1]].filter(([, v]) => v !== '').map(([k, v, x]) => [k, Math.round(Number(v) * x * 100) / 100])),
  only: lines(f.only).length ? lines(f.only) : null,
  allow: lines(f.allow).map((line) => { const at = line.lastIndexOf(':'); return { address: line.slice(0, at), port: Number(line.slice(at + 1)) }; }),
});
