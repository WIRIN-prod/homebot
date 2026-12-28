// The program of a worker, as a trial: it runs the agents, writes down what they say, and hands it to whoever is on the line.
// A line is one connection to /tmp/host.sock, a JSON object a line; losing it stops nothing. `node host.mjs line` joins its own input and output to it.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const SOCKET = '/tmp/host.sock';

// tells of each process group in the box that holds more than its share, looking every `every` ms.
// Reading /proc costs about 0.1 ms a file in gVisor, so all processes are gone over only when the box as a whole has grown
// by as much as the largest group had left, and every 2 s
// shortcut: a group is what the kernel calls one; a program that starts a group of its own is counted apart. The worker needs groups by chat
export function watch({ limitMb, processes, every = 100, onOver }) {
  const page = 4096, own = +stat(process.pid)[2];
  function stat(pid) { const text = fs.readFileSync(`/proc/${pid}/stat`, 'latin1'); return text.slice(text.lastIndexOf(')') + 2).split(' '); } // from the state on: the name may hold anything
  const held = () => { const m = fs.readFileSync('/proc/meminfo', 'latin1'); return (m.match(/MemTotal:\s+(\d+)/)[1] - m.match(/MemFree:\s+(\d+)/)[1]) / 1024; };
  let last = { at: 0 };
  const timer = setInterval(() => {
    const pids = fs.readdirSync('/proc').filter((p) => p > 1), mbNow = held(), now = Date.now();
    if (now - last.at < 2000 && mbNow - last.mb < limitMb - last.most && pids.length - last.pids < processes - last.many) return;
    const groups = new Map();
    for (const pid of pids) {
      let f;
      try { f = stat(pid); } catch { continue; } // it has just ended
      const g = groups.get(f[2]) || { n: 0, mb: 0 };
      g.n++; g.mb += f[21] * page / 1024 / 1024;
      groups.set(f[2], g);
    }
    last = { at: now, mb: mbNow, pids: pids.length, most: 0, many: 0 };
    for (const [group, { n, mb }] of groups) {
      if (+group <= 1 || +group === own) continue;
      last.most = Math.max(last.most, mb); last.many = Math.max(last.many, n);
      if (mb > limitMb) onOver(+group, `memory: ${Math.round(mb)} MB`); else if (n > processes) onOver(+group, `processes: ${n}`);
    }
  }, every);
  return () => clearInterval(timer);
}

if (!import.meta.main) { /* only watch() is wanted */ } else if (process.argv[2] === 'line') {
  const s = net.connect(SOCKET);
  s.on('error', (e) => { console.error(e.message); process.exit(1); }).on('close', () => process.exit(0));
  process.stdin.pipe(s).pipe(process.stdout);
  process.stdout.on('error', () => process.exit(0));
} else await host();

