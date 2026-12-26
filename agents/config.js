// MCP servers, skills and plugins: read from where Claude and Codex keep them, changed only through
// their own commands, so what you do here and in a terminal is the same thing. Secrets stay on this machine.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fail, isFolder } from './check.js';
import { readPlain } from './safe-fs.js';

const NAME = /^[A-Za-z0-9][\w-]{0,63}$/;
const EXISTING = /^[^-\n\0][^\n\0]{0,150}$/; // names already there may have spaces or colons
const PLUGIN = /^[A-Za-z0-9][\w.-]*@[A-Za-z0-9][\w.-]*$/;
const SECRETISH = /key|token|secret|passw|auth|header|cookie|credential/i;

const shell = (home) => (cmd, args, { cwd = home, timeout = 60_000 } = {}) => new Promise((resolve, reject) => {
  const child = execFile(cmd, args, { cwd, timeout, maxBuffer: 20_000_000, env: { ...process.env, HOME: home } }, (error, stdout, stderr) => {
    if (!error) return resolve(stdout);
    reject(new Error((stderr || stdout || error.message).trim().split('\n').slice(-3).join(' ')));
  });
  child.stdin?.end(); // nothing here can answer a prompt
});

const json = (file) => { try { return JSON.parse(readPlain(file)); } catch { return {}; } };
const text = (file) => { try { return readPlain(file); } catch { return ''; } };
const above = (dir) => { const out = []; for (let d = dir; d; d = path.dirname(d)) { out.push(d); if (d === path.dirname(d)) break; } return out; };

export function shownUrl(url) {
  try { const u = new URL(url); return `${u.protocol}//${u.host}${u.pathname === '/' && !u.search ? '' : '/…'}`; } catch { return '…'; }
}
export function shownCommand(command, args = []) {
  const shown = args.map((arg, i) => {
    if (SECRETISH.test(args[i - 1] || '') && args[i - 1].startsWith('-')) return '…';
    const eq = arg.indexOf('=');
    if (eq > 0 && SECRETISH.test(arg.slice(0, eq))) return `${arg.slice(0, eq)}=…`;
    if (/^[a-z+]+:\/\//i.test(arg)) return shownUrl(arg);
    if (SECRETISH.test(arg) && /[ :]/.test(arg)) return '…';
    return /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9_\-.]{24,}$/.test(arg) ? '…' : arg;
  });
  return [command, ...shown].join(' ');
}

