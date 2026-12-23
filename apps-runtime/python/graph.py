"""Reads an app's code, without running it, into the graph the canvas shows. app_test runs this in the test container:
python graph.py [folder] prints {"graph": {...}} or {"errors": [...]}.

Each language has a parser that turns every function into a small tree of what it calls, in order (this file for Python,
node/graph.js for JavaScript). One walker then makes the nodes and edges, so both languages give the same graph.

A tree's items: {"c": key} a call; {"ref": key} a function named without being called; {"if": label, "then", "else"};
{"loop": items}; {"par": [items]}; {"fork": items} started and not waited for; {"try": items, "catch": [items],
"finally": items}; {"inline": items} a callback, whose returns are its own; {"ret": true}; {"raise": true}; {"start": flow} a background job; {"error": message}.
"""
import ast
import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).parent
SKIP = {"packages", "node_modules", "ui"}
METHODS = {"get", "post", "put", "patch", "delete"}
NODES, WALKED = 200, 20_000
WEB = {"requests", "httpx", "urllib", "aiohttp"}
DATA = {"sqlite3", "open", "data_dir", "shutil"}


def src(node, n=60):
    text = " ".join(ast.unparse(node).split())
    return text if len(text) <= n else text[: n - 1] + "…"


def dotted(node):
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
    return parts[::-1]


def decorator(node):
    """(last name, call or None) of one decorator."""
    call = node if isinstance(node, ast.Call) else None
    names = dotted(call.func if call else node)
    return (names[-1] if names else ""), call


def literal(node):
    try:
        return True, ast.literal_eval(node)
    except Exception:
        return False, None


def setting(arg, default):
    kinds = {bool: "boolean", int: "number", float: "number", str: "string", list: "list", tuple: "list", dict: "object"}
    ok, value = (True, None) if default is None else literal(default)
    kind = kinds.get(type(value))
    if kind is None and arg.annotation is not None:
        named = src(arg.annotation).split("[")[0]
        kind = next((v for t, v in kinds.items() if t.__name__ == named), None)
    if ok:
        try:
            json.dumps(value, allow_nan=False)
        except (TypeError, ValueError):
            value = src(default)
    return {"name": arg.arg, "type": kind or "null", "default": value if ok else src(default)}


class Module:
    def __init__(self, name, file, source):
        self.name, self.file, self.lines = name, file, source.splitlines()
        self.tree = ast.parse(source)
        self.defs, self.imports, self.aliases = {}, {}, {}  # name: key; name: (module, name); name: module

    def comment(self, node):
        first = min([node.lineno, *(d.lineno for d in node.decorator_list)]) - 1
        out = []
        while first and self.lines[first - 1].strip().startswith("#"):
            out.insert(0, self.lines[first - 1].strip().lstrip("#").strip())
            first -= 1
        return " ".join(out)


