// The settings forms for OpenCode. Config entries are read masked and written one field at a time through opencode-config.js,
// so comments, unknown fields and secrets stay as they are. Markdown agents, commands and skills are files of their own.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'jsonc-parser';
import { fail, inside } from './check.js';
import { shownCommand, shownUrl } from './config.js';
import { hidden, MASK } from './opencode-config.js';
import { loaded, scrubber } from './opencode.js';
import { signinMethods } from './opencode-signin.js';
import { claudeUntrusted, untrusted } from './opencode-trust.js';

const NAME = /^[A-Za-z0-9][\w-]{0,63}$/;
const PATHLIKE = /^(?=.{1,200}$)[A-Za-z0-9_][\w.-]{0,63}(\/[A-Za-z0-9_][\w.-]{0,63}){0,5}$/; // no "..", no dot files
const KINDS = { agents: ['agents', 'agent'], commands: ['commands', 'command'], skills: ['skills'] }; // the first is where new ones go
const LIMIT = 256 * 1024;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const object = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);
const modelText = (m) => (typeof m === 'string' ? m : m?.providerID ? `${m.providerID}/${m.model}${m.variant ? `#${m.variant}` : ''}` : '');
const text = (value, what, max = 100_000) => {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max) throw fail(400, `The ${what} is not usable.`);
  return value.trim();
};
const line = (value, what) => { const v = text(value, what, 4000); if (/[\x00-\x1f]/.test(v)) throw fail(400, `The ${what} has to be one line.`); return v; };
const model = (value) => { const m = line(value, 'model'); if (m && !/^[^/\s#]+\/\S+$/.test(m)) throw fail(400, 'Write the model as provider/model.'); return m; };

// MCP servers, under `mcp.servers`; the old way, straight under `mcp`, is left to the editor
const servers = (values) => object(values.mcp?.servers);
const maps = { local: 'environment', remote: 'headers' };
const unhide = (map) => Object.fromEntries(Object.entries(object(map)).map(([k, v]) => [k, v === MASK ? '' : String(v)]));

// ---- secrets in a Markdown file: header and variable values, and anything that looks like a key ----
function hide(source) {
  let front = source.startsWith('---\n'), under = -1;
  const originals = new Map();
  const lines = source.split('\n').map((was, i) => {
    if (front && i && was.startsWith('---')) front = false;
    let now = was;
    const pair = front && was.match(/^(\s*(?:- )?["']?([\w.-]+)["']?\s*:[ \t]*)(.*)$/);
    const indent = was.length - was.trimStart().length;
    if (under >= 0 && was.trim() && indent <= under) under = -1;
    if (pair) {
      const value = hidden(pair[3], under >= 0 || /authorization|api[-_]?key|token$|secret|passw|cookie|credential/i.test(pair[2]));
      if (value !== pair[3]) now = pair[1] + value;
      if (!pair[3] && /^(headers|env|environment)$/i.test(pair[2])) under = indent;
    } else if (was) now = hidden(was, false);
    if (now !== was) originals.set(now, [...(originals.get(now) || []), was]);
    return now;
  });
  return { shown: lines.join('\n'), originals };
}
function restore(next, current) {
  const { originals } = hide(current);
  return next.split('\n').map((l, i) => {
    if (!l.includes(MASK)) return l;
    const was = originals.get(l)?.shift();
    if (was === undefined) throw fail(400, `Line ${i + 1}: that value is hidden, and there is no stored one for it here. Type it again.`);
    return was;
  }).join('\n');
}

export function createSettings({ config, oc = null, claude = false }) {
  const shownOf = (scope, folders) => {
    const read = config.read(scope, folders);
    return { ...read, values: (!read.problem && parse(read.text, [], { allowTrailingComma: true })) || {} };
  };

  // ---- Markdown files ----
  function baseOf(scope, folders) {
    config.read(scope, folders); // refuses a folder that is not one of yours
    return scope ? path.join(path.resolve(scope), '.opencode') : config.global;
  }
  // links are not followed, so nothing outside these folders is listed, and only what is listed can be changed
  function walk(dir, skills, at = [], found = []) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return found; }
    if (skills && at.length && entries.some((e) => e.name === 'SKILL.md' && e.isFile())) return [...found, { name: at.at(-1), rel: [...at, 'SKILL.md'] }];
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      if (e.isDirectory() && at.length < 5) found = walk(path.join(dir, e.name), skills, [...at, e.name], found);
      else if (e.isFile() && e.name.endsWith('.md') && (!skills || !at.length)) found.push({ name: [...at, e.name.slice(0, -3)].join('/'), rel: [...at, e.name] });
    }
    return found;
  }
  // root: the project, which a linked .opencode or kind folder must not lead out of; your own config may be linked anywhere
  const files = (base, root) => Object.entries(KINDS).flatMap(([kind, dirs]) => dirs.filter((dir) => !root || inside(root, path.join(base, dir))).flatMap((dir) => walk(path.join(base, dir), kind === 'skills')
    .map((f) => ({ kind, name: f.name, id: [dir, ...f.rel].join('/'), file: path.join(base, dir, ...f.rel) }))).sort((a, b) => a.name.localeCompare(b.name)));

  function withText(f) {
    let source = '';
    try { if (fs.statSync(f.file).size > LIMIT) return { ...f, description: '', text: '', cut: true }; source = fs.readFileSync(f.file, 'utf8'); } catch { return { ...f, description: '', text: '', cut: true }; }
    const { shown } = hide(source);
    const head = shown.match(/^---\r?\n([\s\S]*?)\n---/)?.[1] || '';
    return { ...f, description: head.match(/^description:[ \t]*(.*)$/m)?.[1].trim().replace(/^["']|["']$/g, '').slice(0, 300) || '', text: shown };
  }

  function writeFile(base, b, root) {
    const { kind, id, name } = b;
    if (!Object.hasOwn(KINDS, kind) || !['save', 'remove'].includes(b.op)) throw fail(400, 'Bad request.');
    const there = files(base, root).filter((f) => f.kind === kind);
    let target = there.find((f) => f.id === id)?.file;
    if (id !== undefined && !target) throw fail(404, 'No such file.');
    if (b.op === 'remove') {
      if (!target) throw fail(404, 'No such file.');
      fs.rmSync(target);
      if (path.basename(target) === 'SKILL.md') try { fs.rmdirSync(path.dirname(target)); } catch { /* the skill's other files stay */ }
      return;
    }
    if (typeof b.text !== 'string' || Buffer.byteLength(b.text) > LIMIT) throw fail(400, 'Write up to 256 KB.');
    if (!target) {
      if (!PATHLIKE.test(name || '') || (kind === 'skills' && name.includes('/'))) throw fail(400, 'Name it with letters, digits, dots, dashes and underscores.');
      const parts = kind === 'skills' ? [name, 'SKILL.md'] : `${name}.md`.split('/');
      let at = path.join(base, KINDS[kind][0]);
      if (root && !inside(root, at)) throw fail(409, 'That folder is a link out of the project.');
      for (const part of parts) {
        at = path.join(at, part);
        let stat;
        try { stat = fs.lstatSync(at); } catch { continue; }
        if (stat.isSymbolicLink()) throw fail(409, 'That path goes through a link.');
      }
      if (there.some((f) => f.name === name) || fs.existsSync(at)) throw fail(409, `There is already one called ${name}.`);
      target = at;
    }
    let current = '';
    try { current = fs.readFileSync(target, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const next = restore(b.text, current);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temp, next, { flag: 'wx' });
      if (current) fs.chmodSync(temp, fs.statSync(target).mode);
      fs.renameSync(temp, target);
    } finally { fs.rmSync(temp, { force: true }); }
  }

  // ---- config entries: each answers with the [path, value] pairs to write ----
  // only what was changed is written; a value that still has a mask in it cannot be
  function setter(changes) {
    return (at, value, was) => {
      if (same(value, was)) return;
      if (JSON.stringify(value ?? '').includes(MASK)) throw fail(400, `Part of ${at.at(-1)} is hidden. Type the whole value again.`);
      changes.push([at, value]);
    };
  }

  function mcpChanges(b, shown, raw) {
    const changes = [], set = setter(changes), at = ['mcp', 'servers', b.name];
    const old = Object.hasOwn(servers(raw), b.name) ? servers(raw)[b.name] : undefined;
    if (b.op === 'add') {
      if (!NAME.test(b.name || '')) throw fail(400, 'Name it with letters, digits, dashes and underscores.');
      if (old || Object.hasOwn(object(raw.mcp), b.name)) throw fail(409, `There is already an OpenCode server called ${b.name}.`);
    } else if (!old) throw fail(404, 'No such server.');
    if (b.op === 'remove') return [[at, undefined]];
    if (b.op === 'toggle') return [[[...at, 'disabled'], b.disabled === true || undefined]];
    if (!['add', 'edit'].includes(b.op)) throw fail(400, 'Bad request.');
    const e = object(b.entry), type = e.type, was = object(servers(shown)[b.name]);
    if (!maps[type] || (old && old.type !== type)) throw fail(400, 'Unknown kind of server.');
    const target = type === 'local' ? 'command' : 'url';
    const value = type === 'local' ? list(e.command).map((a) => text(a, 'command', 4000)) : line(e.url, 'address');
    if (type === 'local' ? !value[0] : !/^https?:\/\/\S+$/i.test(value)) throw fail(400, type === 'local' ? 'Give the command that starts the server.' : 'Give the server’s http or https address.');
    const moved = !!old && !same(value, was[target]);
    const key = maps[type], given = object(e[key]), wanted = {};
    for (const [k, v] of Object.entries(given)) {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(k)) throw fail(400, 'Each variable or header needs a simple name.');
      const stored = old && Object.hasOwn(object(old[key]), k);
      if (line(v, 'value')) wanted[k] = v;
      else if (!stored) throw fail(400, `Give ${k} a value.`);
      // a saved secret is never handed to another address or program
      else if (moved && object(was[key])[k] === MASK) throw fail(400, `The ${type === 'local' ? 'command' : 'address'} changed, so type ${k} again.`);
    }
    if (moved && was.oauth?.client_secret === MASK) throw fail(400, 'This server has a saved client secret. Change its address in the config editor.');
    if (!old) return [[at, { type, [target]: value, ...(Object.keys(wanted).length ? { [key]: wanted } : {}), ...(e.disabled ? { disabled: true } : {}) }]];
    set([...at, target], value, was[target]);
    if (e[key] !== undefined) {
      for (const [k, v] of Object.entries(wanted)) set([...at, key, k], v, object(was[key])[k]);
      for (const k of Object.keys(object(old[key]))) if (!Object.hasOwn(given, k)) changes.push([[...at, key, k], undefined]);
    }
    set([...at, 'disabled'], e.disabled === true || undefined, was.disabled || undefined);
    return changes;
  }

  const FIELDS = { agents: ['description', 'mode', 'model', 'system', 'steps', 'disabled'], commands: ['template', 'description', 'agent', 'model'] };
  function entryChanges(b, shown, raw) {
    const changes = [], set = setter(changes), at = [b.section, b.name];
    const old = Object.hasOwn(object(raw[b.section]), b.name) ? raw[b.section][b.name] : undefined;
    if (b.op === 'add') {
      if (!PATHLIKE.test(b.name || '')) throw fail(400, 'Name it with letters, digits, dots, dashes and underscores.');
      if (old) throw fail(409, `There is already one called ${b.name}.`);
    } else if (!old) throw fail(404, 'No such entry.');
    if (b.op === 'remove') return [[at, undefined]];
    if (!['add', 'edit'].includes(b.op)) throw fail(400, 'Bad request.');
    const was = object(object(shown[b.section])[b.name]), next = {};
    for (const f of FIELDS[b.section]) {
      const v = object(b.entry)[f];
      if (v === undefined) continue; // not sent: left as it is
      if (f === 'disabled') next[f] = v === true || undefined;
      else if (f === 'steps') { next[f] = v === '' ? undefined : Number(v); if (next[f] !== undefined && !(Number.isInteger(next[f]) && next[f] > 0)) throw fail(400, 'Steps is a whole number above zero.'); }
      else next[f] = (f === 'model' && v !== modelText(was.model) ? model(v) : text(v, f)) || undefined;
      if (f === 'mode' && next[f] && !['primary', 'subagent', 'all'].includes(next[f])) throw fail(400, 'Unknown mode.');
    }
    if (b.section === 'commands' && !(next.template ?? (old && was.template))) throw fail(400, 'Write the command’s prompt.');
    if (!old) {
      const made = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined));
      if (JSON.stringify(made).includes(MASK)) throw fail(400, 'Type the whole value again.');
      return [[at, made]];
    }
    for (const [f, v] of Object.entries(next)) set([...at, f], v, f === 'model' ? modelText(was.model) || undefined : f === 'disabled' ? was[f] || undefined : was[f]);
    return changes;
  }

  function modelChanges(b, shown) {
    const changes = [], set = setter(changes);
    for (const [field, at, was] of [['model', ['model'], modelText(shown.model)], ['smallModel', ['agents', 'title', 'model'], modelText(shown.agents?.title?.model) || modelText(shown.small_model)]]) {
      if (b[field] === undefined || b[field] === was) continue;
      set(at, model(b[field]) || undefined, undefined);
      if (!b[field]) changes.push([at, undefined]);
      if (field === 'smallModel' && shown.small_model !== undefined) changes.push([['small_model'], undefined]); // or clearing would bring it back
    }
    return changes;
  }

  const rule = (r) => {
    const made = { action: line(r?.action, 'action'), resource: line(r?.resource, 'pattern'), effect: r?.effect };
    if (!made.action || !made.resource) throw fail(400, 'A rule needs an action and what it applies to.');
    if (!['allow', 'ask', 'deny'].includes(made.effect)) throw fail(400, 'A rule says allow, ask or deny.');
    return made;
  };
  const index = (i, items) => { if (!Number.isInteger(i) || i < 0 || i >= items.length) throw fail(404, 'There is no such entry.'); return i; };

  function permissionChanges(b, shown, raw) {
    const rules = list(raw.permissions), was = list(shown.permissions), changes = [], set = setter(changes);
    if (b.op === 'add') return [[['permissions', -1], rule(b.rule)]];
    const i = index(b.index, rules);
    if (b.op === 'remove') return [[['permissions', i], undefined]];
    if (b.op === 'edit') { const next = rule(b.rule); for (const k of Object.keys(next)) set(['permissions', i, k], next[k], was[i][k]); return changes; }
    if (b.op !== 'move') throw fail(400, 'Bad request.');
    const order = [...rules];
    order.splice(index(b.to, rules), 0, ...order.splice(i, 1));
    // values are moved as stored, a field at a time
    order.forEach((r, n) => { for (const k of ['action', 'resource', 'effect']) if (r[k] !== rules[n][k]) changes.push([['permissions', n, k], r[k]]); });
    return changes;
  }

  function listChanges(b, shown, raw) {
    const at = b.section, items = list(raw[at]), plugins = at === 'plugins';
    if (at === 'skills' && raw.skills !== undefined && !Array.isArray(raw.skills)) throw fail(409, 'Skill folders are written in the old way here. Change them in the config editor.');
    if (b.op === 'remove') return [[[at, index(b.index, items)], undefined]];
    if (plugins && b.op === 'off') {
      const id = line(b.id, 'plugin');
      if (!/^[\w@][\w.@/-]*$/.test(id) || id.startsWith('homebot')) throw fail(400, 'That plugin cannot be switched off.');
      return [[[at, -1], `-${id}`]];
    }
    const value = line(b.value, plugins ? 'plugin' : 'path or address');
    if (!value || (plugins && /^-|^\*|\s/.test(value))) throw fail(400, plugins ? 'Give a plugin’s package name or folder.' : 'Give a path or an address.');
    if (b.op === 'add') {
      if (value.includes(MASK)) throw fail(400, 'Type the whole value again.');
      return [[[at, -1], value]];
    }
    if (b.op !== 'edit' || plugins) throw fail(400, 'Bad request.');
    const i = index(b.index, items), changes = [];
    setter(changes)([at, i], value, list(shown[at])[i]);
    return changes;
  }

  const SECTIONS = { models: modelChanges, permissions: permissionChanges, mcp: mcpChanges, agents: entryChanges, commands: entryChanges, instructions: listChanges, skills: listChanges, plugins: listChanges };

  function view(scope, folders = []) {
    const { values, problem, file } = shownOf(scope, folders);
    const { revision } = config.read(scope, folders);
    const old = [...['permission', 'agent', 'command', 'plugin'].filter((k) => values[k] !== undefined),
      ...Object.keys(object(values.mcp)).filter((k) => k !== 'servers' && k !== 'timeout').map((k) => `mcp.${k}`),
      ...(values.skills !== undefined && !Array.isArray(values.skills) ? ['skills'] : [])];
    const folder = path.dirname(file);
    return {
      file, revision, problem, old,
      model: modelText(values.model),
      smallModel: modelText(values.agents?.title?.model) || modelText(values.small_model),
      permissions: list(values.permissions),
      mcp: Object.entries(servers(values)).map(([name, s]) => ({ name, type: s.type, disabled: !!s.disabled,
        ...(s.type === 'local' ? { command: s.command, environment: unhide(s.environment) } : { url: s.url, headers: unhide(s.headers) }) })),
      agents: Object.entries(object(values.agents)).map(([name, a]) => ({ name, description: a.description || '', mode: a.mode || '', model: modelText(a.model), system: a.system || '', steps: a.steps ?? '', disabled: !!a.disabled })),
      commands: Object.entries(object(values.commands)).map(([name, c]) => ({ name, template: c.template || '', description: c.description || '', agent: c.agent || '', model: modelText(c.model) })),
      instructions: list(values.instructions),
      skills: list(values.skills),
      plugins: list(values.plugins).map((p) => {
        const spec = typeof p === 'string' ? p : p.package, off = spec.startsWith('-');
        let at = '';
        try { at = spec.startsWith('file:') ? fileURLToPath(spec) : /^[./]/.test(spec) ? path.resolve(folder, spec) : ''; } catch { /* not an address of a file */ }
        return { spec: off ? spec.slice(1) : spec, off, options: !!p.options, ...(at ? { path: at } : {}) };
      }),
      untrusted: scope ? [...new Set([...untrusted(scope), ...(claude ? claudeUntrusted(scope) : [])])] : [],
      files: files(baseOf(scope, folders), scope).map(withText).map(({ file: full, ...f }) => ({ ...f, path: full })),
    };
  }

  function save(b, folders = []) {
    const scope = String(b.project || '');
    if (b.section === 'files') return writeFile(baseOf(scope, folders), b, scope);
    if (!Object.hasOwn(SECTIONS, b.section)) throw fail(400, 'Bad request.');
    const { values, problem, revision } = shownOf(scope, folders);
    if (problem) throw fail(409, `The config file has a mistake, so fix it in the config editor first. ${problem}`);
    // entries are found by position in a list, so the list must be the one that was shown; named ones need no such check
    const byName = ['mcp', 'agents', 'commands'].includes(b.section);
    if ((!byName || b.revision !== undefined) && b.revision !== revision) throw fail(409, 'The config file changed since it was opened. Look again.');
    const changes = SECTIONS[b.section](b, values, config.values(scope, folders));
    if (changes.length) config.editMany(scope, changes, folders);
  }

  // an entry of the Add server form, shared with Claude and Codex
  const fromForm = ({ name, type, command, args = [], url, env: vars, headers, cwd }) => ({ section: 'mcp', op: 'add', name, project: cwd || '',
    entry: type === 'stdio' || !type ? { type: 'local', command: [command, ...list(args)], environment: vars } : { type: 'remote', url, headers } });

  return {
    view,
    save,
    // dry: only says whether it could be added
    mcpAdd(form, folders, dry = false) {
      const b = fromForm(form);
      if (!dry) return save(b, folders);
      const { values, problem } = shownOf(b.project, folders);
      if (problem) throw fail(409, problem);
      mcpChanges(b, values, config.values(b.project, folders));
    },
    mcpRows(folders = []) {
      // a folder whose file cannot be read lists nothing; its own page says why
      const values = (cwd) => { try { return shownOf(cwd, folders).values; } catch (e) { if (!cwd) throw e; return {}; } };
      return ['', ...folders].flatMap((cwd) => Object.entries(servers(values(cwd))).map(([name, s]) => ({
        agent: 'opencode', name, scope: cwd ? 'project' : 'user', cwd, type: s.type === 'local' ? 'stdio' : 'http', disabled: !!s.disabled,
        target: s.type === 'local' ? shownCommand(s.command?.[0] || '', list(s.command).slice(1)) : shownUrl(s.url),
        vars: Object.keys(object(s[maps[s.type]])),
      })));
    },
    // what the running OpenCode has: plugins with their ids, and how each MCP server is doing
    async loaded(scope, folders = []) {
      await config.read(scope, folders); // refuses a folder that is not one of yours
      if (!oc?.installed()) return { plugins: [], mcp: [] };
      const c = await oc.client(), location = { directory: scope || oc.home };
      await loaded(c, location, oc.guard || oc.home);
      const [plugins, mcp, integrations] = await Promise.all([c.plugin.list({ location }), c.mcp?.list({ location }) ?? { data: [] }, c.integration?.list({ location }) ?? { data: [] }]);
      const scrub = scrubber();
      return {
        plugins: plugins.data.filter((p) => p.id && p.source.type !== 'builtin' && !p.id.startsWith('homebot'))
          .map((p) => ({ id: p.id, spec: p.source.type === 'package' ? p.source.target : p.source.path })),
        mcp: mcp.data.map((s) => ({ name: s.name, status: s.status.status, error: scrub(s.status.error || '').slice(0, 300),
          integrationID: s.integrationID || '', methods: signinMethods(integrations.data.find((i) => i.id === s.integrationID)) })),
      };
    },
  };
}
