// The host workspace: agents, terminals and pipelines run on the server itself, as before there were accounts. Only a
// one-person Homebot that upgraded keeps it, since whatever runs there can read everything on the server.
export const HOST_KEPT = 'This Homebot still runs agents on the server itself (the host workspace), where they can read everything on it, so nobody else can be invited. Turn it off first: see “Moving into a workspace” in the guide.';

// Asked once at each start. `had`: this install was in use before (its workspace.json is there).
// `env`: HOMEBOT_WORKSPACES=on keeps everything in workspaces whatever is stored.
export async function hostWorkspace(db, { had, env, record }) {
  if (env === 'on') return false;
  const [{ kept, people, org_id: org }] = await db.query('select * from homebot_host_workspace()');
  const keep = kept ?? (had && people <= 1);
  if (kept === null) {
    if (keep) await record({ action: 'host.keep', actor: 'server', org, target: 'the host workspace stays on for the owner' });
    await db.query('select homebot_keep_host_workspace($1)', [keep]);
  }
  if (keep && people > 1) { console.error('The host workspace is stored as on, but more than one person has an account: everything runs in workspaces.'); return false; }
  if (keep) console.warn('Warning: the host workspace is on. Agents and terminals run as this server’s user and can read everything on it. Nobody else can be invited while it is.');
  return keep;
}