class Python:
    def __init__(self, folder, names=None):
        self.modules, self.functions, self.routes, self.errors = {}, {}, [], []
        for path in sorted(Path(folder).rglob("*.py")):
            rel = path.relative_to(folder)
            if SKIP.intersection(rel.parts[:-1]) or any(p.startswith(".") for p in rel.parts) or path.is_symlink():
                continue
            name = ".".join(rel.with_suffix("").parts).removesuffix(".__init__")
            try:
                self.modules[name] = Module(name, rel.as_posix(), path.read_text())
            except (SyntaxError, ValueError) as e:
                self.errors.append(f"{rel.as_posix()}: {e}")
        for m in self.modules.values():  # every file's names first, so a call into one read later is known
            m.defs = {n.name: f"{m.name}:{n.name}" for n in m.tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
        for m in self.modules.values():
            self.scan(m)
        for m in self.modules.values():
            top = Body(self, m, {})
            found = top.many(n for n in m.tree.body if not isinstance(n, (ast.Import, ast.ImportFrom, ast.FunctionDef, ast.AsyncFunctionDef)))
            self.functions[f"{m.name}:"] = {"name": "", "file": m.file, "kind": "top", "body": found}

    def scan(self, m):
        for node in ast.walk(m.tree):
            if isinstance(node, ast.Import):
                for a in node.names:
                    if a.name in self.modules:
                        m.aliases[a.asname or a.name] = a.name
            elif isinstance(node, ast.ImportFrom):
                base = m.name.split(".")[: -node.level] if node.level else []
                module = ".".join([*base, *([node.module] if node.module else [])])
                for a in node.names:
                    if f"{module}.{a.name}".lstrip(".") in self.modules:
                        m.aliases[a.asname or a.name] = f"{module}.{a.name}".lstrip(".")
                    elif module in self.modules:
                        m.imports[a.asname or a.name] = (module, a.name)
        # routers and their prefixes: router = APIRouter(prefix="/x")
        routers = {"app": ""}
        for node in m.tree.body:
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call) and dotted(node.value.func)[-1:] in (["APIRouter"], ["FastAPI"]):
                prefix = next((literal(k.value)[1] for k in node.value.keywords if k.arg == "prefix"), "")
                routers.update({t.id: prefix or "" for t in node.targets if isinstance(t, ast.Name)})
        for node in m.tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                self.define(m, node, routers, node.name)

    def define(self, m, node, routers, qualified, inside=False):
        key = f"{m.name}:{qualified}"
        kind, routes = "plain", []
        for d in node.decorator_list:
            name, call = decorator(d)
            if name in ("step", "task", "flow"):
                kind = name if kind != "flow" else kind
            elif call and isinstance(call.func, ast.Attribute) and name in METHODS | {"api_route"}:
                owner = dotted(call.func.value)
                if len(owner) != 1 or owner[0] not in routers:
                    continue
                path = next((k.value for k in call.keywords if k.arg == "path"), call.args[0] if call.args else None)
                ok, path = literal(path) if path is not None else (False, None)
                methods = [name]
                if name == "api_route":
                    methods = next((literal(k.value)[1] for k in call.keywords if k.arg == "methods"), None) or ["get"]
                if not ok or not isinstance(path, str):
                    self.errors.append(f'{m.file} line {d.lineno}: write the path as a string, like @app.get("/api/items").')
                    continue
                routes += [{"method": x.upper(), "path": routers[owner[0]] + path, "fn": key} for x in methods]
        if inside and kind != "plain":
            self.errors.append(f'{m.file} line {node.lineno}: define "{node.name}" at the top level of the file, not inside another function.')
        self.routes += routes
        a = node.args
        params = [*a.posonlyargs, *a.args]
        defaults = [None] * (len(params) - len(a.defaults)) + list(a.defaults)
        keyword = list(zip(a.kwonlyargs, a.kw_defaults))
        takes = keyword if kind == "step" else [*zip(params, defaults), *keyword] if kind == "flow" else []
        local = {x.arg for x in [*params, *a.kwonlyargs, *filter(None, [a.vararg, a.kwarg])]}
        nested, stack = [], list(node.body)
        while stack:  # its own statements: names it binds, and functions defined in it
            n = stack.pop(0)
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
                nested.append(n)
                continue
            if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store):
                local.add(n.id)
            stack += ast.iter_child_nodes(n)
        scope = {name: None for name in local}
        for n in nested:
            scope[n.name] = self.define(m, n, routers, f"{qualified}.{n.name}", inside=True)
        body = Body(self, m, scope)
        items = body.many(node.body)
        doc = ast.get_docstring(node)
        self.functions[key] = {
            "name": node.name, "kind": kind, "file": m.file, "lines": [min([node.lineno, *(d.lineno for d in node.decorator_list)]), node.end_lineno],
            "description": " ".join((doc.split("\n\n")[0] if doc else m.comment(node)).split()),
            "settings": [setting(arg, default) for arg, default in takes if kind == "flow" or default is not None],
            "body": items, "uses": sorted(body.uses), "secrets": sorted(body.secrets),
        }
        return key

    def resolve(self, module, name, seen=()):
        m = self.modules[module]
        if name in m.defs:
            return m.defs[name]
        if name in m.imports and (module, name) not in seen:
            return self.resolve(*m.imports[name], seen=(*seen, (module, name)))
        return None


