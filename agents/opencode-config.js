// OpenCode's config files: the one place Homebot reads and changes them. Providers, forms and the editor all come here.
// Secrets never leave: they are read as MASK, and a MASK that comes back is replaced by what the file holds at that place.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyEdits, createScanner, findNodeAtLocation, modify, parse, parseTree, printParseErrorCode } from 'jsonc-parser';
import { z } from 'zod';
import { fail, inside } from './check.js';

export const MASK = '••••••••';
const PARSE = { allowTrailingComma: true };

// ---- the schema of the pinned version, from https://opencode.ai/config.json ----
const SCHEMA = JSON.parse(fs.readFileSync(new URL('./opencode-config.schema.json', import.meta.url), 'utf8'));
// its references to models.dev only list model names; nothing is fetched while checking
const local = (o) => (Array.isArray(o) ? o.map(local) : o && typeof o === 'object'
  ? Object.fromEntries(Object.entries(o).filter(([k, v]) => !(k === '$ref' && !v.startsWith('#/'))).map(([k, v]) => [k, local(v)])) : o);
const checker = z.fromJSONSchema(local(SCHEMA));

// ---- what counts as a secret ----
const SECRET_NAME = /key|token|secret|passw|passphrase|^auth$|authorization|credential|cookie/i;
const SECRET_MAPS = /^(headers|env|environment)$/i; // every value in these
const KEYLIKE = /\b(?:sk|pk|rk|gsk|xai|ghp|gho|github_pat)[-_][\w-]{0,200}?[A-Za-z0-9]{16}|\bAIza[\w-]{20,}|\bBearer\s+[\w.=-]{8,}/;
const URL_USER = /^([a-z][\w+.-]*:\/\/)[^/?#\s]*@/i;
// linear: each name is matched once and tested after; a value runs on over ; and ? until the next name=
const URL_QUERY = /([?&#;][^?&#;=\s]*=)([^&#;?\s]*(?:[;?](?![^?&#;=\s]*=)[^&#;?\s]*)*)/g;
const QUERY_NAME = /key|token|secret|passw|auth|sig|credential/i;
const FLAG = /^-.*(key|token|secret|passw|auth|header|cookie|credential)/i;
const ASSIGNED = /^([\w-]+)(\s*[:=]\s*)(.+)$/;
const ASSIGNED_NAME = /authorization|key|token|secret|passw|cookie/i;
// under these the property names are the user's own, so a provider called "key-gateway" is not a secret
const NAMED = /^(providers?|mcp|mcp\.servers|agents?|commands?|.*\.models)$/;
const onlyReferences = (v) => /^\s*(?:(?:bearer|basic|token)\s*)?$/i.test(v.replace(/\{(env|file):[^{}]*\}/g, ''));

export function hidden(value, secret, previous) {
  if (!value || onlyReferences(value)) return value;
  if (secret || KEYLIKE.test(value) || (previous !== undefined && FLAG.test(previous) && !previous.includes('='))) return MASK;
  let out = value.replace(URL_USER, `$1${MASK}@`).replace(URL_QUERY, (all, name, given) => (given && QUERY_NAME.test(name) ? name + MASK : all));
  if (previous !== undefined) out = out.replace(ASSIGNED, (all, name, is, rest) => (!ASSIGNED_NAME.test(name) || onlyReferences(rest) ? all : name + is + MASK));
  return out;
}

// every string value in the tree: where it is, and how it reads with secrets hidden
function strings(tree) {
  const found = [], maps = []; // a list: a name written twice has two values to hide
  const walk = (node, at, secret, previous) => {
    if (!node) return;
    if (node.type === 'string') found.push([JSON.stringify(at), { node, shown: hidden(node.value, secret, previous) }]);
    if (node.type === 'array') node.children.forEach((c, i) => walk(c, [...at, i], secret, node.children[i - 1]?.type === 'string' ? node.children[i - 1].value : ''));
    if (node.type !== 'object') return;
    for (const { children: [name, value] = [] } of node.children) {
      if (!value) continue;
      const map = SECRET_MAPS.test(name.value) && value.type === 'object';
      if (map) maps.push(value);
      walk(value, [...at, name.value], secret || map || (!NAMED.test(at.join('.')) && SECRET_NAME.test(name.value)));
    }
  };
  walk(tree, [], false);
  return { found, maps };
}

function tokens(text) {
  const scanner = createScanner(text), found = [];
  for (let kind; (kind = scanner.scan()) !== 17 /* EOF */;) {
    if (kind === 14 || kind === 15) continue; // line breaks and spaces
    const offset = scanner.getTokenOffset(), length = scanner.getTokenLength();
    found.push({ kind, offset, length, line: kind === 12, text: text.slice(offset, offset + length) });
  }
  return found;
}
const comments = (text) => tokens(text).filter((t) => t.kind === 12 || t.kind === 13);
// a comment that may hold a key is hidden whole, under a name by which it is found again
const stand = (c) => { const id = `${MASK}hidden:${crypto.createHash('sha256').update(c.text).digest('hex').slice(0, 12)}`; return c.line ? `//${id}` : `/*${id}*/`; };

const splice = (text, changes) => [...changes].sort((a, b) => b.offset - a.offset).reduce((t, c) => t.slice(0, c.offset) + c.with + t.slice(c.offset + c.length), text);
const read = (text) => { const errors = []; const tree = parseTree(text, errors, PARSE); return { tree, errors }; };
const lineAt = (text, offset) => text.slice(0, offset).split('\n').length;

export function mask(text) {
  const { tree, errors } = read(text);
  const changes = [], real = [];
  let maps = [];
  // in a broken file nothing says which value is which: everything that is not plainly a property name is hidden
  const broken = errors.length > 0;
  if (broken) {
    tokens(text).forEach((t, i, all) => {
      if (t.kind === 10 && all[i + 1]?.kind !== 6 /* : */) changes.push({ offset: t.offset, length: t.length, with: JSON.stringify(MASK) });
      if (t.kind === 11 || t.kind === 16) changes.push({ offset: t.offset, length: t.length, with: MASK });
    });
  } else {
    const all = strings(tree);
    maps = all.maps;
    for (const [, { node, shown }] of all.found) {
      if (shown === node.value) continue;
      real.push(node.value);
      changes.push({ offset: node.offset, length: node.length, with: JSON.stringify(shown) });
    }
  }
  for (const c of comments(text)) {
    const risky = broken || KEYLIKE.test(c.text) || /:\/\/[^\s/]*@/.test(c.text) || /(key|token|secret|passw|auth|cookie|credential)[\w-]{0,80}["']?\s{0,80}[:=]/i.test(c.text)
      || maps.some((m) => c.offset > m.offset && c.offset < m.offset + m.length) || real.some((v) => v.length >= 6 && c.text.includes(v));
    if (risky) changes.push({ offset: c.offset, length: c.length, with: stand(c) });
  }
  return splice(text, changes);
}

// puts the stored secrets back where the new text still has their masks
function unmask(text, current) {
  const stored = new Map(comments(current).map((c) => [stand(c), c.text]));
  const back = comments(text).filter((c) => c.text.includes(MASK)).map((c) => {
    if (!stored.has(c.text)) throw fail(400, `Line ${lineAt(text, c.offset)}: that hidden comment is not in the file any more. Remove it.`);
    return { offset: c.offset, length: c.length, with: stored.get(c.text) };
  });
  const before = read(current), broken = before.errors.length > 0; // shown as all hidden, so compared as that
  const was = new Map(strings(before.tree).found.map(([at, s]) => [at, broken ? { ...s, shown: MASK } : s])), now = strings(read(text).tree).found;
  const put = [];
  for (const [at, { node }] of now) {
    if (!node.value.includes(MASK)) continue;
    const old = was.get(at);
    if (!old || old.shown !== node.value) throw refusedMask(text, node, at);
    put.push({ at, written: node.value, offset: node.offset, length: node.length, with: current.slice(old.node.offset, old.node.offset + old.node.length) });
  }
  const result = splice(text, [...back, ...put]);
  // what was hidden must still be hidden where it now is, or the next read would show it
  const after = new Map(strings(read(result).tree).found);
  for (const p of put) if (after.get(p.at)?.shown !== p.written) throw refusedMask(text, p, p.at);
  return result;
}
const refusedMask = (text, node, at) => fail(400, `Line ${lineAt(text, node.offset)}: ${JSON.parse(at).join('.')} is hidden, and there is no stored value for it here. Type the value again.`);

// ---- checking ----
// a union says only "invalid input": the branch that got furthest says what is wrong
function deepest(issue) {
  if (issue.code !== 'invalid_union' || !issue.errors?.length) return issue;
  const inner = issue.errors.flat().map((i) => deepest({ ...i, path: [...issue.path, ...i.path] }));
  const score = (i) => i.path.length * 2 + (i.code === 'invalid_type' ? 0 : 1);
  return inner.sort((a, b) => score(b) - score(a))[0] || issue;
}

// every mistake as "Line N: …", in the order of the file
function problems(text) {
  const { tree, errors } = read(text);
  if (errors.length) {
    const lines = new Map(); // one a line: what follows a first mistake is mostly its echo
    for (const e of errors) if (!lines.has(lineAt(text, e.offset))) lines.set(lineAt(text, e.offset), printParseErrorCode(e.error).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase());
    return [...lines].slice(0, 10).map(([line, what]) => `Line ${line}: the text is not valid JSONC (${what}).`);
  }
  const result = checker.safeParse(parse(text, [], PARSE));
  if (result.success) return [];
  const found = result.error.issues.map(deepest).flatMap((issue) => (issue.code === 'unrecognized_keys'
    ? issue.keys.map((k) => ({ at: [...issue.path, k], what: 'OpenCode has no setting of this name' }))
    : [{ at: issue.path, what: issue.message }]));
  return found.map(({ at, what }) => {
    let node;
    for (let n = at.length; tree && !node && n >= 0; n--) node = findNodeAtLocation(tree, at.slice(0, n));
    return { line: lineAt(text, node?.offset || 0), what: `${at.join('.') || 'the file'}: ${what}.` };
  }).sort((a, b) => a.line - b.line).slice(0, 20).map((p) => `Line ${p.line}: ${p.what}`);
}
const problem = (text) => problems(text)[0] || '';

// ---- the top-level settings, for the editor's list, each with a value to start from ----
const resolve = (s) => { while (s?.$ref?.startsWith('#/$defs/')) s = { ...s, $ref: undefined, ...SCHEMA.$defs[s.$ref.slice(8)] }; return s; };
function starter(schema) {
  const s = resolve(schema);
  if (s.anyOf) return starter(s.anyOf[0]);
  if (s.enum) return s.enum[0];
  if (s.type === 'boolean') return true;
  if (s.type === 'integer' || s.type === 'number') return s.minimum ?? (s.exclusiveMinimum ?? 0) + 1;
  if (s.type === 'array') return [];
  if (s.type === 'object') return Object.fromEntries((s.required || []).map((k) => [k, starter(s.properties[k])]));
  return '';
}
// where an empty string or the first choice would be refused, or mean something unwanted
const STARTERS = { $schema: 'https://opencode.ai/config.json', model: 'provider/model', small_model: 'provider/model', default_agent: 'build' };
const SETTINGS = Object.entries(SCHEMA.properties).map(([name, s]) => ({ name, description: s.description || resolve(s).description || '', old: !!s.deprecated }))
  .sort((a, b) => a.old - b.old);
// read once when OpenCode starts, or (a local plugin's own code) not watched
const AT_START = ['plugins', 'plugin', 'server', 'logLevel'];

// old V1 fields that are still allowed
function deprecated(value, schema = SCHEMA, at = [], found = []) {
  while (schema?.$ref?.startsWith('#/$defs/')) schema = SCHEMA.$defs[schema.$ref.slice(8)];
  if (!schema) return found;
  if (schema.deprecated) { found.push(`${at.join('.')} is an old setting. It still works, for now.`); return found; }
  const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  if (schema.anyOf) return deprecated(value, schema.anyOf.find((s) => !s.type || s.type === kind), at, found);
  if (kind === 'object') for (const [k, v] of Object.entries(value)) deprecated(v, schema.properties?.[k] || schema.additionalProperties, [...at, k], found);
  return found;
}

// the library's own removal takes the comments above with it; a comma left at the end is valid JSONC
function without(text, at) {
  const found = findNodeAtLocation(read(text).tree, at);
  if (!found) return text;
  const node = found.parent.type === 'property' ? found.parent : found;
  const end = node.offset + node.length;
  const next = tokens(text).find((t) => t.offset >= end && t.kind !== 12 && t.kind !== 13);
  const cuts = [{ offset: node.offset, length: node.length, with: '' }, ...(next?.kind === 5 /* , */ ? [{ offset: next.offset, length: 1, with: '' }] : [])];
  const out = splice(text, cuts);
  const from = out.lastIndexOf('\n', node.offset - 1) + 1, to = out.indexOf('\n', node.offset);
  return to >= 0 && !out.slice(from, to).trim() ? out.slice(0, from) + out.slice(to + 1) : out;
}

// ---- files ----
const NAMES = ['opencode.jsonc', 'opencode.json']; // the first is the one OpenCode prefers
const there = (file) => { try { fs.lstatSync(file); return true; } catch { return false; } };
const real = (file) => {
  try { return fs.realpathSync(file); }
  catch { try { return path.resolve(path.dirname(file), fs.readlinkSync(file)); } catch { return file; } } // a link to a file not yet written
};
const contents = (file) => { try { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { if (e.code === 'ENOENT') return null; throw fail(500, `${file} cannot be read (${e.code}).`); } };
const MOST = 1 << 20; // of a config file
// a project's file may be a link, as long as it stays in the project; only a plain file of a sensible size is read
function guarded(scope, file) {
  const target = real(file);
  const found = fs.statSync(target, { throwIfNoEntry: false });
  if (!found) return null;
  if (scope && !inside(String(scope), target)) throw fail(409, `${file} is a link to a file outside the project. Edit it where it points.`);
  if (!found.isFile() || found.size > MOST) throw fail(409, `${file} is not a plain file of at most 1 MB, so it is not read.`);
  return contents(target);
}
const formatting = (text) => ({ formattingOptions: { insertSpaces: !/^\t/m.test(text), tabSize: 2, eol: text.includes('\r\n') ? '\r\n' : '\n' } });
const values = (text) => (text?.trim() && !read(text).errors.length ? parse(text, [], PARSE) : {});
const revisionOf = (text) => (text === null ? 'new' : crypto.createHash('sha256').update(text).digest('hex'));

export function createOpencodeConfig({ home = os.homedir(), env = process.env, backups = path.join(home, '.local/share/homebot/opencode-config-backups') } = {}) {
  const global = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');
  // scope: '' for all projects, or a project's folder; `folders` are the ones the user works in
  function locate(scope, folders) {
    let places;
    if (!scope) places = NAMES.map((n) => path.join(global, n));
    else {
      const dir = path.resolve(String(scope));
      if (!folders.some((f) => path.resolve(f) === dir)) throw fail(404, 'No project or chat uses that folder.');
      places = [...NAMES.map((n) => path.join(dir, '.opencode', n)), ...NAMES.map((n) => path.join(dir, n))];
    }
    // a new file goes at the top of the project, as .jsonc
    return { file: places.find(there) || places[scope ? 2 : 0], places };
  }

  // the other config files OpenCode reads there: beside this one, above the project, for all projects, and the machine's
  function others(scope, file, places) {
    const found = [...places];
    if (scope) {
      for (let dir = path.dirname(path.resolve(String(scope))); ; dir = path.dirname(dir)) {
        found.push(...['', '.opencode'].flatMap((sub) => NAMES.map((n) => path.join(dir, sub, n))));
        if (dir === path.dirname(dir)) break;
      }
      found.push(...NAMES.map((n) => path.join(global, n)));
    }
    found.push(...NAMES.map((n) => path.join('/etc/opencode', n)));
    return [...new Set(found)].filter((f) => f !== file && there(f));
  }

  // one step back, kept out of the project, where it could be committed with its keys
  const backupOf = (target) => path.join(backups, `${crypto.createHash('sha256').update(target).digest('hex').slice(0, 16)}-${path.basename(target)}`);
  // only while the file is still what was last saved here, so a change made elsewhere is not undone with it
  const undoable = (target, text) => text !== null && there(backupOf(target)) && contents(`${backupOf(target)}.saved`) === revisionOf(text);

  function show(scope, folders = []) {
    const { file, places } = locate(scope, folders);
    const text = guarded(scope, file);
    const wrong = text === null ? '' : problem(text);
    return { file, others: others(scope, file, places), exists: text !== null, text: text === null ? '' : mask(text), revision: revisionOf(text), undo: undoable(real(file), text),
      problem: wrong, warnings: text === null || wrong ? [] : deprecated(parse(text, [], PARSE)) };
  }

  // no await from reading to renaming, so two saves cannot cross
  function write(file, text, current, scope) {
    const target = real(file);
    if (scope && !inside(String(scope), target)) throw fail(409, `${file} is a link to a file outside the project. Edit it where it points.`);
    const wrong = problem(text);
    if (wrong) throw fail(400, wrong);
    fs.mkdirSync(backups, { recursive: true, mode: 0o700 });
    if (current !== null) replace(backupOf(target), current);
    else fs.rmSync(backupOf(target), { force: true });
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    replace(target, text);
    replace(`${backupOf(target)}.saved`, revisionOf(text));
  }
  function replace(file, text) {
    const temp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temp, text, { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, file);
    } catch (e) {
      fs.rmSync(temp, { force: true });
      throw fail(500, `${file} could not be written (${e.code}).`);
    }
  }

  // the file as it is, if it is still the one that was shown
  function opened(scope, revision, folders) {
    const { file } = locate(scope, folders);
    const current = guarded(scope, file);
    if (revision !== revisionOf(current)) throw fail(409, `${file} changed since it was opened. Open it again.`);
    return { file, current };
  }
  // what a save answers: the file again, and which changed settings may wait for a restart
  function saved(scope, folders, before, after) {
    const old = values(before), now = values(after);
    return { ...show(scope, folders), restart: AT_START.filter((k) => JSON.stringify(old[k]) !== JSON.stringify(now[k])) };
  }

  return {
    global, // the folder of the all-projects config and Markdown files
    settings: SETTINGS,
    read: show,
    save(scope, text, revision, folders = []) {
      if (typeof text !== 'string') throw fail(400, 'Bad request.');
      const { file, current } = opened(scope, revision, folders);
      const next = unmask(text, current || '');
      write(file, next, current, scope);
      return saved(scope, folders, current, next);
    },
    undo(scope, revision, folders = []) {
      const { file, current } = opened(scope, revision, folders);
      if (!undoable(real(file), current)) throw fail(409, 'There is nothing to undo: nothing was saved here, or the file was changed elsewhere since.');
      const before = contents(backupOf(real(file))); // kept by this service, not the project
      write(file, before, current, scope);
      return saved(scope, folders, current, before);
    },
    // what would be wrong with saving this text; nothing is written
    check(scope, text, folders = []) {
      if (typeof text !== 'string') throw fail(400, 'Bad request.');
      const current = guarded(scope, locate(scope, folders).file);
      let whole = text;
      if (!read(text).errors.length) try { whole = unmask(text, current || ''); } catch (e) { return { problems: [e.message], revision: revisionOf(current) }; }
      return { problems: problems(whole), revision: revisionOf(current) };
    },
    // the text with this setting in it, and where it is; one that is there is left as it is
    add(scope, text, key, folders = []) {
      locate(scope, folders);
      if (typeof text !== 'string') throw fail(400, 'Bad request.');
      if (!Object.hasOwn(SCHEMA.properties, key)) throw fail(400, 'OpenCode has no setting of this name.');
      const where = (t) => { const { tree } = read(t); return tree && findNodeAtLocation(tree, [key])?.parent.offset; };
      if (where(text) !== undefined) return { text, at: where(text) };
      const base = text.trim() ? text : '{}\n';
      if (read(base).errors.length) throw fail(409, 'Fix the mistakes in the text first.');
      const made = applyEdits(base, modify(base, [key], Object.hasOwn(STARTERS, key) ? STARTERS[key] : starter(SCHEMA.properties[key]), formatting(base)));
      return { text: made, at: where(made) };
    },
    // what the files say, secrets included: for this service's own use, never for an answer
    values(scope, folders = []) {
      return values(guarded(scope, locate(scope, folders).file));
    },
    // settings, for the forms: [path, value] pairs written together; no value removes one
    editMany(scope, changes, folders = []) {
      const fits = ([at]) => Array.isArray(at) && at.length && at.every((p) => typeof p === 'string' || Number.isInteger(p));
      if (!changes.every(fits)) throw fail(400, 'Bad request.');
      const { file } = locate(scope, folders);
      const current = guarded(scope, file);
      let text = current?.trim() ? current : '{}\n';
      if (read(text).errors.length) throw fail(409, `${file} is broken, so it was not changed. ${problem(text)}`);
      for (const [at, value] of changes) {
        try { text = value === undefined ? without(text, at) : applyEdits(text, modify(text, at, value, formatting(text))); }
        catch { throw fail(400, `${at.join('.')} cannot be set in this file.`); }
      }
      write(file, unmask(text, current || ''), current, scope);
      return show(scope, folders);
    },
    edit(scope, at, value, folders = []) { return this.editMany(scope, [[at, value]], folders); },
  };
}
