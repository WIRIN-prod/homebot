// The board: tickets (epics, features, stories, bugs, tasks) on a project, in columns you set up.
// A ticket whose type has a workflow runs it when it moves into a working column: one run, one git worktree, one pull request.
// Each step of the workflow is its own chat with its own agent and settings, and it moves the card to its column while it runs.
// Prefect walks the workflow (see task-flow.py); it reaches the steps through the gateway endpoint in ask.js.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fail, EFFORT_RE, modeFits, MODEL_RE } from './check.js';

const NODE_RE = /^[a-z][a-z0-9-]{0,30}$/;
const SKILL_RE = /^[\w:.-]{1,80}$/;
const TASK_RE = /^t_[0-9a-f]{10}$/;
const NOTES = '.task'; // notes a step may leave in the worktree when it cannot use the ticket tools; it ignores itself
const NOTE_MAX = 40_000;
const ROLES = ['backlog', 'todo', 'work', 'needs', 'done'];
const COLORS = ['gray', 'blue', 'green', 'amber', 'red', 'violet', 'teal'];
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];

const step = (id, name, x, mode, prompt, column, gate = false) => ({ id, name, provider: 'claude', model: '', effort: '', mode, skills: [], prompt, x, y: 0, column, gate });
export const DEFAULT = {
  id: 'software-factory', name: 'Software factory', worktree: true,
  nodes: [
    step('plan', 'Plan', 0, 'read', 'Read the ticket and the code it touches. Put a step-by-step plan in your report. Split the work into Task tickets with ticket_create, one per step of the plan, in order. Do not change any code.', 'planning'),
    step('implement', 'Implement', 260, 'auto', 'Carry out the plan, one Task ticket at a time, and mark each done with ticket_update as you finish it. Keep the change small, add tests for new logic, and make the tests pass. Commit your work on this branch.', 'building', true),
    step('review', 'Review', 520, 'auto', 'Review the changes on this branch against the plan: read the diff, run the tests, try the feature. Fix small problems yourself and commit. If it is not ready, say why and report the step failed.', 'review'),
    step('publish', 'Publish', 780, 'ask', 'Make sure everything is committed. Push the branch and open a pull request with gh, with a short description of the change. Put the pull request link in your report.', 'review', true),
  ],
  edges: [{ from: 'plan', to: 'implement' }, { from: 'implement', to: 'review' }, { from: 'review', to: 'publish' }],
};
export const BREAK_DOWN = {
  id: 'break-down', name: 'Break down', worktree: false, // reads only, so it works in the project folder
  nodes: [step('split', 'Break down', 0, 'read', 'Read the ticket and the code. Split it into child tickets with ticket_create, each with this ticket as parent: Features under an Epic, Stories and Bugs under a Feature. Make each Story small enough for one pull request, say in its text what done looks like, and give it story points. Report the list you made.', 'planning')],
  edges: [],
};
const col = (id, name, role, wip = 0, start = false) => ({ id, name, role, wip, start });
const type = (id, name, color, parents, workflow, points) => ({ id, name, color, parents, workflow, points });
export const BOARD = {
  columns: [col('backlog', 'Backlog', 'backlog'), col('todo', 'To-do', 'todo'), col('planning', 'Planning', 'work'), col('building', 'Building', 'work', 3),
    col('review', 'Review', 'work'), col('needs', 'Needs you', 'needs'), col('done', 'Done', 'done')],
  // a type with no workflow is worked inside its parent's run (a Task in a Story) and shows inside its parent's card
  types: [type('epic', 'Epic', 'violet', [], 'break-down', false), type('feature', 'Feature', 'teal', ['epic'], 'break-down', false),
    type('story', 'Story', 'green', ['feature', 'epic'], 'software-factory', true), type('bug', 'Bug', 'red', ['feature', 'epic'], 'software-factory', true),
    type('task', 'Task', 'gray', ['story', 'bug'], '', false)],
  points: [1, 2, 3, 5, 8, 13],
};

