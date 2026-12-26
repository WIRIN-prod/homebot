// What the service accepts from a request.
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';

export const MODES = ['ask', 'edits', 'read', 'auto'];
export const modeFits = (provider, mode) => MODES.includes(mode) && (mode !== 'auto' || provider !== 'codex'); // Claude checks what Auto runs; OpenCode's runs all but what your settings deny (owner's decision)
export const EFFORT_RE = /^[a-z]{0,10}$/;
export const MODEL_RE = /^[\w.:/@-]{1,128}$/; // OpenCode's are provider/model, with more slashes or an @
// a conversation as Homebot names it: its agent, then that agent's id
export const CHAT = '(?:claude|codex|opencode):[\\w-]{1,100}';
export const CHAT_RE = new RegExp(`^${CHAT}$`);
// what a board step keeps whatever it blocks: Homebot's own tools (ticket_report above all) and the search that may be needed to load them
export const KEEPS = (tool) => /^(mcp__(homebot($|__|\()|\*)|homebot($|_|\())/i.test(tool) || /^ToolSearch\b/.test(tool);
export const fail = (status, message) => Object.assign(new Error(message), { status });
export const isFolder = (p) => typeof p === 'string' && path.isAbsolute(p) && (() => { try { return fs.statSync(p).isDirectory(); } catch { return false; } })();
// whether your shell rules deny a command. Claude and OpenCode apply them to their own shells only, not to Homebot's shared terminal.
// shortcut: splits on the usual separators rather than parsing the shell, so quoting can fool it; parse it if that matters
export function denied(rules, command) {
  const wild = (pattern, value) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/ \*$/, '( .*)?').replace(/\*/g, '.*')}$`, 's').test(value);
  const shell = rules.filter((r) => wild(r.action, 'shell'));
  return [command, ...command.split(/&&|\|\||[;|&\n()]/)].some((part) => shell.findLast((r) => wild(r.resource, part.trim()))?.effect === 'deny');
}

// whether a file, with every link on the way to it followed, is still under root; what does not exist yet cannot lead away
export function inside(root, file) {
  const real = (p) => {
    try { return fs.realpathSync(p); } catch (e) {
      if (e.code !== 'ENOENT') return '';
      try { fs.lstatSync(p); return ''; } catch { /* not there at all */ }
      const up = path.dirname(p);
      return up === p ? p : path.join(real(up) || '/dev/null', path.basename(p));
    }
  };
  const base = real(path.resolve(root)), at = real(path.resolve(file));
  return !!base && (at === base || at.startsWith(base.replace(/\/?$/, path.sep)));
}

// What one request to a workspace's runner carries (a token, who commits). Never put in process.env, which every other
// request shares: whatever starts a program on a request's behalf takes its environment from here.
export const requestEnv = new AsyncLocalStorage();
export function environ() {
  const own = requestEnv.getStore();
  if (!own) return process.env;
  const env = { ...process.env, ...own };
  for (const [name, value] of Object.entries(own)) if (value === null) delete env[name];
  return env;
}

// Claude's names for the same things, so a list written with them still holds in an OpenCode step
export const OPENCODE_ACTION = { Agent: 'subagent', Task: 'subagent', AskUserQuestion: 'question', Bash: 'shell', Edit: 'edit', Glob: 'glob', Grep: 'grep', MultiEdit: 'edit', NotebookEdit: 'edit', Read: 'read', Skill: 'skill', TodoWrite: 'todowrite', WebFetch: 'webfetch', WebSearch: 'websearch', Write: 'edit', write: 'edit', patch: 'edit' };
