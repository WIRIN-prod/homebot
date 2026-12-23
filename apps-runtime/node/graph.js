// The JavaScript half of python/graph.py: reads an app's .js files, without running them, into the same trees of calls.
// Prints {"functions", "routes", "errors"}: node graph.js <folder>.
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { parse } from 'acorn';

const folder = process.argv[2];
const functions = {}, routes = [], errors = [], modules = new Map();
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const EACH = ['map', 'forEach', 'filter', 'flatMap', 'reduce', 'reduceRight', 'some', 'every', 'find', 'findIndex', 'sort'];
const isFunction = (n) => n?.type === 'ArrowFunctionExpression' || n?.type === 'FunctionExpression' || n?.type === 'FunctionDeclaration';
const children = (node) => Object.values(node).flat().filter((v) => v && typeof v.type === 'string');

// names a pattern binds: x, {a, b: c}, [d, ...e]
function bound(pattern) {
  if (!pattern) return [];
  if (pattern.type === 'Identifier') return [pattern.name];
  if (pattern.type === 'AssignmentPattern') return bound(pattern.left);
  if (pattern.type === 'RestElement') return bound(pattern.argument);
  if (pattern.type === 'Property') return bound(pattern.value);
  return children(pattern).flatMap(bound);
}

function literal(node) {
  if (node.type === 'Literal' && !node.regex && !node.bigint) return { value: node.value };
  if (node.type === 'TemplateLiteral' && !node.expressions.length) return { value: node.quasis[0].value.cooked };
  if (node.type === 'UnaryExpression' && node.operator === '-') { const a = literal(node.argument); return a && typeof a.value === 'number' ? { value: -a.value } : null; }
  if (node.type === 'ArrayExpression') { const all = node.elements.map((e) => e && literal(e)); return all.every(Boolean) ? { value: all.map((a) => a.value) } : null; }
  if (node.type === 'ObjectExpression') {
    const all = node.properties.map((p) => p.type === 'Property' && !p.computed && p.kind === 'init' && literal(p.value));
    return all.every(Boolean) ? { value: Object.fromEntries(node.properties.map((p, i) => [p.key.name ?? p.key.value, all[i].value])) } : null;
  }
  return null;
}
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'list' : typeof v);

class Module {
  constructor(file) {
    this.file = file;
    this.source = readFileSync(join(folder, file), 'utf8');
    this.comments = [];
    this.tree = parse(this.source, { ecmaVersion: 'latest', sourceType: 'module', locations: true, onComment: this.comments, allowHashBang: true });
    this.defs = new Map(); // name: key
    this.imports = new Map(); // name: [module, exported name]
    this.spaces = new Map(); // name: module, for import * as x
    this.exports = new Map(); // exported name: local name, or [module, name]
    this.stars = [];
    this.homebot = new Map(); // local name: its name in 'homebot'
    this.uses = new Map(); // imported name: what using it says about a step
  }

  from(source) {
    if (!source.startsWith('.')) return null;
    const at = posix.join(posix.dirname(this.file), source);
    return [at, `${at}.js`, `${at}.mjs`, `${at}/index.js`].find((f) => modules.has(f)) ?? null;
  }

  scan() {
    for (const node of this.tree.body) {
      const source = node.source?.value;
      const module = source === undefined ? null : this.from(source);
      if (node.type === 'ImportDeclaration') {
        for (const s of node.specifiers) {
          const name = s.local.name, imported = s.type === 'ImportDefaultSpecifier' ? 'default' : s.imported?.name ?? s.imported?.value;
          if (source === 'homebot') this.homebot.set(name, imported);
          else if (module && s.type === 'ImportNamespaceSpecifier') this.spaces.set(name, module);
          else if (module) this.imports.set(name, [module, imported]);
          else if (/^(node:)?(fs|fs\/promises|sqlite)$/.test(source)) this.uses.set(name, 'data');
          else if (/^(node:)?(https?|axios|got|undici|node-fetch)$/.test(source)) this.uses.set(name, 'web');
        }
      } else if (node.type === 'ExportNamedDeclaration') {
        const d = node.declaration;
        for (const name of d?.declarations?.flatMap((v) => bound(v.id)) ?? (d ? [d.id.name] : [])) this.exports.set(name, name);
        for (const s of node.specifiers) this.exports.set(s.exported.name ?? s.exported.value, module ? [module, s.local.name] : s.local.name);
      } else if (node.type === 'ExportDefaultDeclaration') {
        this.exports.set('default', node.declaration.id?.name ?? node.declaration.name ?? 'default');
      } else if (node.type === 'ExportAllDeclaration' && module) this.stars.push(module);
    }
  }

