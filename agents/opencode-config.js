// OpenCode's config files: the one place Homebot reads and changes them. Providers, forms and the editor all come here.
// Secrets never leave: they are read as MASK, and a MASK that comes back is replaced by what the file holds at that place.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyEdits, createScanner, findNodeAtLocation, modify, parse, parseTree, printParseErrorCode } from 'jsonc-parser';
import { z } from 'zod';
import { fail } from './check.js';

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
const KEYLIKE = /\b(?:sk|pk|rk|gsk|xai|ghp|gho|github_pat)[-_][\w-]*?[A-Za-z0-9]{16,}|\bAIza[\w-]{20,}|\bBearer\s+[\w.=-]{8,}/;
const URL_USER = /^([a-z][\w+.-]*:\/\/)[^/?#\s]*@/i;
const URL_QUERY = /([?&#;][^=&#\s]*(?:key|token|secret|passw|auth|sig|credential)[^=&#\s]*=)[^&#\s]+/gi;
const FLAG = /^-.*(key|token|secret|passw|auth|header|cookie|credential)/i;
const ASSIGNED = /^([\w-]*(?:authorization|key|token|secret|passw|cookie)[\w-]*\s*[:=]\s*)(.+)$/i;
// under these the property names are the user's own, so a provider called "key-gateway" is not a secret
const NAMED = /^(providers?|mcp|mcp\.servers|agents?|commands?|.*\.models)$/;
const onlyReferences = (v) => /^\s*(bearer|basic|token)?\s*$/i.test(v.replace(/\{(env|file):[^}]*\}/g, ''));

export function hidden(value, secret, previous) {
  if (!value || onlyReferences(value)) return value;
  if (secret || KEYLIKE.test(value) || (previous !== undefined && FLAG.test(previous) && !previous.includes('='))) return MASK;
  let out = value.replace(URL_USER, `$1${MASK}@`).replace(URL_QUERY, `$1${MASK}`);
  if (previous !== undefined) out = out.replace(ASSIGNED, (all, name, rest) => (onlyReferences(rest) ? all : name + MASK));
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
    const risky = broken || KEYLIKE.test(c.text) || /:\/\/[^\s/]*@/.test(c.text) || /(key|token|secret|passw|auth|cookie|credential)[\w-]*["']?\s*[:=]/i.test(c.text)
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

function problem(text) {
  const { tree, errors } = read(text);
  if (errors.length) return `Line ${lineAt(text, errors[0].offset)}: the text is not valid JSONC (${printParseErrorCode(errors[0].error).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()}).`;
  const result = checker.safeParse(parse(text, [], PARSE));
  if (result.success) return '';
  const issue = deepest(result.error.issues[0]);
  const at = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0]] : issue.path;
  let node;
  for (let n = at.length; tree && !node && n >= 0; n--) node = findNodeAtLocation(tree, at.slice(0, n));
  const what = issue.code === 'unrecognized_keys' ? 'OpenCode has no setting of this name' : issue.message;
  return `Line ${lineAt(text, node?.offset || 0)}: ${at.join('.') || 'the file'}: ${what}.`;
}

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
    const found = places.filter(there);
    // a new file goes at the top of the project, as .jsonc
    const file = found[0] || places[scope ? 2 : 0];
    return { file, others: found.slice(1) };
  }

  function show(scope, folders = []) {
    const { file, others } = locate(scope, folders);
    const text = contents(real(file));
    const wrong = text === null ? '' : problem(text);
    return { file, others, exists: text !== null, text: text === null ? '' : mask(text), revision: revisionOf(text),
      problem: wrong, warnings: text === null || wrong ? [] : deprecated(parse(text, [], PARSE)) };
  }

  // no await from reading to renaming, so two saves cannot cross
  function write(file, text, current) {
    const target = real(file);
    const wrong = problem(text);
    if (wrong) throw fail(400, wrong);
    if (current !== null) {
      fs.mkdirSync(backups, { recursive: true, mode: 0o700 });
      // kept out of the project, where it could be committed with its keys
      replace(path.join(backups, `${crypto.createHash('sha256').update(target).digest('hex').slice(0, 16)}-${path.basename(target)}`), current);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    replace(target, text);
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

  return {
    global, // the folder of the all-projects config and Markdown files
    read: show,
    save(scope, text, revision, folders = []) {
      if (typeof text !== 'string') throw fail(400, 'Bad request.');
      const { file } = locate(scope, folders);
      const current = contents(real(file));
      if (revision !== revisionOf(current)) throw fail(409, `${file} changed since it was opened. Open it again.`);
      write(file, unmask(text, current || ''), current);
      return show(scope, folders);
    },
    // what the files say, secrets included: for this service's own use, never for an answer
    values(scope, folders = []) {
      const text = contents(real(locate(scope, folders).file));
      return text?.trim() && !read(text).errors.length ? parse(text, [], PARSE) : {};
    },
    // settings, for the forms: [path, value] pairs written together; no value removes one
    editMany(scope, changes, folders = []) {
      const fits = ([at]) => Array.isArray(at) && at.length && at.every((p) => typeof p === 'string' || Number.isInteger(p));
      if (!changes.every(fits)) throw fail(400, 'Bad request.');
      const { file } = locate(scope, folders);
      const current = contents(real(file));
      let text = current?.trim() ? current : '{}\n';
      if (read(text).errors.length) throw fail(409, `${file} is broken, so it was not changed. ${problem(text)}`);
      for (const [at, value] of changes) {
        try { text = value === undefined ? without(text, at) : applyEdits(text, modify(text, at, value, { formattingOptions: { insertSpaces: !/^\t/m.test(text), tabSize: 2, eol: text.includes('\r\n') ? '\r\n' : '\n' } })); }
        catch { throw fail(400, `${at.join('.')} cannot be set in this file.`); }
      }
      write(file, unmask(text, current || ''), current);
      return show(scope, folders);
    },
    edit(scope, at, value, folders = []) { return this.editMany(scope, [[at, value]], folders); },
  };
}
