// The graph the canvas shows, read from Python and Node.js code (graph.py, graph.js). Runs inside the app image (test.sh).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const examples = fileURLToPath(new URL('../examples', import.meta.url));
const made = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const read = (folder) => JSON.parse(execFileSync('python', ['-I', '/opt/homebot/graph.py', folder]));
function of(files) {
  const dir = mkdtempSync(join(tmpdir(), 'graph-'));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return read(dir);
}
function graph(files) {
  const out = of(files);
  assert.equal(out.errors, undefined, JSON.stringify(out.errors));
  return out.graph;
}
// a trigger's chain as "a>b b>c[label]"
function chain(g, name) {
  const path = g.paths.find((p) => p.name === name);
  assert.ok(path, `${name} is not among ${g.paths.map((p) => p.name)}`);
  const step = Object.fromEntries([['start', 'start'], ...path.nodes.map((n) => [n.id, n.step + (n.repeats ? '*' : '')])]);
  return path.edges.map((e) => `${step[e.from]}>${step[e.to]}${e.label ? `[${e.label}]` : ''}`).join(' ');
}
// without what differs between languages: where in a file
const bare = (g) => ({
  steps: Object.fromEntries(Object.entries(g.steps).map(([k, { file, lines, ...s }]) => [k, s])),
  paths: g.paths.map(({ file, lines, ...p }) => p).sort((a, b) => a.name.localeCompare(b.name)),
});

const PY = 'from homebot import app, step, secret, start, notify, ask\n';
const JS = "import { app, step, secret, start, notify, ask } from 'homebot';\n";
const pyStep = (...names) => names.map((n) => `@step\ndef ${n}(x=None):\n    return x\n`).join('');
const jsStep = (...names) => names.map((n) => `const ${n} = step('${n}', (x) => x);\n`).join('');

test('the Python and the Node sample give the same graph', () => {
  const [py, js] = ['todo', 'todo-node'].map((n) => read(join(examples, n)).graph);
  assert.deepEqual(bare(js), bare(py));
  assert.equal(chain(py, 'POST /api/items'), 'start>add_item add_item>list_items');
  assert.equal(chain(py, 'GET /api/items'), 'start>list_items');
  assert.deepEqual(py.steps.add_item.settings, [{ name: 'max_length', type: 'number', default: 200 }]);
  assert.equal(py.steps.add_item.kind, 'data');
  assert.equal(py.steps.add_item.file, 'main.py');
  const lines = readFileSync(join(examples, 'todo', 'main.py'), 'utf8').split('\n').slice(py.steps.add_item.lines[0] - 1, py.steps.add_item.lines[1]);
  assert.equal(lines[0], '@step');
  assert.match(lines.at(-1), /insert into items/);
});

test('a step added or renamed changes the graph, with no other edit', () => {
  const files = Object.fromEntries(['main.py', 'app.json'].map((f) => [f, readFileSync(join(examples, 'todo', f), 'utf8')]));
  const added = graph({ ...files, 'main.py': `${files['main.py']}\n@step\ndef count():\n    return 1\n\n@app.get("/api/count")\ndef counted():\n    return count()\n` });
  assert.equal(chain(added, 'GET /api/count'), 'start>count');
  const renamed = graph({ ...files, 'main.py': files['main.py'].replaceAll('add_item', 'save_item') });
  assert.equal(chain(renamed, 'POST /api/items'), 'start>save_item save_item>list_items');
  assert.equal(renamed.steps.add_item, undefined);
});

