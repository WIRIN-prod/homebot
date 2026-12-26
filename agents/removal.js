// What ends with a person's access or with one of their sessions. Later parts add what they start here
// (workspaces, secrets), so that one call ends all of it.
import { idOf } from './places.js';

// The connections held open for someone: chat streams and terminals. Each is closed at once when it is cut, and
// otherwise within a check of its session or its right ending some other way (expiry, a password reset, the server command).
export function createLive(auth, every = 5000) {
  const open = new Set();
  return {
    // `end` closes the connection; `still` says whether they may still have it; returns what to call when it has closed
    hold(who, end, { ping, chat, still = () => true } = {}) {
      const it = { user: who.user, session: who.id, end, chat };
      open.add(it);
      const check = async () => {
        const may = async () => await auth.alive(it.session) && still();
        if (!await may().catch(() => false)) return end(); // what cannot be checked is closed
        ping?.();
      };
      // the first check comes at a random time: streams opened together (a restart) would else all ask at once for ever
      let timer = setTimeout(() => { check(); timer = setInterval(check, every); }, Math.random() * every);
      return () => { clearTimeout(timer); open.delete(it); }; // clears either kind
    },
    cut(test) { for (const it of [...open]) if (test(it)) it.end(); },
  };
}

// Stops everything a person has running or waiting to run. What they made stays with the organisation.
export async function stopPerson(user, { live, workspace, tasks, pipelines, queue, apps, owners, signin, stop }, why) {
  live.cut((it) => it.user === user);
  tasks?.stopFor(user, why); // before the chats, so a ticket does not take a stopped chat for a failure
  workspace.stopFor(user, why);
  await pipelines?.stopFor(user);
  queue?.drop((j) => j.person === user);
  signin?.forget(user);
  await stop?.(user); // their workspace, with their terminals and what runs in it
  // their own apps' schedules and webhooks; a team's are the team's
  for (const id of owners?.privateOf(user) || []) await apps.pause(id, true).catch((e) => console.error(`apps: ${id}: ${e.message}`));
}

// what a removed person still owns
export const owned = (user, { workspace, tasks, owners }) => workspace.owned(user) + (tasks?.owned(user) || 0) + (owners?.count(user) || 0);

// hands what a removed person owned to someone else. Deleting it instead waits its time first (data-delete.js).
export async function handOver(user, to, { workspace, tasks, owners }) {
  tasks?.handOver(user, to);
  workspace.handOver(user, to);
  await owners?.handOver(user, to); // their own secrets are not handed on
}

// A team project's workspace is shared, so what someone started there is not theirs to find: when they lose the right to
// run things in it, it is stopped, which ends every process there and keeps the files. `change` takes the access away;
// who could run where is asked before it, and the workspaces are stopped after, when nothing new of theirs can start.
const RANK = { viewer: 0, member: 1, admin: 2 };
// what a person may run things with: their role in the organisation and in each team that is not archived
const rightsOf = (db, who, person) => db.as(who, async (c) => (await c.query(`select (select m.role from memberships m join users u on u.id = m.user_id where m.user_id = $1 and u.removed is null) as org,
    (select json_object_agg(m.team_id, m.role) from team_members m join teams t on t.id = m.team_id where m.user_id = $1 and t.archived is null) as teams`, [person])).rows[0]);

// whether, with these rights, a person may change an app, and so read its webhook's address (access.js useApp)
const usesApp = (rights, person, app) => !!rights.org && rights.org !== 'viewer'
  && (rights.org === 'admin' || (app.team ? (RANK[rights.teams?.[app.team]] ?? 0) > 0 : app.user === person));

// Whoever may no longer change an app has seen its webhook's address, and may have kept its Homebot key: both are
// replaced, and whose app it is are told to copy the address anew.
export async function appKeysLost({ db, owners, box, notices }, who, person, change) {
  if (!db || !owners || !box) return change();
  await owners.adopt();
  const before = await rightsOf(db, who, person);
  const done = await change();
  const after = await rightsOf(db, who, person);
  for (const { id } of box.list()) {
    const app = owners.of(id);
    if (!app || app.org !== who.org || !usesApp(before, person, app) || usesApp(after, person, app)) continue;
    try {
      if (await box.rekey(id)) notices.add({ kind: 'failed', title: `New webhook address: ${id}`, text: 'Someone who could see the old address lost access to this app. Copy the new one from the app’s page.', url: `/?app=${encodeURIComponent(id)}`, app: id });
    } catch (e) { console.error(`apps: ${id}: ${e.message}`); }
  }
  return done;
}
export async function accessLost({ db, spaces, projects }, who, person, change) {
  if (!spaces.isolated) return change();
  const rights = () => rightsOf(db, who, person);
  const before = await rights();
  const done = await change();
  const after = await rights();
  // gone or suspended people have no role left to read, and lose what they had
  const down = (was, is) => (RANK[was] ?? -1) > (RANK[is] ?? -1);
  const all = down(before.org, after.org) && before.org === 'admin';
  const teams = new Set(Object.entries(before.teams || {}).filter(([team, role]) => role !== 'viewer'
    && (down(role, after.teams?.[team]) || down(before.org, after.org))).map(([team]) => team));
  await stopTeams(spaces, who, projects().filter((p) => p.team && (all || teams.has(p.team))));
  return done;
}

export const stopTeams = (spaces, who, projects) => Promise.all(projects.map((p) => spaces.halt(idOf('p', who.org, p.id))
  .catch((e) => { if (e.status !== 404) console.error(`workspaces: ${e.message}`); })));