  exported(name, seen = new Set()) {
    if (seen.has(`${this.file}:${name}`)) return null;
    seen.add(`${this.file}:${name}`);
    const to = this.exports.get(name);
    if (Array.isArray(to)) return modules.get(to[0]).exported(to[1], seen);
    if (to) return this.resolve(to, seen);
    for (const star of this.stars) { const key = modules.get(star).exported(name, seen); if (key) return key; }
    return null;
  }

  resolve(name, seen) {
    if (this.defs.has(name)) return this.defs.get(name);
    const to = this.imports.get(name);
    return to ? modules.get(to[0]).exported(to[1], seen) : null;
  }

  // the comment lines right above a statement
  comment(node) {
    const out = [];
    let line = node.loc.start.line;
    for (const c of [...this.comments].reverse()) {
      if (c.loc.end.line !== line - 1 || this.source.slice(this.source.lastIndexOf('\n', c.start) + 1, c.start).trim()) continue;
      out.unshift(c.value.replace(/^\s*\*/gm, ''));
      line = c.loc.start.line;
    }
    return out.join(' ').replace(/\s+/g, ' ').trim();
  }

  text(node, n = 60) {
    const s = this.source.slice(node.start, node.end).replace(/\s+/g, ' ');
    return s.length > n ? `${s.slice(0, n - 1)}…` : s;
  }
}

// One function's (or the module's) code, as items. `scope` maps a local name to a function's key, or null.
class Body {
  constructor(module, scope = new Map()) {
    Object.assign(this, { m: module, scope, uses: new Set(), secrets: new Set() });
  }

  at(node) { return `${this.m.file} line ${node.loc.start.line}`; }
  error(node, message) { return [{ error: `${this.at(node)}: ${message}` }]; }
  many(nodes) { return nodes.flatMap((n) => (n ? this.visit(n) : [])); }
  homebot(node) { return node?.type === 'Identifier' && !this.scope.has(node.name) ? this.m.homebot.get(node.name) : undefined; }

  key(node) {
    if (node.type === 'Identifier') return this.scope.has(node.name) ? this.scope.get(node.name) : this.m.resolve(node.name);
    if (node.type === 'MemberExpression' && !node.computed && node.object.type === 'Identifier' && !this.scope.has(node.object.name)) {
      const space = this.m.spaces.get(node.object.name);
      if (space) return modules.get(space).exported(node.property.name);
    }
    return null;
  }

  visit(node) {
    if (this[node.type]) return this[node.type](node);
    return this.many(children(node));
  }

  // a callback: walked where it appears, with its parameters hiding outer names
  callback(node) {
    const scope = new Map([...this.scope, ...node.params.flatMap(bound).map((n) => [n, null])]);
    const inner = new Body(this.m, scope);
    Object.assign(inner, { uses: this.uses, secrets: this.secrets });
    inner.declare(node.body);
    return [{ inline: inner.visit(node.body) }];
  }

  ArrowFunctionExpression(node) { return this.callback(node); }
  FunctionExpression(node) { return this.callback(node); }
  FunctionDeclaration() { return []; } // defined, not run

  // what this function's own statements bind, nested functions included (they are defined here, and run when called)
  declare(body) {
    const stack = [body];
    while (stack.length) {
      const n = stack.pop();
      if (n.type === 'FunctionDeclaration') this.nested(n.id.name, n);
      else if (n.type === 'VariableDeclarator' && isFunction(n.init) && n.id.type === 'Identifier') this.nested(n.id.name, n.init);
      else if (!isFunction(n)) {
        if (n.type === 'VariableDeclarator') for (const name of bound(n.id)) this.scope.set(name, null);
        stack.push(...children(n));
      }
    }
  }

  nested(name, node) {
    const key = `${this.m.file}:${name}@${node.start}`;
    this.scope.set(name, key);
    define(this.m, key, name, node, node, this.scope);
  }

  VariableDeclarator(node) {
    if (isFunction(node.init) && this.scope.get(node.id.name)) return [];
    return this.many([node.id.type === 'Identifier' ? null : node.id, node.init]);
  }

  // the names in a pattern are not uses of them
  ObjectPattern() { return []; }
  ArrayPattern() { return []; }
  ImportDeclaration() { return []; }
  ExportAllDeclaration() { return []; }
  ExportDefaultDeclaration(node) { return node.declaration.type === 'Identifier' ? [] : this.visit(node.declaration); }
  ExportNamedDeclaration(node) { return node.declaration ? this.visit(node.declaration) : []; }
  Property(node) { return this.many([node.computed ? node.key : null, node.value]); }

  // methods are not followed, so an object or a class that calls steps is refused
  held(nodes) {
    const found = [];
    const walk = (items) => {
      for (const item of items) {
        if (item.c || item.ref) found.push({ ref: item.c ?? item.ref, at: item.at });
        for (const v of Object.values(item)) if (Array.isArray(v)) walk(v.flat());
      }
    };
    walk(this.many(nodes));
    return found;
  }