class Body:
    """One function's statements, as items."""

    def __init__(self, program, module, scope):
        self.program, self.m, self.scope = program, module, scope
        self.uses, self.secrets = set(), set()

    def many(self, nodes):
        return [item for node in nodes if node is not None for item in self.visit(node)]

    def key(self, node):
        if isinstance(node, ast.Name):
            return self.scope[node.id] if node.id in self.scope else self.program.resolve(self.m.name, node.id)
        names = dotted(node)
        if len(names) > 1 and names[0] not in self.scope:
            module = self.m.aliases.get(".".join(names[:-1]))
            if module:
                return self.program.resolve(module, names[-1])
        return None

    def error(self, node, message):
        return [{"error": f"{self.m.file} line {node.lineno}: {message}"}]

    def visit(self, node):
        method = getattr(self, f"visit_{type(node).__name__}", None)
        return method(node) if method else self.many(ast.iter_child_nodes(node))

    def visit_FunctionDef(self, node):
        return []  # defined, not run; define() reads it

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_ClassDef(self, node):
        # methods are not followed, so a class that calls steps is refused
        found = [(x, self.key(x)) for x in ast.walk(node) if isinstance(x, (ast.Name, ast.Attribute)) and isinstance(x.ctx, ast.Load)]
        return [{"ref": key, "at": f"{self.m.file} line {x.lineno}"} for x, key in found if key]

    def visit_Lambda(self, node):
        return [{"inline": self.visit(node.body)}]

    def visit_Name(self, node):
        if node.id in DATA:
            self.uses.add("data")
        key = self.key(node) if isinstance(node.ctx, ast.Load) else None
        return [{"ref": key, "at": f"{self.m.file} line {node.lineno}"}] if key else []

    def visit_Attribute(self, node):
        key = self.key(node)
        if key:
            return [{"ref": key, "at": f"{self.m.file} line {node.lineno}"}]
        if node.attr in ("__name__", "__doc__") and self.key(node.value):
            return []
        return self.visit(node.value)

    def visit_Call(self, node):
        f, args = node.func, [*node.args, *(k.value for k in node.keywords)]
        if isinstance(f, ast.Call) and isinstance(f.func, ast.Attribute) and f.func.attr == "with_options":
            f = f.func.value
        names = dotted(f)
        name = names[-1] if names else ""
        if isinstance(f, ast.Attribute) and name in ("submit", "map", "fn") and self.key(f.value):
            call = {"c": self.key(f.value)}
            return self.many(args) + [{"fn": call, "submit": {"fork": [call]}, "map": {"loop": [call]}}[name]]
        key = self.key(f)
        if key:
            return self.many(args) + [{"c": key}]

        if names and names[0] not in self.scope:
            if names[0] in WEB:
                self.uses.add("web")
            if name in ("ask", "notify") and len(names) == 1:
                self.uses.add({"ask": "claude", "notify": "notification"}[name])
            if name in ("read_text", "write_text", "read_bytes", "write_bytes"):
                self.uses.add("data")
        secret = name == "secret" and len(names) == 1 or names[-2:] == ["Secret", "load"]
        if secret and node.args and isinstance(node.args[0], ast.Constant):
            self.secrets.add(str(node.args[0].value))

        if name == "gather":
            return [{"par": [self.visit(a) for a in args]}]
        if name == "create_task":
            return [{"fork": self.many(args)}]
        if name in ("to_thread", "run_in_threadpool", "add_task") and node.args and self.key(node.args[0]):
            return self.many(args[1:]) + [{"c": self.key(node.args[0])}]
        if names == ["start"] and "start" not in self.scope and not self.program.resolve(self.m.name, "start"):
            ok, flow = literal(node.args[0]) if node.args else (False, None)
            if not ok or not isinstance(flow, str):
                return self.error(node, 'start() takes the flow’s name as a string, like start("report"). Choose between flows with if.')
            return self.many(args[1:]) + [{"start": flow}]
        dynamic = isinstance(f, ast.Call) and dotted(f.func) == ["getattr"] and len(f.args) > 1 and not isinstance(f.args[1], ast.Constant)
        if dynamic or isinstance(f, ast.Subscript) and isinstance(f.value, ast.Call) and dotted(f.value.func) in (["globals"], ["locals"]):
            return self.error(node, "a function looked up by name cannot be read. Call each step by its own name, and choose between them with if.")
        return self.visit(node.func) + self.many(args)

    def branch(self, test, then, other):
        return [*self.visit(test), {"if": src(test), "then": then, "else": other}]

    def visit_If(self, node):
        return self.branch(node.test, self.many(node.body), self.many(node.orelse))

    def visit_IfExp(self, node):
        return self.branch(node.test, self.visit(node.body), self.visit(node.orelse))

    def visit_BoolOp(self, node):
        first, *rest = node.values
        test = src(first) if isinstance(node.op, ast.And) else f"not {src(first)}"
        return [*self.visit(first), {"if": test, "then": self.many(rest), "else": []}]

    def visit_Match(self, node):
        items = []
        for case in reversed(node.cases):
            label = src(case.pattern) if case.guard is None else f"{src(case.pattern)} if {src(case.guard)}"
            items = [{"if": f"{src(node.subject, 30)} is {label}", "then": self.many(case.body), "else": items}]
        return self.visit(node.subject) + items

    def visit_For(self, node):
        return [*self.visit(node.iter), {"loop": self.many(node.body)}, *self.many(node.orelse)]

    visit_AsyncFor = visit_For

    def visit_While(self, node):
        return [{"loop": self.visit(node.test) + self.many(node.body)}, *self.many(node.orelse)]

    def comprehension(self, node):
        first, *rest = node.generators
        inner = [*self.many(first.ifs), *self.many(x for g in rest for x in (g.iter, *g.ifs))]
        inner += self.many([node.key, node.value] if isinstance(node, ast.DictComp) else [node.elt])
        return [*self.visit(first.iter), {"loop": inner}]

    visit_ListComp = visit_SetComp = visit_GeneratorExp = visit_DictComp = comprehension

    def visit_Try(self, node):
        return [{"try": self.many([*node.body, *node.orelse]), "catch": [self.many(h.body) for h in node.handlers], "finally": self.many(node.finalbody)}]

    visit_TryStar = visit_Try

    def visit_Return(self, node):
        return [*self.many([node.value]), {"ret": True}]

    def visit_Raise(self, node):
        return [*self.many([node.exc, node.cause]), {"raise": True}]


