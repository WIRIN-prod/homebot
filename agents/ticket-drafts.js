// The ticket being written on the board's New ticket screen, and the chat beside it ("Talk it through"). One draft, shared by every
// page, kept across page changes and restarts. The chat reads the project's code and proposes the ticket into the draft; it never
// creates one: only the person's Add or Add and start does (tasks.add, from the page), and that clears the draft.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fail } from './check.js';
import { SET_UP } from './setup-text.js';

const FIELDS = ['title', 'text', 'type', 'points', 'priority', 'labels', 'parent', 'workflow'];
const labelsOf = (l) => (Array.isArray(l) ? l : String(l || '').split(',').map((x) => x.trim()).filter(Boolean));

export function createTicketDrafts({ workspace, hub, tasks, helpers = { agent: () => (hub.providers.includes('claude') ? 'claude' : '') }, file = path.join(os.homedir(), '.config', 'homebot', 'ticket-drafts.json'), initial = null, keep = null }) {
  // { rev, at, ticket: the form's fields | null, note, session, project, chats: the earlier chats, kept out of the lists },
  // the owner's; and `people`, the same for each other person. A draft is one person's (workspace.personKey).
  let state = initial;
  const blank = () => ({ rev: 0, at: 0, ticket: null, note: '', session: '', project: '', chats: [] });
  if (!state) try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`${file} is damaged. Fix or move it; it will not be overwritten.`);
    state = blank();
  }
  const writeFile = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };
  const save = () => (keep ? keep(state, writeFile) : writeFile());
  const draftOf = (user) => (user ? (state.people ||= {})[user] ||= blank() : state);
  const everyone = () => [state, ...Object.values(state.people || {})];
  const sessionOf = (d) => workspace.view().sessions.find((s) => s.id === d.session && s.newTicket);
  const past = (d) => [...(d.chats || []), ...(sessionOf(d)?.chat ? [sessionOf(d).chat] : [])].slice(-50);
  const close = (d) => { if (sessionOf(d)) workspace.closeSession(d.session); };
  // every change goes through here, so `rev` tells the page when its copy is an old one
  const put = (d, more) => { Object.assign(d, { note: '', ...more, rev: d.rev + 1, at: Date.now() }); save(); };

  const api = {
    view(user = '') {
      const d = draftOf(user), open = sessionOf(d);
      return { rev: d.rev, ticket: d.ticket, note: d.note || '', session: open?.id || '', project: open ? d.project : '' };
    },
    // what you typed in the form while the chat is open; checked only when you press Add
    edit({ ticket, rev }, user = '') {
      const d = draftOf(user);
      if (rev !== d.rev) throw fail(409, 'The draft changed in the meantime.');
      if (!ticket || typeof ticket !== 'object' || Array.isArray(ticket) || JSON.stringify(ticket).length > 40_000) throw fail(400, 'Bad ticket.');
      put(d, { ticket, note: d.note }); // what the chat did last stays said
      return api.view(user);
    },
    // the ticket was added, or you start over: the chat closes (and stays out of the lists) and the form is empty again
    drop(user = '') { const d = draftOf(user), chats = past(d); close(d); put(d, { ticket: null, session: '', project: '', chats }); return api.view(user); },
    // a deleted person's draft, and any about a deleted project
    purge({ user, projects }) {
      if (user && state.people?.[user]) { close(state.people[user]); delete state.people[user]; }
      for (const d of everyone()) if (projects.has(d.project)) { close(d); Object.assign(d, { ticket: null, session: '', project: '', chats: [], note: '', rev: d.rev + 1 }); }
      save();
    },
    // the chat beside the form, on the project's folder: the one it has, or a new one (another project gets a new one)
    chat(project, { again = false } = {}, user = '') {
      const d = draftOf(user), open = sessionOf(d);
      if (open && d.project === project && !again) return open;
      const provider = helpers.agent();
      if (!provider) throw fail(400, `Talking a ticket through needs Claude or OpenCode. ${SET_UP}`);
      const p = workspace.view().projects.find((x) => x.id === project && x.cwd);
      if (!p) throw fail(400, 'Choose a project that has a folder.');
      const chats = past(d);
      close(d);
      // read: it never changes anything itself (claude.js and opencode.js give it read-only tools whatever the mode says)
      const session = workspace.createSession({ provider, cwd: p.cwd, project, name: `New ticket · ${p.label}`, mode: 'read', newTicket: project });
      Object.assign(d, { session: session.id, project, chats, at: Date.now() });
      save();
      return session;
    },
    owns: (chat) => everyone().some((d) => d.chats?.includes(chat)) || workspace.view().sessions.some((s) => s.newTicket && s.chat === chat),
    async tool(chat, name, a = {}) {
      const d = everyone().find((x) => sessionOf(x)?.chat === chat.key);
      if (!d) throw fail(400, 'This works only in the chat beside the New ticket form on the board.');
      if (name === 'ticket_draft') return JSON.stringify({ draft: d.ticket, project: d.project, ...tasks.ticketOptions(d.project) }, null, 1);
      if (name !== 'ticket_propose') throw fail(400, 'Unknown ticket tool.');
      const was = d.ticket || {};
      const given = Object.fromEntries(FIELDS.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
      if (!Object.keys(given).length) throw fail(400, `Give the fields of the ticket: ${FIELDS.join(', ')}.`);
      // what it leaves out stays as the form has it; the form's project is the chat's
      const merged = { type: 'story', priority: 'medium', ...was, ...given, labels: labelsOf(given.labels ?? was.labels), project: d.project, after: given.parent === undefined ? was.after : [] };
      const clean = tasks.checkTicket({ ...merged, points: merged.points === '' ? null : merged.points });
      const ticket = { project: d.project, type: clean.type, title: clean.title, text: clean.text, points: clean.points ?? '', priority: clean.priority, labels: clean.labels.join(', '), parent: clean.parent, ...(was.after || clean.after.length ? { after: clean.after } : {}), workflow: clean.chosen || '' };
      const edited = Object.keys(ticket).filter((k) => String(ticket[k] ?? '') !== String(was[k] ?? ''));
      if (!edited.length) return 'That is what the form already says, so nothing changed.';
      put(d, { ticket, note: was.title ? `changed ${edited.join(', ')}` : 'filled in the form' });
      return 'The user now sees this in the New ticket form, as a draft they can edit. Nothing is created until they press Add or Add and start; you cannot do that. Tell them in a sentence or two what you put in, and what they may want to check.';
    },
  };
  return api;
}