// the steps in an order where each comes after the ones it waits for; throws on a loop
export function order(wf) {
  const after = new Map(wf.nodes.map((n) => [n.id, wf.edges.filter((e) => e.to === n.id).map((e) => e.from)]));
  const out = [], placed = new Set();
  while (out.length < wf.nodes.length) {
    const ready = wf.nodes.filter((n) => !placed.has(n.id) && after.get(n.id).every((a) => placed.has(a)));
    if (!ready.length) throw fail(400, 'The workflow goes round in a loop. Remove a link so it has an end.');
    for (const n of ready) { placed.add(n.id); out.push({ id: n.id, name: n.name, after: after.get(n.id) }); }
  }
  return out;
}

const text = (v, max) => typeof v === 'string' && v.length <= max;

export function checkWorkflow(wf, providers) {
  if (!wf || !NODE_RE.test(wf.id || '') || !text(wf.name, 60) || !wf.name.trim()) throw fail(400, 'Give the workflow a name (and an id of lowercase letters, digits and dashes).');
  if (!Array.isArray(wf.nodes) || !wf.nodes.length || wf.nodes.length > 20) throw fail(400, 'A workflow has 1 to 20 steps.');
  if (!Array.isArray(wf.edges) || wf.edges.length > 60) throw fail(400, 'Too many links.');
  const nodes = wf.nodes.map((n) => {
    if (!n || !NODE_RE.test(n.id || '') || !text(n.name, 40) || !n.name.trim()) throw fail(400, 'Give every step a name of up to 40 characters.');
    if (!providers.includes(n.provider)) throw fail(400, `${n.name}: unknown agent.`);
    if (!modeFits(n.provider, n.mode)) throw fail(400, `${n.name}: that permission setting does not fit this agent.`);
    if (n.model && !MODEL_RE.test(n.model)) throw fail(400, `${n.name}: model names use letters, digits, dots, dashes and colons.`);
    if (!EFFORT_RE.test(n.effort || '')) throw fail(400, `${n.name}: unknown effort level.`);
    if (!Array.isArray(n.skills || []) || (n.skills || []).length > 10 || !(n.skills || []).every((s) => SKILL_RE.test(s))) throw fail(400, `${n.name}: up to 10 skills, by name.`);
    if (!text(n.prompt, 8000) || !n.prompt.trim()) throw fail(400, `${n.name}: say what this step should do.`);
    if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) throw fail(400, 'Bad position.');
    if (n.column && !NODE_RE.test(n.column)) throw fail(400, `${n.name}: bad column.`);
    return { id: n.id, name: n.name.trim(), provider: n.provider, model: n.model || '', effort: n.effort || '', mode: n.mode, skills: n.skills || [], prompt: n.prompt.trim(), x: Math.round(n.x), y: Math.round(n.y), column: n.column || '', gate: n.gate === true };
  });
  const ids = new Set(nodes.map((n) => n.id));
  if (ids.size !== nodes.length) throw fail(400, 'Two steps share an id.');
  const edges = wf.edges.map((e) => ({ from: e?.from, to: e?.to }));
  if (!edges.every((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to)) throw fail(400, 'A link points at a step that is not there.');
  const clean = { id: wf.id, name: wf.name.trim(), worktree: wf.worktree !== false, nodes, edges: [...new Map(edges.map((e) => [`${e.from}>${e.to}`, e])).values()] };
  order(clean);
  return clean;
}