// what an agent started in `cwd` would load; a change means an open chat has to start again to see it
export function fingerprint(home, agent, cwd) {
  let seen;
  if (agent === 'codex') {
    let on = false;
    seen = text(path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml')).split('\n')
      .filter((line) => { const table = line.match(/^\s*\[+\s*([^\]]+)/)?.[1]; if (table) on = /^(mcp_servers|plugins|skills)\b/.test(table); return on; });
  } else {
    const own = json(path.join(home, '.claude.json'));
    const folders = above(cwd);
    seen = [own.mcpServers,
      folders.map((d) => own.projects?.[d]?.mcpServers),
      folders.map((d) => text(path.join(d, '.mcp.json'))),
      [path.join(home, '.claude/settings.json'), path.join(cwd, '.claude/settings.json'), path.join(cwd, '.claude/settings.local.json')].map((f) => json(f).enabledPlugins),
      Object.entries(json(path.join(home, '.claude/plugins/installed_plugins.json')).plugins || {}).map(([id, at]) => [id, [].concat(at).map((a) => a.installPath)])];
  }
  return crypto.createHash('sha1').update(JSON.stringify(seen)).digest('hex');
}

// Claude's MCP servers that a chat in `cwd` would load, by name: your own, the project's .mcp.json and the folder's own (local), the nearest winning.
// shortcut: ${VAR} in a .mcp.json is not filled in when a board step picks the server by name; add such a server with its values (Settings) if a step needs it
export function claudeMcp(home, cwd) {
  const own = json(path.join(home, '.claude.json')), dirs = above(cwd).reverse();
  return Object.assign({}, own.mcpServers, ...dirs.map((d) => json(path.join(d, '.mcp.json')).mcpServers), ...dirs.map((d) => own.projects?.[d]?.mcpServers));
}
// every Claude MCP server name configured on this machine (yours and the folders'), for the board steps' picker
export function claudeMcpNames(home) {
  const own = json(path.join(home, '.claude.json'));
  return [...new Set([own.mcpServers, ...Object.values(own.projects || {}).map((p) => p?.mcpServers)].flatMap((m) => Object.keys(m || {})))].filter((n) => n !== 'homebot').sort();
}

// puts each value where its stand-in is, in one step; false, and nothing changed, when one is not there
function fill(file, held) {
  let out = text(file);
  for (const [id, value] of held) {
    const found = new RegExp(`(["'])${id.replace(/[./]/g, '\\$&')}\\1`, 'g'); // as a whole string, in JSON or TOML
    if (!found.test(out)) return false;
    // a JSON string is a TOML basic string too, but for DEL
    out = out.replace(found, () => JSON.stringify(value).replaceAll('\x7f', '\\u007f'));
  }
  fs.writeFileSync(`${file}.hb-tmp`, out, { mode: fs.statSync(file).mode & 0o777 });
  fs.renameSync(`${file}.hb-tmp`, file);
  return true;
}

export function createConfig({ home = os.homedir(), run = shell(home) } = {}) {
  const row = (agent, name, scope, cwd, s) => ({ agent, name, scope, cwd,
    type: s.type || (s.url ? 'http' : 'stdio'),
    target: s.url ? shownUrl(s.url) : shownCommand(s.command || '', s.args || []),
    vars: [...Object.keys(s.env || {}), ...Object.keys(s.headers || s.http_headers || {})] });

  const cache = new Map();
  const available = async () => {
    const hit = cache.get('available');
    if (hit && Date.now() - hit.at < 300_000) return hit.value;
    const value = JSON.parse(await run('claude', ['plugin', 'list', '--json', '--available'])).available || [];
    cache.set('available', { at: Date.now(), value });
    return value;
  };
  // a command that fails may quote what it was given
  const quietly = async (secrets, work) => {
    try { return await work(); } catch (e) { throw fail(502, secrets.filter((s) => s.length > 3).reduce((m, s) => m.split(s).join('…'), e.message).slice(0, 600)); }
  };

  return {
    async mcpList(folders = []) {
      const own = json(path.join(home, '.claude.json'));
      const servers = Object.entries(own.mcpServers || {}).map(([name, s]) => row('claude', name, 'user', '', s));
      for (const [cwd, p] of Object.entries(own.projects || {})) for (const [name, s] of Object.entries(p.mcpServers || {})) servers.push(row('claude', name, 'local', cwd, s));
      for (const cwd of folders) for (const [name, s] of Object.entries(json(path.join(cwd, '.mcp.json')).mcpServers || {})) servers.push(row('claude', name, 'project', cwd, s));
      let error = '';
      try {
        for (const s of JSON.parse(await run('codex', ['mcp', 'list', '--json']))) {
          const t = s.transport || {};
          servers.push(row('codex', s.name, 'user', '', { ...t, type: t.type === 'stdio' ? 'stdio' : 'http' }));
        }
      } catch (e) { error = `Codex: ${e.message.slice(0, 200)}`; }
      return { servers, error };
    },
    async mcpAdd({ name, type = 'stdio', command = '', args = [], url = '', env = {}, headers = {}, agents = [], scope = 'user', cwd = '' }) {
      const strings = (o) => o && typeof o === 'object' && Object.entries(o).every(([k, v]) => /^[A-Za-z0-9_-]{1,100}$/.test(k) && typeof v === 'string' && v.length <= 4000 && !v.includes('\n'));
      if (!NAME.test(name || '')) throw fail(400, 'Name it with letters, digits, dashes and underscores.');
      if (!['stdio', 'http', 'sse'].includes(type)) throw fail(400, 'Unknown kind of server.');
      if (!Array.isArray(agents) || !agents.length || !agents.every((a) => a === 'claude' || a === 'codex')) throw fail(400, 'Choose Claude, Codex or both.');
      if (!strings(env) || !strings(headers)) throw fail(400, 'Each variable or header needs a simple name and a one-line value.');
      if (type === 'stdio' && (typeof command !== 'string' || !command.trim() || command.startsWith('-') || !Array.isArray(args) || !args.every((a) => typeof a === 'string' && a.length <= 4000))) throw fail(400, 'Give the command that starts the server.');
      if (type !== 'stdio' && !/^https?:\/\/[^\s]+$/i.test(url)) throw fail(400, 'Give the server’s http or https address.');
      if (!['user', 'local'].includes(scope)) throw fail(400, 'Unknown scope.');
      if (agents.includes('claude') && scope === 'local' && !isFolder(cwd)) throw fail(400, 'Choose the folder it is for.');
      if (agents.includes('codex') && (type === 'sse' || (type === 'http' && Object.keys(headers).length))) throw fail(400, 'Codex’s command takes a plain http address only: no SSE and no headers. Add it for Claude alone.');
      // Values never travel as command arguments, which other users of this machine can read: the CLI is given stand-ins,
      // and the values are then written over them in its own file.
      const secrets = [...Object.values(env), ...Object.values(headers), url];
      const held = new Map(), mark = crypto.randomBytes(8).toString('hex');
      const stand = (value, as = (id) => id) => { if (!value) return value; const id = as(`hb-${mark}-${held.size}z`); held.set(id, value); return id; };
      const marked = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, stand(v)]));
      const given = { env: marked(env), headers: marked(headers), url: type === 'stdio' ? url : stand(url, (id) => `https://${id}.invalid/`) };
      for (const agent of agents) {
        await quietly(secrets, () => agent === 'claude'
          ? run('claude', ['mcp', 'add-json', name, JSON.stringify(type === 'stdio' ? { type, command, args, env: given.env } : { type, url: given.url, headers: given.headers }), '-s', scope], { cwd: scope === 'local' ? cwd : home })
          : run('codex', type === 'stdio'
            ? ['mcp', 'add', name, ...Object.entries(given.env).flatMap(([k, v]) => ['--env', `${k}=${v}`]), '--', command, ...args]
            : ['mcp', 'add', name, '--url', given.url]));
        const used = [...held].filter(([id]) => JSON.stringify(type === 'stdio' ? given.env : agent === 'claude' ? [given.url, given.headers] : [given.url]).includes(id));
        if (!used.length) continue;
        const file = agent === 'claude' ? path.join(home, '.claude.json') : path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml');
        if (!fill(file, used)) {
          await this.mcpRemove({ agent, name, scope, cwd }).catch(() => {});
          throw fail(502, `${agent === 'claude' ? 'Claude' : 'Codex'} did not keep the server where it was expected, so it was not added. Try again.`);
        }
      }
    },
    async mcpRemove({ agent, name, scope = 'user', cwd = '' }) {
      if (!EXISTING.test(name || '')) throw fail(400, 'Bad name.');
      if (agent === 'codex') return void await quietly([], () => run('codex', ['mcp', 'remove', name]));
      if (agent !== 'claude' || !['user', 'local', 'project'].includes(scope)) throw fail(400, 'Bad request.');
      if (scope !== 'user' && !isFolder(cwd)) throw fail(400, 'Its folder no longer exists.');
      await quietly([], () => run('claude', ['mcp', 'remove', name, '-s', scope], { cwd: scope === 'user' ? home : cwd }));
    },
    // asks Claude to reach each server it would use in this folder
    async mcpCheck(cwd = '') {
      const out = await quietly([], () => run('claude', ['mcp', 'list'], { cwd: cwd && isFolder(cwd) ? cwd : home, timeout: 90_000 }));
      return out.split('\n').flatMap((line) => {
        const m = line.match(/^(.+?): .* - \W*(\w.*)$/);
        return m ? [{ name: m[1], status: m[2].trim() }] : [];
      });
    },
    skills(folders = []) {
      const found = [];
      for (const [agent, dir, where] of [['claude', path.join(home, '.claude/skills'), ''], ['codex', path.join(home, '.codex/skills'), ''], ...folders.map((f) => ['claude', path.join(f, '.claude/skills'), f])]) {
        let names = [];
        try { names = fs.readdirSync(dir); } catch { continue; }
        for (const entry of names) {
          const head = text(path.join(dir, entry, 'SKILL.md')).match(/^---\n([\s\S]*?)\n---/)?.[1];
          if (!head) continue;
          const field = (k) => head.match(new RegExp(`^${k}:[ \\t]*(.*)$`, 'm'))?.[1].trim().replace(/^["']|["']$/g, '') || '';
          let description = field('description');
          if (/^[>|]-?$/.test(description)) description = head.split(/^description:.*$/m)[1]?.split('\n').filter((l) => l.startsWith(' ')).map((l) => l.trim()).join(' ') || '';
          found.push({ agent, name: field('name') || entry, description: description.slice(0, 300), where });
        }
      }
      return found.sort((a, b) => a.name.localeCompare(b.name));
    },
    async plugins() {
      return quietly([], async () => {
        const [installed, markets] = await Promise.all([run('claude', ['plugin', 'list', '--json']), run('claude', ['plugin', 'marketplace', 'list', '--json'])]);
        return {
          installed: JSON.parse(installed).map((p) => ({ id: p.id, version: p.version || '', scope: p.scope || 'user', enabled: !!p.enabled })),
          marketplaces: JSON.parse(markets).map((m) => ({ name: m.name, source: m.repo || shownUrl(m.url || '') || m.source })),
        };
      });
    },
    async pluginSearch(q = '') {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      const all = await quietly([], available);
      return all.filter((p) => words.every((w) => `${p.pluginId} ${p.description}`.toLowerCase().includes(w)))
        .sort((a, b) => (b.installCount || 0) - (a.installCount || 0)).slice(0, 30)
        .map((p) => ({ id: p.pluginId, description: p.description || '', installs: p.installCount || 0 }));
    },
    async pluginDo({ action, id = '', source = '', scope = 'user' }) {
      let args;
      if (['install', 'enable', 'disable', 'update', 'uninstall'].includes(action)) {
        if (!PLUGIN.test(id)) throw fail(400, 'Bad plugin name.');
        if (scope !== 'user') throw fail(400, 'That plugin belongs to one project. Change it with `claude plugin` in that folder.');
        args = ['plugin', action, id];
      } else if (action === 'marketplaceAdd') {
        if (!/^[A-Za-z0-9~/.][^\s]{0,300}$/.test(source)) throw fail(400, 'Give an owner/repo, a git or https address, or a folder.');
        args = ['plugin', 'marketplace', 'add', source];
      } else if (action === 'marketplaceRemove' || action === 'marketplaceUpdate') {
        if (!NAME.test(id) && !/^[A-Za-z0-9][\w.-]{0,100}$/.test(id)) throw fail(400, 'Bad marketplace name.');
        args = ['plugin', 'marketplace', action === 'marketplaceRemove' ? 'remove' : 'update', id];
      } else throw fail(400, 'That is not supported.');
      await quietly([], () => run('claude', args, { timeout: 180_000 }));
      cache.clear();
    },
  };
}