test('branches, early returns, loops, side-by-side steps, helpers, and a step used twice', () => {
  const py = graph({
    'main.py': `import asyncio\n${PY}${pyStep('a', 'b', 'c', 'd')}
def helper(n):
    return b(n)

@app.get("/branch")
def branch(n: int = 0):
    if n > 1:
        a()
    else:
        helper(n)
    c()

@app.get("/maybe")
def maybe(n: int = 0):
    a()
    if n:
        b()
    c()

@app.get("/early")
def early(n: int = 0):
    if n:
        return a()
    return b()

@app.get("/loop")
def loop():
    for x in a():
        b(x)
    [c(x) for x in range(3)]
    d()

@app.get("/side")
async def side():
    a()
    await asyncio.gather(b(), asyncio.to_thread(c, 1))
    d()

@app.get("/twice")
def twice():
    helper(1)
    helper(2)
`,
  });
  const js = graph({
    'server.js': `${JS}${jsStep('a', 'b', 'c', 'd')}
const helper = (n) => b(n);
app.get('/branch', ({ query }) => {
  if (query.n > 1) a(); else helper(query.n);
  c();
});
app.get('/maybe', ({ query }) => { a(); if (query.n) b(); c(); });
app.get('/early', ({ query }) => { if (query.n) return a(); return b(); });
app.get('/loop', () => {
  for (const x of a()) b(x);
  [1, 2, 3].map((x) => c(x));
  d();
});
app.get('/side', async () => { await a(); await Promise.all([b(), c()]); d(); });
app.get('/twice', () => { helper(1); helper(2); });
`,
  });
  for (const [g, big, truth] of [[py, 'n > 1', 'n'], [js, 'query.n > 1', 'query.n']]) {
    assert.equal(chain(g, 'GET /branch'), `start>a[${big}] start>b[else] a>c b>c`);
    assert.equal(chain(g, 'GET /maybe'), `start>a a>b[${truth}] b>c a>c[else]`);
    assert.equal(chain(g, 'GET /early'), `start>a[${truth}] start>b[else]`);
    assert.equal(chain(g, 'GET /loop'), 'start>a a>b* b*>c* c*>d');
    assert.equal(chain(g, 'GET /side'), 'start>a a>b a>c b>d c>d');
    assert.equal(chain(g, 'GET /twice'), 'start>b b>b');
  }
});

test('async steps, more files, errors handled, forks and background jobs', () => {
  const g = graph({
    'steps/__init__.py': '',
    'steps/web.py': 'import httpx\nfrom prefect import task\nfrom homebot import step, secret, ask\n\n# Gets the page\n@step\nasync def fetch(url: str = "", *, tries=3):\n    return httpx.get(url, headers={"k": secret("web-key")})\n\n@task\ndef tell():\n    """Sum it up.\n\n    More."""\n    return ask("sum")\n',
    'main.py': `from prefect import flow\nfrom steps.web import fetch, tell\nimport steps.web as web\n${PY}${pyStep('save', 'sorry')}
@flow
def report(city: str = "Delhi"):
    first = tell.submit()
    tell.submit()
    save(first.result())

@app.post("/go")
async def go():
    try:
        await web.fetch("u")
        save()
    except ValueError:
        sorry()
    start("report", city="x")
`,
  });
  assert.equal(chain(g, 'POST /go'), 'start>fetch fetch>save start>sorry[on error] fetch>sorry[on error] save>sorry[on error]');
  assert.equal(chain(g, 'report'), 'start>tell start>tell tell>save tell>save');
  assert.deepEqual(g.paths.find((p) => p.name === 'POST /go').starts, ['report']);
  assert.deepEqual(g.paths.find((p) => p.name === 'report').settings, [{ name: 'city', type: 'string', default: 'Delhi' }]);
  assert.deepEqual([g.steps.fetch.kind, g.steps.fetch.description, g.steps.fetch.secrets, g.steps.fetch.file], ['web', 'Gets the page', ['web-key'], 'steps/web.py']);
  assert.deepEqual(g.steps.fetch.settings, [{ name: 'tries', type: 'number', default: 3 }]);
  assert.deepEqual([g.steps.tell.kind, g.steps.tell.description], ['claude', 'Sum it up.']);
});