export function checkBoard(b, workflows) {
  if (!b || !Array.isArray(b.columns) || b.columns.length < 2 || b.columns.length > 12) throw fail(400, 'A board has 2 to 12 columns.');
  const columns = b.columns.map((c) => {
    if (!c || !NODE_RE.test(c.id || '') || !text(c.name, 30) || !c.name.trim()) throw fail(400, 'Give every column a name of up to 30 characters.');
    if (!ROLES.includes(c.role)) throw fail(400, `${c.name}: unknown kind of column.`);
    const wip = Number(c.wip) || 0;
    if (!Number.isInteger(wip) || wip < 0 || wip > 50) throw fail(400, `${c.name}: the limit is a whole number from 0 (none) to 50.`);
    return { id: c.id, name: c.name.trim(), role: c.role, wip, start: c.start === true };
  });
  if (new Set(columns.map((c) => c.id)).size !== columns.length) throw fail(400, 'Two columns share an id.');
  if (!columns.some((c) => c.role === 'done')) throw fail(400, 'Keep a Done column.');
  if (!columns.some((c) => c.role === 'backlog' || c.role === 'todo')) throw fail(400, 'Keep a Backlog or To-do column, where new tickets go.');
  if (!Array.isArray(b.types) || !b.types.length || b.types.length > 12) throw fail(400, 'A board has 1 to 12 ticket types.');
  const types = b.types.map((t) => {
    if (!t || !NODE_RE.test(t.id || '') || !text(t.name, 30) || !t.name.trim()) throw fail(400, 'Give every ticket type a name of up to 30 characters.');
    if (!COLORS.includes(t.color)) throw fail(400, `${t.name}: pick one of the colours.`);
    if (t.workflow && !workflows.some((w) => w.id === t.workflow)) throw fail(400, `${t.name}: no such workflow.`);
    if (!Array.isArray(t.parents) || !t.parents.every((p) => NODE_RE.test(p))) throw fail(400, `${t.name}: bad parent types.`);
    return { id: t.id, name: t.name.trim(), color: t.color, parents: [...new Set(t.parents)], workflow: t.workflow || '', points: t.points === true };
  });
  const ids = new Set(types.map((t) => t.id));
  if (ids.size !== types.length) throw fail(400, 'Two ticket types share an id.');
  for (const t of types) if (!t.parents.every((p) => ids.has(p) && p !== t.id)) throw fail(400, `${t.name}: a parent type is not on the board.`);
  if (!Array.isArray(b.points) || b.points.length > 15 || !b.points.every((p) => Number.isFinite(p) && p >= 0 && p <= 1000)) throw fail(400, 'Story points are up to 15 numbers from 0 to 1000.');
  return { columns, types, points: [...new Set(b.points)].sort((x, y) => x - y) };
}