async function host() {
  const { HOME } = process.env, DIR = `${HOME}/.homebot/events`, DONE = `${HOME}/.homebot/done.jsonl`;
  const CLI = { claude: '/usr/local/bin/claude', codex: '/usr/local/bin/codex', opencode: '/usr/local/bin/opencode' };
  const MODEL = process.env.TRIAL_MODEL ? await (await import('./model.mjs')).standIn() : '';
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });

  // whole lines only: a write cut short by the box's end is dropped from the file too
  const records = (file) => {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const whole = text.slice(0, text.lastIndexOf('\n') + 1);
    if (whole !== text) fs.writeFileSync(file, whole);
    return whole.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  };

  // ---- the agents, each started when first wanted ----

  const providers = {}, make = {
    async claude() {
      const { claudeProvider } = await import('../agents/claude.js'), sdk = await import('../agents/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs');
      if (MODEL) Object.assign(process.env, { ANTHROPIC_BASE_URL: MODEL, ANTHROPIC_API_KEY: 'stand-in', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
      return claudeProvider({ ...sdk, query: (o) => sdk.query({ ...o, options: { ...o.options, pathToClaudeCodeExecutable: CLI.claude } }) }, { home: HOME });
    },
    async codex() {
      const { codexProvider, rpc } = await import('../agents/codex.js');
      const set = (k, v) => ['-c', `${k}=${JSON.stringify(v)}`], at = 'model_providers.homebot';
      const own = MODEL ? [...set('model_provider', 'homebot'), ...set(`${at}.name`, 'Homebot'), ...set(`${at}.base_url`, `${MODEL}/v1`), ...set(`${at}.env_key`, 'HOMEBOT_MODEL_KEY'), ...set(`${at}.wire_api`, 'responses')] : [];
      const server = rpc(() => spawn(CLI.codex, ['app-server', ...own], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...(MODEL ? { HOMEBOT_MODEL_KEY: 'stand-in' } : {}) } }));
      server.sandbox = false; // as in a workspace: gVisor gives it no user namespaces
      return codexProvider(server);
    },
    async opencode() {
      const { opencodeProvider } = await import('../agents/opencode.js'), { createOpencode, VERSION } = await import('../agents/opencode-server.js');
      const bin = `${HOME}/.local/share/homebot/opencode/${VERSION}/bin`, config = `${HOME}/.config/opencode`;
      fs.mkdirSync(bin, { recursive: true });
      if (!fs.existsSync(`${bin}/opencode`)) fs.symlinkSync(fs.realpathSync(CLI.opencode), `${bin}/opencode`);
      fs.mkdirSync(config, { recursive: true });
      if (MODEL) fs.writeFileSync(`${config}/opencode.json`, JSON.stringify({ providers: { anthropic: { settings: { apiKey: 'stand-in', baseURL: `${MODEL}/v1` } } } }));
      const oc = createOpencode();
      await oc.client();
      return opencodeProvider(oc);
    },
  };
  const provider = (agent) => (providers[agent] ||= make[agent]().catch((e) => { delete providers[agent]; throw e; }));

  // ---- the chats ----

  const lines = new Set(); // { write, sent: Map(chat -> last n) }
  const chats = new Map(); // name -> { kept: every event, session, asks: Map(id -> answer or null when answered) }
  function chatOf(name) {
    if (!/^[\w-]{1,80}$/.test(name)) throw new Error('not a chat’s name');
    if (!chats.has(name)) chats.set(name, { file: path.join(DIR, `${name}.jsonl`), kept: records(path.join(DIR, `${name}.jsonl`)), session: null, asks: new Map() });
    return chats.get(name);
  }
  function hand(l, name) { // everything this line has not had yet
    const c = chatOf(name);
    for (const m of c.kept.slice(l.sent.get(name))) l.write(m);
    l.sent.set(name, c.kept.length);
  }
  function emit(name, event) {
    const c = chatOf(name), m = { chat: name, n: c.kept.length + 1, event };
    fs.appendFileSync(c.file, `${JSON.stringify(m)}\n`); // written down before it is told
    c.kept.push(m);
    for (const l of lines) if (l.sent.has(name)) hand(l, name);
  }
  // a question waits for its answer, however long and whoever is on the line
  const ask = (name, what, signal) => new Promise((ok, no) => {
    const c = chatOf(name), id = crypto.randomUUID();
    c.asks.set(id, ok);
    signal?.addEventListener('abort', () => { if (c.asks.get(id)) { c.asks.set(id, null); emit(name, { type: 'answered', ask: id, by: 'gone' }); no(new Error('no longer asked')); } }, { once: true });
    emit(name, { type: 'ask', ask: { id, ...what } });
  });

  const does = {
    async open({ chat, agent, cwd }, l) {
      if (!Object.hasOwn(make, agent)) throw new Error('no such agent');
      const c = chatOf(chat);
      if (!l.sent.has(chat)) l.sent.set(chat, c.kept.length); // from here on; what was before is asked for with `after`
      c.session ||= (async () => {
        const id = c.kept.findLast((m) => m.event.type === 'id')?.event.id; // it was open before: go on with the same conversation
        return (await provider(agent)).open({ id, cwd, mode: 'ask', emit: (e) => { if (e.type === 'closed') c.session = null; emit(chat, e); }, ask: (what, signal) => ask(chat, what, signal) });
      })().catch((e) => { c.session = null; throw e; });
      await c.session;
    },
    async send({ chat, text }) {
      const s = await chatOf(chat).session;
      if (!s) throw new Error('the chat is not open');
      await s.send(text);
    },
    async answer({ chat, ask: id, allow }) {
      const c = chatOf(chat), waits = c.asks.get(id);
      if (!waits) throw new Error(c.kept.some((m) => m.event.type === 'answered' && m.event.ask === id) ? 'already answered' : 'not asked');
      c.asks.set(id, null);
      emit(chat, { type: 'answered', ask: id, by: 'user', allow: !!allow });
      waits({ decision: allow ? 'allow' : 'deny' });
    },
    async after({ chat, n }, l) { chatOf(chat); l.sent.set(chat, n); hand(l, chat); },
  };

  // a command is done once: the same id again gets the first answer, also after a restart
  const done = new Map(records(DONE).map((r) => [r.re, Promise.resolve(r)]));
  function run({ id, ...command }, l) {
    const [what] = Object.keys(command);
    const act = async () => {
      try { if (!Object.hasOwn(does, what)) throw new Error('no such command'); await does[what](command[what], l); return { re: id, ok: true }; } catch (e) { return { re: id, ok: false, error: e.message }; }
    };
    if (what === 'after') return act(); // about this line only: done each time
    if (!done.has(id)) done.set(id, act().then((r) => { fs.appendFileSync(DONE, `${JSON.stringify(r)}\n`); return r; }));
    return done.get(id);
  }

  fs.rmSync(SOCKET, { force: true });
  net.createServer((s) => {
    const l = { write: (o) => s.write(`${JSON.stringify(o)}\n`), sent: new Map() };
    let held = '';
    lines.add(l);
    s.on('error', () => {}).on('close', () => lines.delete(l));
    s.setEncoding('utf8').on('data', (data) => {
      const [...all] = (held + data).split('\n');
      held = all.pop();
      for (const text of all) {
        let m = null;
        try { m = JSON.parse(text); } catch { /* answered below */ }
        if (typeof m?.id !== 'string') { l.write({ re: null, ok: false, error: 'not a command' }); continue; }
        run(m, l).then(l.write);
      }
    });
  }).listen(SOCKET);
  process.on('SIGTERM', () => process.exit(0));
}
