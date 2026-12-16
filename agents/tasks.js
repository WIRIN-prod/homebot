// Tasks: a piece of work on a project that goes through a workflow of steps (plan, implement, review, publish...).
// Each step is its own chat with its own agent and settings; every step of a task works in the same git worktree.
// Prefect walks the workflow (see task-flow.py); it reaches the steps through the gateway endpoint in ask.js.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fail, EFFORT_RE, modeFits, MODEL_RE } from './check.js';

const NODE_RE = /^[a-z][a-z0-9-]{0,30}$/;
const SKILL_RE = /^[\w:.-]{1,80}$/;
const TASK_RE = /^t_[0-9a-f]{10}$/;
const NOTES = '.task'; // the steps' notes to each other, inside the worktree; it ignores itself

const step = (id, name, x, mode, prompt) => ({ id, name, provider: 'claude', model: '', effort: '', mode, skills: [], prompt, x, y: 0 });
export const DEFAULT = {
  id: 'software-factory', name: 'Software factory',
  nodes: [
    step('plan', 'Plan', 0, 'read', 'Read the task and the code it touches. Write a step-by-step implementation plan. Do not change any code.'),
    step('implement', 'Implement', 260, 'auto', 'Carry out the plan from the plan step. Keep the change small, add tests for new logic, and make the tests pass. Commit your work on this branch.'),
    step('review', 'Review', 520, 'auto', 'Review the changes on this branch against the plan: read the diff, run the tests, try the feature. Fix small problems yourself and commit. If it is not ready, say why and mark the step failed.'),
    step('publish', 'Publish', 780, 'ask', 'Make sure everything is committed. Push the branch and open a pull request with gh, with a short description of the change.'),
  ],
  edges: [{ from: 'plan', to: 'implement' }, { from: 'implement', to: 'review' }, { from: 'review', to: 'publish' }],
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

export function checkWorkflow(wf, providers) {
  const text = (v, max) => typeof v === 'string' && v.length <= max;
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
    return { id: n.id, name: n.name.trim(), provider: n.provider, model: n.model || '', effort: n.effort || '', mode: n.mode, skills: n.skills || [], prompt: n.prompt.trim(), x: Math.round(n.x), y: Math.round(n.y) };
  });
  const ids = new Set(nodes.map((n) => n.id));
  if (ids.size !== nodes.length) throw fail(400, 'Two steps share an id.');
  const edges = wf.edges.map((e) => ({ from: e?.from, to: e?.to }));
  if (!edges.every((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to)) throw fail(400, 'A link points at a step that is not there.');
  const clean = { id: wf.id, name: wf.name.trim(), nodes, edges: [...new Map(edges.map((e) => [`${e.from}>${e.to}`, e])).values()] };
  order(clean);
  return clean;
}