  ObjectExpression(node) {
    const [methods, rest] = [node.properties.filter((p) => isFunction(p.value)), node.properties.filter((p) => !isFunction(p.value))];
    return [...this.many(rest), ...this.held(methods.map((p) => p.value))];
  }

  ClassBody(node) { return this.held(node.body.map((m) => m.value)); }

  Identifier(node) {
    const own = this.homebot(node);
    if (own === 'dataDir') this.uses.add('data');
    if (!this.scope.has(node.name) && this.m.uses.has(node.name)) this.uses.add(this.m.uses.get(node.name));
    const key = this.key(node);
    return key ? [{ ref: key, at: this.at(node) }] : [];
  }

  MemberExpression(node) {
    const key = this.key(node);
    if (key) return [{ ref: key, at: this.at(node) }];
    if (!node.computed && node.property.name === 'name' && this.key(node.object)) return [];
    return this.many([node.object, node.computed ? node.property : null]);
  }

  CallExpression(node) {
    const { callee, arguments: args } = node;
    const member = callee.type === 'MemberExpression' && !callee.computed ? callee.property.name : null;
    const own = this.homebot(callee);
    const key = this.key(callee);
    if (key) return [...this.many(args), { c: key, at: this.at(node) }];
    if (member && METHODS.includes(member) && this.homebot(callee.object) === 'app') return this.route(member, node);
    if (own === 'step') return this.error(node, 'define each step at the top level of a file, like const summarise = step(\'summarise\', (rows) => …).');
    if (own === 'start') {
      const flow = args[0] && literal(args[0]);
      if (typeof flow?.value !== 'string') return this.error(node, 'start() takes the flow’s name as a string, like start(\'report\'). Choose between flows with if.');
      return [...this.many(args.slice(1)), { start: flow.value }];
    }
    if (own === 'ask') this.uses.add('claude');
    if (own === 'notify') this.uses.add('notification');
    if (own === 'secret' && args[0] && typeof literal(args[0])?.value === 'string') this.secrets.add(literal(args[0]).value);
    if (callee.type === 'Identifier' && callee.name === 'fetch' && !this.scope.has('fetch')) this.uses.add('web');
    if (callee.type === 'Identifier' && callee.name === 'eval'
      || callee.type === 'MemberExpression' && callee.computed && this.m.spaces.has(callee.object.name)) {
      return this.error(node, 'a function looked up by name cannot be read. Call each step by its own name, and choose between them with if.');
    }
    if (member && callee.object.name === 'Promise' && ['all', 'allSettled', 'race', 'any'].includes(member) && args[0]?.type === 'ArrayExpression') {
      return [{ par: args[0].elements.filter(Boolean).map((e) => this.visit(e)) }];
    }
    if (member && EACH.includes(member) && args.some(isFunction)) {
      return [...this.visit(callee.object), ...this.many(args.filter((a) => !isFunction(a))), { loop: this.many(args.filter(isFunction)) }];
    }
    return [...this.visit(callee), ...this.many(args)];
  }

  NewExpression(node) {
    if (node.callee.name === 'DatabaseSync') this.uses.add('data');
    return this.many([node.callee, ...node.arguments]);
  }

  route(method, node) {
    const [path, handler] = node.arguments;
    const at = path && literal(path);
    if (typeof at?.value !== 'string') return this.error(node, 'write the path as a string, like app.get(\'/api/items\', …).');
    let fn = handler && !isFunction(handler) ? this.key(handler) : null;
    if (isFunction(handler)) {
      fn = `${this.m.file}:route@${node.start}`;
      define(this.m, fn, '', handler, node, this.scope);
    }
    if (!fn) return this.error(node, 'give the route its function there, like app.get(\'/api/items\', () => listItems()).');
    routes.push({ method: method.toUpperCase(), path: at.value, fn });
    return [];
  }

  branch(test, label, then, other) {
    return [...this.visit(test), { if: label, then, else: other }];
  }
  IfStatement(node) { return this.branch(node.test, this.m.text(node.test), this.many([node.consequent]), this.many([node.alternate])); }
  ConditionalExpression(node) { return this.IfStatement(node); }
  LogicalExpression(node) {
    const test = this.m.text(node.left);
    const label = { '&&': test, '||': `!(${test})`, '??': `${test} is empty` }[node.operator];
    return this.branch(node.left, label, this.visit(node.right), []);
  }
  SwitchStatement(node) {
    let other = this.many(node.cases.find((c) => !c.test)?.consequent ?? []);
    const cases = [];
    let tests = [];
    for (const c of node.cases) {
      if (!c.test) continue;
      tests.push(`${this.m.text(node.discriminant, 30)} === ${this.m.text(c.test, 30)}`);
      if (c.consequent.length) { cases.push([tests.join(' or '), this.many(c.consequent)]); tests = []; }
    }
    for (const [label, then] of cases.reverse()) other = [{ if: label, then, else: other }];
    return [...this.visit(node.discriminant), ...other];
  }