export function createTasks({ workspace, hub, apps, addWorktree, file = path.join(os.homedir(), '.config', 'homebot', 'tasks.json'),
  homebot = process.env.ASK_BIND && process.env.ASK_KEY ? `http://${process.env.ASK_BIND}:${Number(process.env.ASK_PORT) || 7692}` : '', key = process.env.ASK_KEY || '' }) {
  let state;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`${file} is damaged. Fix or move it; it will not be overwritten.`);
    state = { workflows: [DEFAULT], tasks: [] };
  }
  // tasks from before the board become stories that have run; the board and the break-down workflow are added
  if (!state.board) {
    state.board = structuredClone(BOARD);
    if (!state.workflows.some((w) => w.id === BREAK_DOWN.id)) state.workflows.push(structuredClone(BREAK_DOWN));
    for (const t of state.tasks) Object.assign(t, { type: t.type || 'story', parent: '', points: null, priority: 'medium', labels: [], author: 'you', column: 'todo', finished: t.created });
  }
  state.next ||= 1;
  for (const t of [...state.tasks].reverse()) t.n ||= state.next++;
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };
  const get = (id) => {
    const s = String(id ?? '');
    const t = TASK_RE.test(s) ? state.tasks.find((x) => x.id === s) : /^#?\d{1,6}$/.test(s) ? state.tasks.find((x) => x.n === Number(s.replace('#', ''))) : null;
    if (!t) throw fail(404, 'No such ticket.');
    return t;
  };
  const find = (id) => state.tasks.find((x) => x.id === id);
  const stepOf = (t, id) => { const s = t.steps?.[id]; if (!s) throw fail(404, 'No such step.'); return s; };
  const typeOf = (t) => state.board.types.find((x) => x.id === t.type) || { id: t.type, name: t.type, color: 'gray', parents: [], workflow: '', points: false };
  const column = (id) => state.board.columns.find((c) => c.id === id);
  const firstOf = (role) => state.board.columns.find((c) => c.role === role);
  const inbox = () => firstOf('backlog') || firstOf('todo');
  const nodeOf = (t, id) => t.workflow.nodes.find((n) => n.id === id);
  const children = (t) => state.tasks.filter((x) => x.parent === t.id);
  const notesFile = (t, id) => path.join(t.cwd, NOTES, `${id}.md`);
  const ticketOfChat = (chat) => state.tasks.find((t) => t.steps && Object.values(t.steps).some((s) => s.chat === chat));
  const workflowFor = (t) => t.chosen || typeOf(t).workflow;

  const stateOf = (t) => {
    if (!t.steps) return 'idle';
    const all = Object.values(t.steps);
    if (t.stopped) return 'stopped';
    if (all.some((s) => s.state === 'failed')) return 'failed';
    return all.every((s) => s.state === 'done') ? 'done' : 'running';
  };
  const ended = (t) => { if (!t.finished && stateOf(t) !== 'running') t.finished = Date.now(); };

  // a step's chat has nobody to answer an act element, and its turn ending moves the workflow on
  hub.noAsks?.((chat) => !!ticketOfChat(chat));

  // a step's chat finished a turn: that step is done, unless it reported failure; its report is kept on the ticket
  hub.onEnd((chat, limit) => {
    if (limit) return; // the chat carries on by itself when the limit resets
    for (const t of state.tasks) for (const [id, s] of Object.entries(t.steps || {})) {
      if (s.chat !== chat || s.state !== 'running') continue;
      let said = s.notes || '';
      if (!said && t.workflow.worktree !== false) try { said = fs.readFileSync(notesFile(t, id), 'utf8').slice(0, NOTE_MAX); } catch {}
      const failed = s.failed || /^STATUS:\s*failed\b/im.test(said);
      Object.assign(s, { state: failed ? 'failed' : 'done', ended: Date.now(), notes: said, ...(failed ? { line: 'The step said it failed. Its report says why.' } : said ? {} : { line: 'Finished without a report.' }) });
      t.updated = Date.now();
      ended(t);
      save();
    }
  });

  const needsYou = (t) => Object.values(t.steps || {}).some((s) => s.state === 'gated' || (s.state === 'running' && s.chat && hub.state(s.chat)?.state === 'needs'));
  // where the card shows: a running ticket follows its step; a finished one goes to Done, a failed one to Needs you, unless you moved it since
  function columnOf(t) {
    const st = stateOf(t);
    const kept = column(t.column) ? t.column : inbox().id;
    if (st === 'idle' || (st !== 'running' && t.moved > (t.finished || 0))) return kept;
    if (st === 'done') return firstOf('done').id;
    if (st !== 'running' || needsYou(t)) return firstOf('needs')?.id || kept;
    const now = order(t.workflow).map((o) => nodeOf(t, o.id)).find((n) => t.steps[n.id]?.state === 'running');
    return now && column(now.column) ? now.column : kept; // between steps, or waiting for room: where you put it
  }
  const busy = (columnId) => state.tasks.filter((t) => t.steps && Object.entries(t.steps).some(([id, s]) => s.state === 'running' && nodeOf(t, id)?.column === columnId)).length;
  const full = (columnId) => { const c = column(columnId); return !!c?.wip && busy(columnId) >= c.wip; };

  function prompt(t, node) {
    const wf = t.workflow;
    const before = wf.edges.filter((e) => e.to === node.id).map((e) => e.from);
    const kids = children(t);
    const parent = t.parent && find(t.parent);
    const done = firstOf('done').id;
    return [
      `You are the "${node.name}" step of ticket #${t.n} on Homebot's board. Each step is a separate agent; all of them work in this same folder.`,
      `${typeOf(t).name} #${t.n}: ${t.title}${t.points != null ? ` (${t.points} points)` : ''}${parent ? `\nPart of ${typeOf(parent).name} #${parent.n}: ${parent.title}` : ''}`, t.text,
      wf.worktree !== false ? `This folder is the ticket's own git worktree, on branch ${t.branch}. Work only here.` : 'This is the project folder itself. Do not change files here.',
      ...before.map((b) => `Report of the "${nodeOf(t, b)?.name || b}" step:\n${t.steps[b]?.notes || '(none)'}`),
      kids.length ? `Tickets inside this one:\n${kids.map((k) => `- #${k.n} ${typeOf(k).name}: ${k.title}${columnOf(k) === done ? ' (done)' : ''}`).join('\n')}` : '',
      'You have ticket tools: ticket_list, ticket_create, ticket_update and ticket_report. Tickets you create land in the Backlog for the user to sort; Tasks inside this ticket are worked through by its steps.',
      'When you finish, call ticket_report with what you did and anything the next steps need; that report is what the user reads on the ticket. If this step could not be done, call it with failed: true and say why.',
      'Nobody watches this chat while the workflow goes: do not use the ask_choice, ask_confirm or ask_form tools. Put any question in your report instead.',
      node.skills.length ? `Use these skills: ${node.skills.map((s) => `/${s}`).join(' ')}` : '',
      `Your part:\n${node.prompt}`,
    ].filter(Boolean).join('\n\n');
  }

  function checkFields(f, t = null) {
    const out = {};
    if ('title' in f) { if (typeof f.title !== 'string' || !f.title.trim() || f.title.length > 100) throw fail(400, 'Give the ticket a title of up to 100 characters.'); out.title = f.title.trim(); }
    if ('text' in f) { if (typeof f.text !== 'string' || f.text.length > 20_000) throw fail(400, 'The description can be up to 20,000 characters.'); out.text = f.text.trim(); }
    if ('type' in f) { if (!state.board.types.some((x) => x.id === f.type)) throw fail(400, 'No such ticket type.'); out.type = f.type; }
    if ('priority' in f) { if (!PRIORITIES.includes(f.priority)) throw fail(400, 'Priority is low, medium, high or urgent.'); out.priority = f.priority; }
    if ('labels' in f) { if (!Array.isArray(f.labels) || f.labels.length > 10 || !f.labels.every((l) => text(l, 30) && l.trim())) throw fail(400, 'Up to 10 labels of up to 30 characters.'); out.labels = [...new Set(f.labels.map((l) => l.trim()))]; }
    if ('points' in f) {
      const none = f.points == null || f.points === '';
      if (!none && !state.board.points.includes(Number(f.points))) throw fail(400, `Story points are one of ${state.board.points.join(', ')}.`);
      out.points = none ? null : Number(f.points);
    }
    if ('project' in f) {
      if (t?.steps && f.project !== t.project) throw fail(409, 'This ticket has run; it stays on its project.');
      if (!workspace.view().projects.some((p) => p.id === f.project && p.cwd)) throw fail(400, 'Choose a project that has a folder.');
      out.project = f.project;
    }
    if ('workflow' in f) {
      if (f.workflow && !state.workflows.some((w) => w.id === f.workflow)) throw fail(400, 'No such workflow.');
      if (t?.steps && f.workflow && f.workflow !== t.workflow.id) throw fail(409, 'This ticket has run; its workflow cannot change.');
      out.chosen = f.workflow || '';
    }
    if ('parent' in f || 'type' in f || 'project' in f) {
      const merged = { ...t, ...out };
      const parent = 'parent' in f ? f.parent || '' : t?.parent || '';
      if (parent) {
        const p = get(parent);
        if (p.project !== merged.project) throw fail(400, 'The parent ticket is on another project.');
        if (!typeOf(merged).parents.includes(p.type)) throw fail(400, `A ${typeOf(merged).name} cannot go inside a ${typeOf(p).name}.`);
        for (let up = p; up; up = up.parent && find(up.parent)) if (up.id === t?.id) throw fail(400, 'A ticket cannot go inside itself.');
        out.parent = p.id;
      } else out.parent = '';
    }
    return out;
  }

  // starts (or, after a failure, resumes) the ticket's workflow; done steps stay done
  async function run(t) {
    if (!homebot || !key) throw fail(503, 'Workflows run on Prefect, which reaches Homebot through the ask endpoint. Set ASK_BIND and ASK_KEY for the agent service (see the guide).');
    const wf = t.steps ? t.workflow : state.workflows.find((w) => w.id === workflowFor(t));
    if (!wf) throw fail(400, `A ${typeOf(t).name} has no workflow of its own: it is worked inside its parent. Give it a workflow to run it alone.`);
    if (state.tasks.filter((x) => stateOf(x) === 'running').length >= 10) throw fail(409, 'Ten tickets are already running. Wait for one to finish.');
    const p = workspace.view().projects.find((x) => x.id === t.project && x.cwd);
    if (!p) throw fail(400, 'The ticket’s project has no folder.');
    if (!t.steps) {
      let cwd = p.cwd;
      if (wf.worktree !== false) {
        cwd = await addWorktree(p.cwd, `${t.n}-${t.title}`); // the shared sandbox: its own branch and folder
        fs.mkdirSync(path.join(cwd, NOTES), { recursive: true });
        fs.writeFileSync(path.join(cwd, NOTES, '.gitignore'), '*\n');
      }
      Object.assign(t, { cwd, ...(wf.worktree !== false ? { branch: `homebot/${path.basename(cwd)}` } : {}), workflow: structuredClone(wf), steps: Object.fromEntries(wf.nodes.map((n) => [n.id, { state: 'waiting' }])) });
    } else {
      for (const [id, s] of Object.entries(t.steps)) if (s.state !== 'done') t.steps[id] = { state: 'waiting' };
    }
    Object.assign(t, { stopped: false, error: '', started: Date.now(), finished: 0 });
    save();
    try { t.run = (await apps.runTask({ task: t.id, homebot }, key)).run; }
    catch (e) { t.stopped = true; t.error = e.message; t.finished = Date.now(); }
    save();
  }

  // a step's chat starts
  async function begin(t, id) {
    const s = t.steps[id], node = nodeOf(t, id);
    const session = workspace.createSession({ provider: node.provider, cwd: t.cwd, project: t.project, name: `#${t.n} ${t.title} · ${node.name}`, mode: node.mode, model: node.model, effort: node.effort });
    Object.assign(s, { state: 'running', session: session.id, started: Date.now() });
    save();
    try { s.chat = (await workspace.send(session.id, { text: prompt(t, node) })).chat; }
    catch (e) { Object.assign(s, { state: 'failed', line: e.message }); ended(t); }
    save();
  }

  const brief = (t) => {
    const kids = children(t), done = firstOf('done').id;
    return { ...t,
      steps: t.steps && Object.fromEntries(Object.entries(t.steps).map(([id, s]) => { const { notes, ...rest } = s; return [id, { ...rest, reported: !!notes, ...(s.state === 'running' && s.chat ? { live: hub.state(s.chat) } : {}) }]; })),
      state: stateOf(t), column: columnOf(t), needs: needsYou(t), workflowId: t.steps ? t.workflow.id : workflowFor(t),
      children: kids.length, closed: kids.filter((k) => columnOf(k) === done).length, childPoints: kids.reduce((n, k) => n + (k.points || 0), 0) };
  };
  // the project an agent's ticket tools work on: its ticket's, or the project whose folder the chat is in
  const projectOfChat = (chat) => {
    const own = ticketOfChat(chat.key);
    if (own) return own.project;
    const cwd = path.resolve(chat.cwd || '/');
    const p = workspace.view().projects.filter((x) => x.cwd && (cwd === path.resolve(x.cwd) || cwd.startsWith(`${path.resolve(x.cwd)}/`))).sort((a, b) => b.cwd.length - a.cwd.length)[0];
    if (!p) throw fail(400, 'This chat is not in a project, so it has no board. Open the chat in a project folder.');
    return p.id;
  };

  const api = {
    view() {
      return { board: state.board, workflows: state.workflows, tasks: state.tasks.map(brief), ready: !!(homebot && key) };
    },
    // one ticket with its steps' reports and the tickets inside it
    detail(id) {
      const t = get(id);
      return { ...brief(t), steps: t.steps && Object.fromEntries(Object.entries(brief(t).steps).map(([k, s]) => [k, { ...s, notes: t.steps[k].notes || '' }])), inside: children(t).map(brief) };
    },
    stateOf,
    saveWorkflow(wf) {
      const clean = checkWorkflow(wf, hub.providers);
      const at = state.workflows.findIndex((w) => w.id === clean.id);
      if (at < 0 && state.workflows.length >= 30) throw fail(400, 'That is a lot of workflows. Remove some first.');
      if (at < 0) state.workflows.push(clean); else state.workflows[at] = clean;
      save();
      return clean;
    },
    removeWorkflow(id) {
      if (state.workflows.length === 1) throw fail(400, 'Keep at least one workflow.');
      if (state.board.types.some((t) => t.workflow === id)) throw fail(409, 'A ticket type uses this workflow. Change that in the board settings first.');
      state.workflows = state.workflows.filter((w) => w.id !== id); save();
    },
    saveBoard(b) {
      for (const id of new Set(state.tasks.map((t) => t.type))) if (!b?.types?.some?.((t) => t?.id === id)) throw fail(409, `Tickets of type “${id}” exist. Change or forget them before removing the type.`);
      const clean = checkBoard(b, state.workflows);
      state.board = clean; save();
      return clean;
    },
    // a new ticket; yours starts its workflow at once if it lands in a column that starts work, the AI's always land in the inbox
    async add(f, author = 'you') {
      if (state.tasks.length >= 2000) throw fail(400, 'The board holds 2000 tickets. Forget some done ones first.');
      const clean = checkFields({ type: f.type || 'story', priority: f.priority || 'medium', labels: f.labels || [], points: f.points ?? null, text: f.text || '', ...('workflow' in f ? { workflow: f.workflow } : {}), project: f.project, title: f.title, parent: f.parent || '' });
      const into = author === 'ai' ? inbox() : column(f.column) || inbox();
      const t = { id: `t_${crypto.randomBytes(5).toString('hex')}`, n: state.next++, author, created: Date.now(), updated: Date.now(), ...clean, column: into.id };
      state.tasks.unshift(t);
      save();
      if (author === 'you' && (into.role === 'work' || into.start) && workflowFor(t)) await api.move(t.id, into.id);
      return brief(t);
    },
    edit(id, f) {
      const t = get(id);
      Object.assign(t, checkFields(f, t), { updated: Date.now() });
      save();
      return brief(t);
    },
    // you drag a card: into a working column (or one set to start work) it runs; a running ticket stays where its step puts it
    async move(id, to) {
      const t = get(id), c = column(to);
      if (!c) throw fail(400, 'No such column.');
      const st = stateOf(t);
      if (st === 'running') throw fail(409, 'This ticket is running; it moves by itself. Stop it to move it.');
      Object.assign(t, { column: c.id, moved: Date.now(), updated: Date.now() });
      save();
      if ((c.role === 'work' || c.start) && st !== 'done' && (t.steps || workflowFor(t))) await run(t);
      return brief(t);
    },
    approve(id, stepId) {
      const t = get(id), s = stepOf(t, stepId);
      if (s.state !== 'gated') throw fail(409, 'That step is not waiting for you.');
      s.state = 'waiting'; s.approved = true; save();
      return api.status(t.id, stepId); // starts it now if its column has room
    },
    // what Prefect calls: the steps in order, start one, and how one is going
    order: (id) => ({ steps: order(get(id).workflow) }),
    async start(id, stepId) {
      const t = get(id), s = stepOf(t, stepId);
      if (s.state === 'waiting' && !s.asked && !t.stopped) { // Prefect may ask twice
        s.asked = true;
        if (nodeOf(t, stepId).gate && !s.approved) s.state = 'gated';
        save();
      }
      return api.status(id, stepId);
    },
    // a step Prefect has asked for begins once it is approved and its column is under its limit
    async status(id, stepId) {
      const t = get(id), s = stepOf(t, stepId);
      if (s.state === 'waiting' && s.asked && !t.stopped && !full(nodeOf(t, stepId).column)) await begin(t, stepId);
      const line = t.stopped ? 'The ticket was stopped.' : s.state === 'gated' ? 'Waiting for your OK.' : s.state === 'waiting' && s.asked ? 'Waiting for room in its column.' : s.line || '';
      return { state: t.stopped && s.state !== 'done' ? 'failed' : s.state === 'gated' ? 'waiting' : s.state, line };
    },
    stop(id) {
      const t = get(id);
      if (stateOf(t) !== 'running') throw fail(409, 'This ticket is not running.');
      t.stopped = true; t.finished = Date.now();
      for (const s of Object.values(t.steps)) if (s.state === 'running' && s.chat) { hub.stop(s.chat); s.state = 'failed'; s.line = 'Stopped.'; }
      save();
    },
    // forgets the ticket; its worktree and branch stay, since they may hold the only copy of the work. Tickets inside it move up a level.
    remove(id) {
      const t = get(id);
      if (stateOf(t) === 'running') throw fail(409, 'Stop the ticket first.');
      const up = t.parent && find(t.parent);
      for (const k of children(t)) k.parent = up && typeOf(k).parents.includes(up.type) ? up.id : '';
      state.tasks = state.tasks.filter((x) => x !== t); save();
    },
    // the agents' ticket tools; chat is { key, cwd } of the calling chat
    async tool(chat, name, a = {}) {
      const project = projectOfChat(chat);
      const own = ticketOfChat(chat.key);
      const mine = (id) => { const t = get(id); if (t.project !== project) throw fail(404, 'No such ticket on this project.'); return t; };
      const line = (t) => `#${t.n} ${typeOf(t).name} · ${column(columnOf(t))?.name} · ${t.title}${t.points != null ? ` · ${t.points} pts` : ''}${t.parent ? ` · in #${find(t.parent)?.n}` : ''}`;
      if (name === 'ticket_list') return state.tasks.filter((t) => t.project === project).map(line).join('\n') || 'The board has no tickets for this project yet.';
      if (name === 'ticket_create') {
        if (state.tasks.filter((t) => t.author === 'ai' && t.created > Date.now() - 3_600_000).length >= 100) throw fail(429, 'That is 100 tickets in an hour. Stop and report.');
        const parent = a.parent ? mine(a.parent) : own;
        const kind = a.type || state.board.types.find((x) => parent && x.parents.includes(parent.type))?.id || 'story';
        const t = await api.add({ title: a.title, text: a.text, points: a.points, priority: a.priority, labels: a.labels, type: kind, project, parent: parent && typeOf({ type: kind }).parents.includes(parent.type) ? parent.id : '' }, 'ai');
        return `Created ${line(find(t.id))}`;
      }
      if (name === 'ticket_update') {
        const t = mine(a.id);
        if (t !== own && t.parent !== own?.id && stateOf(t) === 'running') throw fail(409, 'That ticket is running in its own workflow.');
        const { done, id, ...fields } = a;
        for (const k of Object.keys(fields)) if (!['title', 'text', 'points', 'priority', 'labels'].includes(k)) throw fail(400, `You cannot change “${k}”.`);
        Object.assign(t, checkFields(fields, t), { updated: Date.now() });
        if (typeof done === 'boolean' && !t.steps) Object.assign(t, { column: (done ? firstOf('done') : firstOf('todo') || inbox()).id, moved: Date.now() });
        save();
        return `Updated ${line(t)}`;
      }
      if (name === 'ticket_report') {
        if (!own) throw fail(400, 'This chat is not a step of a ticket’s workflow, so there is nothing to report to.');
        if (typeof a.notes !== 'string' || !a.notes.trim()) throw fail(400, 'Write the report in notes.');
        const s = Object.values(own.steps).find((x) => x.chat === chat.key);
        Object.assign(s, { notes: a.notes.slice(0, NOTE_MAX), failed: a.failed === true });
        save();
        return 'Reported. End your turn now.';
      }
      throw fail(400, 'Unknown ticket tool.');
    },
  };
  return api;
}