export function createTasks({ workspace, hub, apps, addWorktree, file = path.join(os.homedir(), '.config', 'homebot', 'tasks.json'),
  homebot = process.env.ASK_BIND && process.env.ASK_KEY ? `http://${process.env.ASK_BIND}:${Number(process.env.ASK_PORT) || 7692}` : '', key = process.env.ASK_KEY || '' }) {
  let state;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`${file} is damaged. Fix or move it; it will not be overwritten.`);
    state = { workflows: [DEFAULT], tasks: [] };
  }
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };
  const get = (id) => { const t = TASK_RE.test(id || '') && state.tasks.find((x) => x.id === id); if (!t) throw fail(404, 'No such task.'); return t; };
  const stepOf = (t, id) => { const s = t.steps[id]; if (!s) throw fail(404, 'No such step.'); return s; };
  const notes = (t, id) => path.join(t.cwd, NOTES, `${id}.md`);

  // a step's chat has nobody to answer an act element, and its turn ending moves the workflow on
  hub.noAsks?.((chat) => state.tasks.some((t) => Object.values(t.steps).some((s) => s.chat === chat)));

  // a step's chat finished a turn: that step is done, unless its notes say it failed
  hub.onEnd((chat, limit) => {
    if (limit) return; // the chat carries on by itself when the limit resets
    for (const t of state.tasks) for (const [id, s] of Object.entries(t.steps)) {
      if (s.chat !== chat || s.state !== 'running') continue;
      let said = ''; try { said = fs.readFileSync(notes(t, id), 'utf8'); } catch {}
      const failed = /^STATUS:\s*failed\b/im.test(said);
      Object.assign(s, { state: failed ? 'failed' : 'done', ended: Date.now(), ...(failed ? { line: 'The step said it failed. Its notes say why.' } : said ? {} : { line: 'Finished without writing notes.' }) });
      save();
    }
  });

  function prompt(t, node) {
    const wf = t.workflow;
    const before = wf.edges.filter((e) => e.to === node.id).map((e) => `${NOTES}/${e.from}.md`);
    return [
      `You are the "${node.name}" step of a task in Homebot's software factory. Each step is a separate agent; all of them work in this same folder.`,
      `Task: ${t.title}`, t.text,
      `This folder is the task's own git worktree, on branch ${t.branch}. Work only here.`,
      before.length ? `The steps before you left notes: ${before.join(', ')}. Read them first.` : 'You are the first step.',
      `When you finish, write what you did and anything the next steps need to ${NOTES}/${node.id}.md. If this step could not be done, put a line "STATUS: failed" in that file and say why.`,
      'Nobody watches this chat during the task: do not use the ask_choice, ask_confirm or ask_form tools. Put any question in your notes instead.',
      node.skills.length ? `Use these skills: ${node.skills.map((s) => `/${s}`).join(' ')}` : '',
      `Your part:\n${node.prompt}`,
    ].filter(Boolean).join('\n\n');
  }

  const api = {
    view() {
      return { workflows: state.workflows, tasks: state.tasks.map((t) => ({ ...t, state: api.stateOf(t), steps: Object.fromEntries(Object.entries(t.steps).map(([id, s]) => [id, { ...s, ...(s.state === 'running' && s.chat ? { live: hub.state(s.chat) } : {}) }])) })), ready: !!(homebot && key) };
    },
    stateOf(t) {
      const all = Object.values(t.steps);
      if (t.stopped) return 'stopped';
      if (all.some((s) => s.state === 'failed')) return 'failed';
      return all.every((s) => s.state === 'done') ? 'done' : 'running';
    },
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
      state.workflows = state.workflows.filter((w) => w.id !== id); save();
    },
    async create({ project, title, text, workflow }) {
      if (!homebot || !key) throw fail(503, 'Tasks run on Prefect, which reaches Homebot through the ask endpoint. Set ASK_BIND and ASK_KEY for the agent service (see the guide).');
      const p = workspace.view().projects.find((x) => x.id === project && x.cwd);
      if (!p) throw fail(400, 'Choose a project that has a folder.');
      if (typeof title !== 'string' || !title.trim() || title.length > 100) throw fail(400, 'Give the task a title of up to 100 characters.');
      if (typeof text !== 'string' || text.length > 20_000) throw fail(400, 'The description can be up to 20,000 characters.');
      const wf = state.workflows.find((w) => w.id === workflow);
      if (!wf) throw fail(400, 'No such workflow.');
      if (state.tasks.filter((t) => api.stateOf(t) === 'running').length >= 10) throw fail(409, 'Ten tasks are already running. Wait for one to finish.');
      const cwd = await addWorktree(p.cwd, title); // the shared sandbox: its own branch and folder
      fs.mkdirSync(path.join(cwd, NOTES), { recursive: true });
      fs.writeFileSync(path.join(cwd, NOTES, '.gitignore'), '*\n');
      const t = { id: `t_${crypto.randomBytes(5).toString('hex')}`, project: p.id, title: title.trim(), text: text.trim(), cwd, branch: `homebot/${path.basename(cwd)}`,
        workflow: structuredClone(wf), steps: Object.fromEntries(wf.nodes.map((n) => [n.id, { state: 'waiting' }])), created: Date.now() };
      state.tasks.unshift(t);
      state.tasks = state.tasks.slice(0, 200);
      save();
      try { t.run = (await apps.runTask({ task: t.id, homebot }, key)).run; }
      catch (e) { t.stopped = true; t.error = e.message; }
      save();
      return t;
    },
    // what Prefect calls: the steps in order, start one, and how one is going
    order: (id) => ({ steps: order(get(id).workflow) }),
    async start(id, stepId) {
      const t = get(id), s = stepOf(t, stepId);
      if (s.state !== 'waiting' || t.stopped) return api.status(id, stepId); // Prefect may ask twice
      const node = t.workflow.nodes.find((n) => n.id === stepId);
      const session = workspace.createSession({ provider: node.provider, cwd: t.cwd, project: t.project, name: `${t.title} · ${node.name}`, mode: node.mode, model: node.model, effort: node.effort });
      Object.assign(s, { state: 'running', session: session.id, started: Date.now() });
      save();
      try { s.chat = (await workspace.send(session.id, { text: prompt(t, node) })).chat; }
      catch (e) { Object.assign(s, { state: 'failed', line: e.message }); }
      save();
      return api.status(id, stepId);
    },
    status(id, stepId) {
      const t = get(id), s = stepOf(t, stepId);
      return { state: t.stopped && s.state !== 'done' ? 'failed' : s.state, line: t.stopped ? 'The task was stopped.' : s.line || '' };
    },
    stop(id) {
      const t = get(id);
      t.stopped = true;
      for (const s of Object.values(t.steps)) if (s.state === 'running' && s.chat) { hub.stop(s.chat); s.state = 'failed'; s.line = 'Stopped.'; }
      save();
    },
    // forgets the task; its worktree and branch stay, since they may hold the only copy of the work
    remove(id) {
      const t = get(id);
      if (api.stateOf(t) === 'running') throw fail(409, 'Stop the task first.');
      state.tasks = state.tasks.filter((x) => x !== t); save();
    },
  };
  return api;
}
