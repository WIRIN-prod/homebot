// Takes today's JSON files into tables, once each, and can write them back. The original is left as it was, with a
// dated copy beside it. What was there belongs to the organisation's first administrator.
import fs from 'node:fs';
import path from 'node:path';
import { column, insert } from './owned.js';

// Each file: { name: 'tasks.json', tables: [..], rows(json, projects) -> { table: [row] }, json({ table: [row] }) -> json }.
// `projects`: who each project is filed under, so that what is in one is filed the same way.
// A row has an id and may have a team_id. `rows` must name every table, empty or not, or writing back misses it.
// The tables are listed parents first. Ticket 4.4 adds its own here.
const ordered = (rows) => rows.sort((a, b) => Number(a.pos) - Number(b.pos)).map((r) => r.body);
// one record of the service's memory, as its row (tables.js); `user_id` is left out for what has no owner yet
export const rowOf = (body, pos, id = body.id) => ({ id: String(id), pos, body, ...(body.by ? { user_id: body.by } : {}), ...(body.team ? { team_id: body.team } : {}) });
const row = (id, pos, body, { user_id, team_id } = {}) => ({ id: String(id), pos, body, ...(user_id ? { user_id } : {}), ...(team_id ? { team_id } : {}) });
// what is in a project is its team's, or the person's whose project it is
const under = (project, by) => (project?.team_id ? { user_id: by || project.user_id, team_id: project.team_id } : { user_id: project ? project.user_id : by });
// a place in a list that grows at its front: what is already in it keeps its number
const places = (list) => list.map((item, i) => [item, i - list.length]);
// a board or a draft belongs to the team or person it is for; '' is the owner's
const scoped = (scope, team) => (!scope ? {} : team ? { team_id: scope } : { user_id: scope });
const nothing = (tables) => Object.values(tables).every((rows) => !rows.length);

const BOARD_FILES = [{
  name: 'tasks.json',
  tables: ['boards', 'workflows', 'tickets'],
  rows(state, projects) {
    const boards = [['', state], ...Object.entries(state.boards || {})];
    const { tasks = [], workflows, boards: _, board, next, ...rest } = state;
    return {
      boards: boards.map(([scope, b], n) => row(scope || 'main', n, scope ? { scope, board: b.board, next: b.next, team: b.team } : { scope, board, next, ...rest }, scoped(scope, b.team))),
      workflows: boards.flatMap(([scope, b]) => (b.workflows || []).map((workflow, n) => row(`${scope}/${workflow.id}`, n, { scope, workflow }, scoped(scope, b.team)))),
      tickets: places(tasks).map(([t, pos]) => row(t.id, pos, t, under(projects.get(t.project), t.by))),
    };
  },
  json(tables) {
    if (nothing(tables)) return null;
    const flows = ordered(tables.workflows), of = (scope) => flows.filter((f) => f.scope === scope).map((f) => f.workflow);
    const [{ scope: _, ...main }, ...others] = ordered(tables.boards);
    return { ...main, workflows: of(''), tasks: ordered(tables.tickets), ...(others.length ? { boards: Object.fromEntries(others.map(({ scope, ...b }) => [scope, { ...b, workflows: of(scope) }])) } : {}) };
  },
}, {
  name: 'pipelines.json',
  tables: ['pipelines', 'pipeline_runs'],
  rows: ({ pipelines, runs, seen }, projects) => ({
    pipelines: [row('#seen', -1, { seen }), ...Object.entries(pipelines).map(([project, steps], n) => row(project, n, { project, steps }, under(projects.get(project))))],
    pipeline_runs: places(runs).map(([r, pos]) => row(r.id, pos, r, under(projects.get(r.project)))),
  }),
  json(tables) {
    if (nothing(tables)) return null;
    const [{ seen }, ...pipelines] = ordered(tables.pipelines);
    return { pipelines: Object.fromEntries(pipelines.map((p) => [p.project, p.steps])), runs: ordered(tables.pipeline_runs), seen };
  },
}, {
  name: 'workflow-drafts.json',
  tables: ['workflow_drafts'],
  // a key is a workflow's id, or `person|board|id` for what is not the owner's own
  rows: ({ drafts }) => ({ workflow_drafts: Object.entries(drafts).map(([key, draft], n) => row(key, n, { key, draft }, { user_id: key.includes('|') ? key.split('|')[0] : '' })) }),
  json: (tables) => (nothing(tables) ? null : { drafts: Object.fromEntries(ordered(tables.workflow_drafts).map((d) => [d.key, d.draft])) }),
}, {
  name: 'ticket-drafts.json',
  tables: ['ticket_drafts'],
  rows: ({ people = {}, ...own }) => ({ ticket_drafts: [['', own], ...Object.entries(people)].map(([user, draft], n) => row(user || 'main', n, { user, draft }, { user_id: user })) }),
  json(tables) {
    if (nothing(tables)) return null;
    const [own, ...people] = ordered(tables.ticket_drafts);
    return { ...own.draft, ...(people.length ? { people: Object.fromEntries(people.map((p) => [p.user, p.draft])) } : {}) };
  },
}];