test('a Node app: modules, a step on a helper, and its flows.py', () => {
  const g = graph({
    'lib.js': "import { step, notify } from 'homebot';\nasync function send(t) { await notify(t); }\n/** Tells the user. */\nexport const tell = step('tell_user', send);\n",
    'server.js': `${JS}import { tell } from './lib.js';\nimport * as lib from './lib.js';\napp.post('/a', async () => { await tell('x'); await lib.tell('y'); });\napp.post('/b', tell);\napp.post('/c', () => start('report'));\n`,
    'flows.py': `from prefect import flow\nfrom homebot import step\n${pyStep('gather')}@flow\ndef report():\n    gather()\n`,
  });
  assert.equal(chain(g, 'POST /a'), 'start>tell_user tell_user>tell_user');
  assert.equal(chain(g, 'POST /b'), 'start>tell_user');
  assert.equal(chain(g, 'report'), 'start>gather');
  assert.deepEqual([g.steps.tell_user.kind, g.steps.tell_user.description], ['notification', 'Tells the user.']);
});

test('an app of the old format', () => {
  const g = graph({
    'main.py': 'from prefect import flow, task\nfrom prefect.blocks.system import Secret\nfrom homebot import notify, result\n\n@task(retries=2)\ndef shout(text):\n    return text.upper()\n\n@flow(name="made-up", log_prints=True)\ndef run(city: str = "Delhi", payload: dict = {}):\n    token = Secret.load("made-up-token").get()\n    notify(shout(city))\n    return result({"city": city})\n',
  });
  assert.deepEqual(g.paths.map((p) => [p.type, p.name]), [['flow', 'run']]);
  assert.equal(chain(g, 'run'), 'start>shout');
  assert.deepEqual(g.paths[0].secrets, ['made-up-token']);
  assert.deepEqual(g.paths[0].settings.map((s) => [s.name, s.type]), [['city', 'string'], ['payload', 'object']]);
});

test('code that cannot be read is refused, saying how to write it', () => {
  const route = (body) => ({ 'main.py': `${PY}${pyStep('a', 'b')}\n@app.get("/x")\ndef x(n: str = ""):\n${body}\n` });
  const server = (body) => ({ 'server.js': `${JS}${jsStep('a', 'b')}\n${body}\n` });
  const refused = [
    [route('    f = a\n    f()'), /main\.py line 11: "a" is a step.*not called by its name.*a\(…\)/],
    [route('    {"a": a, "b": b}[n]()'), /"a" is a step/],
    [route('    list(map(a, n))'), /"a" is a step/],
    [route('    globals()[n]()'), /looked up by name/],
    [route('    start(n)'), /takes the flow’s name as a string/],
    [route('    start("nothing")'), /names no @flow/],
    [{ 'main.py': `${PY}${pyStep('a')}\nclass K:\n    def go(self):\n        a()\n\n@app.get("/x")\ndef x():\n    K().go()\n` }, /"a" is a step/],
    [{ 'main.py': `${PY}def outer():\n    @step\n    def a():\n        pass\n    a()\n` }, /top level/],
    [{ 'main.py': `${PY}P = "/x"\n@app.get(P)\ndef x():\n    pass\n` }, /write the path as a string/],
    [{ 'main.py': 'def broken(:\n' }, /main\.py/],
    [server("app.get('/x', () => { const f = a; f(); });"), /server\.js line 5: "a" is a step/],
    [server("app.get('/x', ({ query }) => ({ a, b })[query.n]());"), /"a" is a step/],
    [server("app.get('/x', () => [1].map(a));"), /"a" is a step/],
    [server('const jobs = { go() { a(); } };\napp.get("/x", () => jobs.go());'), /"a" is a step/],
    [server("app.get('/x', ({ query }) => start(query.n));"), /takes the flow’s name as a string/],
    [server("app.get('/x', () => { const c = step('c', () => 1); return c(); });"), /top level/],
    [server("const P = '/x';\napp.get(P, () => a());"), /write the path as a string/],
    [server('function broken( {'), /server\.js/],
  ];
  for (const [files, why] of refused) {
    const out = of(files);
    assert.equal(out.graph, undefined, JSON.stringify(files));
    assert.match(out.errors.join('\n'), why);
  }
});

test('two steps of one name are refused', () => {
  const out = of({ 'one.py': `from homebot import step\n${pyStep('a')}`, 'main.py': `from homebot import step\n${pyStep('a')}` });
  assert.match(out.errors.join('\n'), /Step names are unique/);
});