  ForStatement(node) { return [...this.many([node.init]), { loop: this.many([node.test, node.body, node.update]) }]; }
  ForOfStatement(node) { return [...this.visit(node.right), { loop: this.visit(node.body) }]; }
  ForInStatement(node) { return this.ForOfStatement(node); }
  WhileStatement(node) { return [{ loop: this.many([node.test, node.body]) }]; }
  DoWhileStatement(node) { return [{ loop: this.many([node.body, node.test]) }]; }
  TryStatement(node) {
    return [{ try: this.visit(node.block), catch: node.handler ? [this.visit(node.handler.body)] : [], finally: this.many([node.finalizer]) }];
  }
  ReturnStatement(node) { return [...this.many([node.argument]), { ret: true }]; }
  ThrowStatement(node) { return [...this.many([node.argument]), { raise: true }]; }
}

// keeps a function under its key: `node` is its code, `at` the statement that carries its comment and lines
function define(module, key, name, node, at, outer = new Map(), kind = 'plain', settings = []) {
  const scope = new Map([...outer, ...node.params.flatMap(bound).map((n) => [n, null])]);
  const body = new Body(module, scope);
  body.declare(node.body);
  const items = body.visit(node.body);
  functions[key] = {
    name, kind, settings, file: module.file, lines: [at.loc.start.line, at.loc.end.line], description: module.comment(at),
    body: items, uses: [...body.uses].sort(), secrets: [...body.secrets].sort(),
  };
}

// const x = step('name', fn, { settings: {...} })
function defineStep(module, key, call, statement) {
  const [first, fn, options] = call.arguments;
  const name = first && literal(first)?.value;
  const where = `${module.file} line ${call.loc.start.line}`;
  if (typeof name !== 'string') return errors.push(`${where}: give the step its name as a string, like step('summarise', …).`);
  const given = options?.type === 'ObjectExpression' ? options.properties.find((p) => p.key?.name === 'settings')?.value : options;
  const settings = given && literal(given);
  if (given && typeOf(settings?.value) !== 'object') errors.push(`${where}: write the settings of "${name}" as values, like { settings: { limit: 10 } }.`);
  const list = Object.entries(settings?.value ?? {}).map(([k, v]) => ({ name: k, type: typeOf(v), default: v }));
  if (isFunction(fn)) return define(module, key, name, fn, statement, new Map(), 'step', list);
  const body = new Body(module);
  const used = fn && body.key(fn);
  if (!used) return errors.push(`${where}: give "${name}" its function in the step() call.`);
  functions[key] = {
    name, kind: 'step', settings: list, file: module.file, lines: [statement.loc.start.line, statement.loc.end.line],
    description: module.comment(statement), body: [{ c: used }], uses: [], secrets: [],
  };
}

const files = readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && /\.m?js$/.test(f.name))
  .map((f) => relative(folder, join(f.parentPath, f.name)).split(sep).join('/'))
  .filter((f) => !f.split('/').some((p, i, all) => p.startsWith('.') || (i < all.length - 1 && ['node_modules', 'ui', 'packages'].includes(p))))
  .sort();
for (const file of files) {
  try { modules.set(file, new Module(file)); } catch (e) { errors.push(`${file}: ${e.message}`); }
}

// every top-level function's key first, so a call to one defined later, or in another file, is known
const later = [];
for (const module of modules.values()) {
  module.scan();
  module.rest = [];
  for (const statement of module.tree.body) {
    const d = statement.type.startsWith('Export') && statement.declaration ? statement.declaration : statement;
    const add = (name, make) => {
      const key = `${module.file}:${name}`;
      module.defs.set(name, key);
      later.push(() => make(key, name));
    };
    if (d.type === 'FunctionDeclaration') add(d.id?.name ?? 'default', (key, name) => define(module, key, name, d, statement));
    else if (d.type === 'VariableDeclaration') {
      for (const v of d.declarations) {
        if (isFunction(v.init)) add(v.id.name, (key, name) => define(module, key, name, v.init, statement));
        else if (v.init?.type === 'CallExpression' && module.homebot.get(v.init.callee.name) === 'step') add(v.id.name, (key) => defineStep(module, key, v.init, statement));
        else module.rest.push(v);
      }
    } else module.rest.push(statement);
  }
}
for (const make of later) make();
for (const module of modules.values()) {
  const body = new Body(module);
  functions[`${module.file}:`] = { name: '', kind: 'top', file: module.file, body: body.many(module.rest), uses: [], secrets: [] };
}

console.log(JSON.stringify({ functions, routes, errors }));
