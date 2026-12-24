// What ends with a person's access or with one of their sessions. Later parts add what they start here
// (workspaces, secrets), so that one call ends all of it.

// The connections held open for someone: chat streams and terminals. Each is closed at once when it is cut, and
// otherwise within a check of its session or its right ending some other way (expiry, a password reset, the server command).
export function createLive(auth, every = 5000) {
  const open = new Set();
  return {
    // `end` closes the connection; `still` says whether they may still have it; returns what to call when it has closed
    hold(who, end, { ping, chat, still = () => true } = {}) {
      const it = { user: who.user, session: who.id, end, chat };
      open.add(it);
      const timer = setInterval(async () => {
        const may = async () => await auth.alive(it.session) && still();
        if (!await may().catch(() => false)) return end(); // what cannot be checked is closed
        ping?.();
      }, every);
      return () => { clearInterval(timer); open.delete(it); };
    },
    cut(test) { for (const it of [...open]) if (test(it)) it.end(); },
  };
}

// Stops everything a person has running or waiting to run. What they made stays with the organisation.
export async function stopPerson(user, { live, workspace, tasks, pipelines, queue, apps, owners, signin, stop }, why) {
  live.cut((it) => it.user === user);
  tasks?.stopFor(user, why); // before the chats, so a ticket does not take a stopped chat for a failure
  workspace.stopFor(user, why);
  pipelines?.stopFor(user);
  queue?.drop((j) => j.person === user);
  signin?.forget(user);
  await stop?.(user); // their workspace, with their terminals and what runs in it
  // their own apps' schedules and webhooks; a team's are the team's
  for (const id of owners?.privateOf(user) || []) await apps.pause(id, true).catch((e) => console.error(`apps: ${id}: ${e.message}`));
}

// what a removed person still owns
export const owned = (user, { workspace, tasks, owners }) => workspace.owned(user) + (tasks?.owned(user) || 0) + (owners?.count(user) || 0);

// hands what a removed person owned to someone else, or with no `to` deletes it
export async function handOver(user, to, { workspace, tasks, apps, owners, secrets }) {
  tasks?.handOver(user, to);
  workspace.handOver(user, to);
  if (to) return owners?.handOver(user, to); // their own secrets are not handed on
  await secrets?.forget(user);
  // deleted: their own apps (into the apps' trash folder), not a team's, nor one Prefect still runs
  for (const id of owners?.privateOf(user) || []) {
    if (apps.isOld(id)) continue;
    await apps.remove(id);
    await owners.release(id);
  }
}
