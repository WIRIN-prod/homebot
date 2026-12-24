// Whose each app and uploaded file is (the apps and uploads tables), and the apps as one person may use them: the
// same checks for the Apps screen and for an agent's tools. An app's own address is checked by gate.js with mayOpen.
import path from 'node:path';
import { EVERYTHING } from './access.js';
import { ID_RE } from './apps.js';
import { fail } from './check.js';

const missing = (id) => fail(404, `There is no app called ${id}.`);
const taken = (id) => fail(409, `The name “${id}” is taken. Pick another name.`);

export function createAppOwners(db, ids) { // ids: the apps there are on disk
  let known = null; // id -> { user, team, shared }, as the table holds it
  const load = async () => new Map((await db.service((c) => c.query('select id, org_id, user_id, team_id, shared from apps'))).rows
    .map((r) => [r.id, { org: r.org_id, user: r.user_id, team: r.team_id || undefined, shared: r.shared }]));
  // an app with no owner was made before there were owners: it is the first administrator's
  // shortcut: reads every app's manifest each time someone's rights are asked; remember the ids once there are hundreds
  async function adopt() {
    known ||= await load();
    const unowned = ids().filter((id) => !known.has(id));
    if (!unowned.length) return;
    const [first] = await db.query('select org_id, user_id from homebot_first_owner()');
    if (!first) return;
    await db.service(async (c) => {
      for (const id of unowned) await c.query('insert into apps (id, org_id, user_id) values ($1, $2, $3) on conflict do nothing', [id, first.org_id, first.user_id]);
    });
    known = await load();
  }
  const reload = async () => { known = await load(); };
  const write = async (sql, values) => { await db.service((c) => c.query(sql, values)); await reload(); };
  const mine = (user) => [...known || []].filter(([, a]) => a.user === user);

  return {
    adopt,
    of: (id) => known?.get(id),
    // the name is taken by whoever makes the app first; false: it was already theirs
    async claim(who, id, team) {
      try {
        await db.as(who, (c) => c.query('insert into apps (id, org_id, user_id, team_id) values ($1, $2, $3, $4)', [id, who.org, who.user, team || null]));
      } catch (e) {
        if (e.code === '23505') { await reload(); return false; }
        if (e.code === '42501') throw fail(403, 'You may not add apps to that team.');
        throw e;
      }
      await reload();
      return true;
    },
    release: (id) => write('delete from apps where id = $1', [id]),
    share: (id, on) => write('update apps set shared = $2 where id = $1', [id, on === true]),
    async mayOpen(session, id) {
      if (!known?.has(id)) await adopt(); // not at every request: a page is many of them
      return (await db.query('select homebot_may_open($1, $2) as ok', [session, id]))[0].ok;
    },
    // removing a person: what was theirs alone, how much there is, and whose it becomes
    ofTeam: (team) => [...known || []].filter(([, a]) => a.team === team).map(([id]) => id),
    privateOf: (user) => mine(user).filter(([, a]) => !a.team).map(([id]) => id),
    count: (user) => mine(user).filter(([, a]) => !a.team).length,
    async handOver(user, to) {
      await db.service((c) => c.query('update uploads set user_id = $2 where user_id = $1', [user, to]));
      await write('update apps set user_id = $2 where user_id = $1', [user, to]);
    },

    // uploaded files: a chat is given only what the person sending uploaded
    addUpload: (who, file) => db.as(who, (c) => c.query('insert into uploads (id, org_id, user_id) values ($1, $2, $3)', [path.basename(file), who.org, who.user])),
    // a file with no row was uploaded before there were owners: the first administrator's (`first`: that is who asks)
    async ownUploads(who, files, first) {
      if (!files.length) return files;
      const names = files.map((f) => path.basename(f));
      const rows = (await db.as(who, (c) => c.query('select id, user_id from uploads where id = any($1)', [names]))).rows;
      const whose = new Map(rows.map((r) => [r.id, r.user_id]));
      if (!names.every((n) => (whose.has(n) ? whose.get(n) === who.user : first))) throw fail(400, 'Attach the file again.');
      return files;
    },
  };
}

// The apps (app-api.js) as the person `me` (access.js) may use them. `team`: whose a new app is, from the chat
// that makes it. What they may not see is, to them, not there.
export function appsFor(apps, me, owners, { who, team } = {}) {
  if (me === EVERYTHING || !owners) return apps;
  // one Prefect still runs is for those who run the server: all of them share its worker
  const sees = (id) => me.seeApp(id) && (me.runsServer || !apps.isOld(id));
  const see = (id) => { if (!sees(id)) throw missing(id); };
  const use = (id) => { see(id); if (!me.useApp(id)) throw fail(403, 'You may see this app, not change it.'); };
  const lead = (id) => { use(id); if (!me.leadsApp(id)) throw fail(403, 'Only whose app it is, or who leads its team, can do that.'); };
  const admin = () => { if (!me.runsServer) throw fail(403, 'Only an organisation administrator can see Prefect.'); };
  const guarded = (check, what) => async (id, ...args) => { check(id); return apps[what](id, ...args); };
  // a name somebody else has is refused before anything looks at their app's data or secrets
  const free = (id) => { if (owners.of(id)) { if (!sees(id)) throw taken(id); use(id); } };
  const only = (object) => Object.fromEntries(Object.entries(object).filter(([id]) => sees(id)));
  const flags = (id) => ({ shared: !!owners.of(id)?.shared, team: owners.of(id)?.team, mayChange: me.useApp(id), mayOpen: me.leadsApp(id) });

  return {
    guide: apps.guide,
    async test(args) { free(args.id); return apps.test(args); },
    async create(args) {
      if (!ID_RE.test(args.id || '')) return apps.create(args); // refused there, with its own words
      free(args.id);
      const made = await owners.claim(who, args.id, team);
      if (!made) free(args.id);
      try { return await apps.create(args); } catch (e) { if (made) await owners.release(args.id); throw e; }
    },
    update: async (args) => { use(args.id); return apps.update(args); },
    list: async () => (await apps.list()).filter((a) => sees(a.id)).map((a) => ({ ...a, ...flags(a.id) })),
    async get(id, options) {
      see(id);
      const { hook, versions, ...app } = await apps.get(id, options);
      return { ...app, ...flags(id),
        // the webhook's address starts the app, and a version's chat may be somebody's own
        ...(hook && me.useApp(id) ? { hook } : {}),
        ...(versions ? { versions: versions.map(({ chat, ...v }) => (chat && (!chat.id || me.seeChat(chat.id)) ? { ...v, chat } : v)) } : {}) };
    },
    runOf: (id, run) => { see(id); return apps.runOf(id, run); },
    canvas: (id, run) => { see(id); return apps.canvas(id, run); },
    logs: guarded(see, 'logs'),
    secrets: () => only(apps.secrets()),
    overview: (window) => apps.overview(window, sees),
    ...Object.fromEntries(['run', 'setSecret', 'pause', 'mute', 'hook', 'schedule', 'settings', 'start', 'back', 'awake', 'claude'].map((what) => [what, guarded(use, what)])),
    anyone: guarded(lead, 'anyone'),
    devices: guarded(lead, 'devices'),
    share: async (id, on) => { lead(id); await owners.share(id, on); },
    async remove(id) { use(id); await apps.remove(id); await owners.release(id); },
    // Prefect's own records are not split by owner
    get old() { admin(); return apps.old; },
  };
}