# ---- the walker: the same for both languages


def unique(exits):
    return list(dict.fromkeys(exits))


def labelled(exits, label):
    return [(node, f"{before} and {label}" if before else label) for node, before in exits]


class Walk:
    """The nodes and edges of one trigger. `exits` are (node, edge label) pairs the next node hangs from."""

    def __init__(self, functions, errors):
        self.functions, self.errors = functions, errors
        self.nodes, self.edges, self.starts, self.secrets = [], [], [], set()
        self.pending, self.walked, self.groups = [], 0, 0

    def call(self, key, exits, groups, loose, stack):
        fn = self.functions[key]
        if key in stack:
            return exits
        self.secrets.update(fn["secrets"])
        if fn["kind"] in ("step", "task", "flow") and stack:  # the trigger's own flow is not a node
            exits = self.node(fn["name"], exits, groups, loose)
        return self.body(fn, exits, groups, loose, (*stack, key))

    def body(self, fn, exits, groups, loose, stack):
        returns = []
        out = self.many(fn["body"], exits, groups, loose, stack, returns)
        return unique(out + returns)

    def node(self, step, exits, groups, loose):
        if len(self.nodes) >= NODES:
            raise ValueError(f"The graph has over {NODES} nodes. Put repeated calls in a loop or a step.")
        sources = exits if loose or not self.pending else self.pending
        if not loose:
            self.pending = []
        if not sources:
            return []
        node = {"id": f"n{len(self.nodes) + 1}", "step": step}
        if any(g.startswith("loop") for g in groups):
            node["repeats"] = True
        if groups:
            node["groups"] = list(groups)
        if loose:
            node["loose"] = True
        self.nodes.append(node)
        self.edges += [{"from": a, "to": node["id"], **({"label": label} if label else {})} for a, label in unique(sources)]
        return [(node["id"], "")]

    def group(self, kind, groups):
        self.groups += 1
        return (*groups, f"{kind}{self.groups}")

    def many(self, items, exits, groups, loose, stack, returns):
        for item in items:
            self.walked += 1
            if self.walked > WALKED:
                raise ValueError("The code calls itself in too many ways to draw. Make some of the helpers steps.")
            if not exits and not self.pending:
                break
            if "c" in item:
                exits = self.call(item["c"], exits, groups, loose, stack)
            elif "if" in item:
                a, b = labelled(exits, item["if"]), labelled(exits, "else")
                count, returned = len(self.nodes), len(returns)
                then = self.many(item["then"], a, groups, loose, stack, returns)
                other = self.many(item["else"], b, groups, loose, stack, returns)
                if len(self.nodes) > count or len(returns) > returned:
                    exits = unique(then + other)
                elif not then and not other:  # otherwise no step depends on it: a guard that raises, say
                    exits = []
            elif "loop" in item:
                exits = self.many(item["loop"], exits, self.group("loop", groups), loose, stack, returns)
            elif "par" in item:
                group, out = self.group("side", groups), []
                for branch in item["par"]:
                    count = len(self.nodes)
                    end = self.many(branch, exits, group, loose, stack, returns)
                    if len(self.nodes) > count:
                        out += end
                exits = unique(out) or exits
            elif "fork" in item:
                self.pending += [e for e in self.many(item["fork"], exits, groups, True, stack, returns) if e not in exits]
            elif "try" in item:
                count = len(self.nodes)
                out = self.many(item["try"], exits, groups, loose, stack, returns)
                inside = [(n["id"], "") for n in self.nodes[count:]]  # any of them may be where it failed
                for handler in item["catch"]:
                    at = labelled(unique(exits + inside + out), "on error")
                    end = self.many(handler, at, groups, loose, stack, returns)
                    if end != at:
                        out = unique(out + end)
                exits = self.many(item["finally"], out, groups, loose, stack, returns)
            elif "ret" in item:
                returns += exits
                exits = []
            elif "raise" in item:
                exits = []
            elif "inline" in item:
                inner = []
                exits = unique(self.many(item["inline"], exits, groups, loose, stack, inner) + inner)
            elif "start" in item:
                self.starts.append(item["start"])
        return exits