export const FILES = [{
  name: 'workspace.json',
  tables: ['projects', 'open_chats', 'schedules', 'settings'],
  rows: ({ projects, sessions, schedules = [], limits, retired, quick = {} }) => ({ projects: projects.map((p, n) => rowOf(p, n)), open_chats: sessions.map((s, n) => rowOf(s, n)), schedules: schedules.map((s, n) => rowOf(s, n)), settings: [...(limits ? [rowOf(limits, 0, 'limits')] : []), ...(retired ? [rowOf({ retired }, 1, 'retired')] : []),
    // each person's own quick commands
    ...Object.entries(quick).map(([by, commands], n) => rowOf({ by, commands }, 2 + n, `quick:${by}`))] }),
  json: ({ projects, open_chats, schedules, settings }) => {
    const all = ordered(settings), limits = all.find((s) => !s.retired && !s.commands), retired = all.find((s) => s.retired)?.retired;
    const quick = all.filter((s) => s.commands).map((s) => [s.by, s.commands]);
    return { projects: ordered(projects), sessions: ordered(open_chats), schedules: ordered(schedules), ...(limits ? { limits } : {}), ...(retired ? { retired } : {}), ...(quick.length ? { quick: Object.fromEntries(quick) } : {}) };
  },
}, ...BOARD_FILES];

const keep = (file) => {
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.${new Date().toISOString().replace(/:/g, '-')}.bak`, fs.constants.COPYFILE_EXCL);
};
async function firstOwner(db) {
  const [found] = await db.query('select * from homebot_first_owner()');
  return found ? { org: found.org_id, user: found.user_id } : null;
}

// false while there is nobody to own anything yet: run it again once there is
export async function moveIn(db, dir, files = FILES) {
  const who = await firstOwner(db);
  if (!who) return false;
  for (const file of files) {
    const at = path.join(dir, file.name);
    // a missing file with known tables is noted all the same: the way back then writes it
    const there = fs.existsSync(at);
    if (!there && !file.tables) continue;
    let json;
    if (there) try { json = JSON.parse(fs.readFileSync(at, 'utf8')); } catch (e) { throw new Error(`${file.name} cannot be read: ${e.message}`); }
    await db.as(who, async (c) => { // all of a file or none of it
      if (!(await c.query('insert into moved_files (org_id, name) values ($1, $2) on conflict do nothing', [who.org, file.name])).rowCount) return;
      if (!there) return;
      keep(at);
      const projects = new Map((await c.query('select id, user_id, team_id from projects')).rows.map((p) => [p.id, p]));
      let tables;
      try { tables = file.rows(json, projects); } catch (e) { throw new Error(`${file.name} cannot be read: ${e.message}`); }
      for (const [table, rows] of Object.entries(tables)) {
        for (const row of rows) {
          const [sql, values] = insert(table, { user_id: who.user, ...row, org_id: who.org });
          await c.query(`${sql} on conflict do nothing`, values);
        }
      }
    });
  }
  return true;
}

// The way back: the files as the version before reads them, from what the tables hold now.
export async function moveBack(db, dir, files = FILES) {
  const who = await firstOwner(db);
  if (!who) return false;
  for (const file of files) {
    const at = path.join(dir, file.name);
    await db.as(who, async (c) => {
      await c.query("select set_config('homebot.moving', 'on', true)"); // nothing is removed: what hangs on a record stays
      if (!(await c.query('delete from moved_files where name = $1', [file.name])).rowCount) return;
      const tables = {};
      for (const table of file.tables ?? Object.keys(file.rows(JSON.parse(fs.readFileSync(at, 'utf8'))))) tables[table] = (await c.query(`select * from ${column(table)}`)).rows;
      const json = file.json(tables);
      if (json === null) return; // nothing was ever kept
      const text = `${JSON.stringify(json, null, 2)}\n`;
      keep(at);
      fs.writeFileSync(`${at}.tmp`, text, { mode: 0o600 });
      fs.renameSync(`${at}.tmp`, at);
      // the file holds it now: taking it in again must not find old rows in the way
      for (const [table, rows] of Object.entries(tables)) await c.query(`delete from ${column(table)} where id = any($1)`, [rows.map((r) => String(r.id))]);
    });
  }
  return true;
}