def every(items):
    for item in items:
        yield item
        for value in item.values():
            if isinstance(value, list):
                if value and isinstance(value[0], list):
                    for inner in value:
                        yield from every(inner)
                else:
                    yield from every(value)


def graph(functions, routes, errors):
    steps = {k: f for k, f in functions.items() if f["kind"] in ("step", "task", "flow")}
    # what leads to a step: those may only be called by name, or the canvas would miss them
    leads, grew = set(steps), True
    while grew:
        grew = False
        for key, fn in functions.items():
            if key not in leads and any(i.get("c") in leads or i.get("ref") in leads for i in every(fn["body"])):
                leads.add(key)
                grew = True
    for fn in functions.values():
        for item in every(fn["body"]):
            if item.get("ref") in leads:
                name = functions[item["ref"]]["name"]
                errors.append(f'{item["at"]}: "{name}" is a step, or calls one, but is not called by its name here. '
                              f"Call it where it is used, like {name}(…), and choose between steps with if.")
            elif "error" in item:
                errors.append(item["error"])

    catalogue = {}
    for key, fn in steps.items():
        name = fn["name"]
        if name in catalogue:
            errors.append(f'Step names are unique in an app: "{name}" is in {catalogue[name]["file"]} and {fn["file"]}.')
        uses, secrets, seen, look = set(), set(), set(), [key]
        while look:  # its own, and its plain helpers'
            at = functions[look.pop()]
            uses.update(at["uses"])
            secrets.update(at["secrets"])
            for item in every(at["body"]):
                c = item.get("c")
                if c and c not in seen and functions[c]["kind"] == "plain":
                    seen.add(c)
                    look.append(c)
        kind = next((k for k in ("claude", "notification", "web", "data") if k in uses), "code")
        catalogue[name] = {"name": name, "description": fn["description"], "kind": kind, "settings": fn["settings"],
                           "secrets": sorted(secrets), "file": fn["file"], "lines": fn["lines"]}
    if errors:
        return None

    paths = []
    triggers = [("page", f"{r['method']} {r['path']}", r["fn"], {"method": r["method"], "path": r["path"]}) for r in routes]
    triggers += [("flow", f["name"], k, {"settings": f["settings"]}) for k, f in steps.items() if f["kind"] == "flow"]
    for kind, name, key, more in triggers:
        walk, fn = Walk(functions, errors), functions[key]
        start = [("start", "")]
        # a route that is itself a step is one node; a flow is the trigger, so only what it calls
        if kind == "page":
            walk.call(key, start, (), False, ("",))
        else:
            walk.call(key, start, (), False, ())
        paths.append({"type": kind, "name": name, **more, "description": fn["description"], "file": fn["file"], "lines": fn["lines"],
                      "secrets": sorted(walk.secrets), "starts": list(dict.fromkeys(walk.starts)), "nodes": walk.nodes, "edges": walk.edges})
    flows = {p["name"] for p in paths if p["type"] == "flow"}
    for p in paths:
        errors += [f'{p["file"]}: start("{f}") names no @flow.' for f in p["starts"] if f not in flows]
    return None if errors else {"steps": catalogue, "paths": paths}


def read(folder):
    """{"graph"} or {"errors"} for one version's folder."""
    python = Python(folder)
    functions, routes, errors = python.functions, python.routes, python.errors
    if (Path(folder) / "server.js").exists():
        r = subprocess.run(["node", str(HERE / "graph.js"), str(folder)],
                           capture_output=True, text=True, timeout=60)
        if r.returncode:
            return {"errors": [f"The JavaScript could not be read:\n{r.stderr[-2000:]}"]}
        js = json.loads(r.stdout)
        functions, routes, errors = {**functions, **js["functions"]}, routes + js["routes"], errors + js["errors"]
    try:
        built = graph(functions, routes, errors)
    except (ValueError, RecursionError) as e:
        errors.append(str(e))
        built = None
    return {"graph": built} if built else {"errors": list(dict.fromkeys(errors))[:20]}


if __name__ == "__main__":
    print(json.dumps(read(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("HOMEBOT_APP", "/app"))))
