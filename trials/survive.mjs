// Do Claude, Codex and OpenCode go on when Homebot's line into the box is cut? node trials/survive.mjs [claude] [codex] [opencode]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { box, check, cleanUp } from './box.mjs';

const root = path.resolve(import.meta.dirname, '..'), HOME = '/home/homebot';
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (what, fn, ms = 60_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await fn(); if (v) return v; } throw new Error(`waited for ${what}`); };

// Homebot's end of the line: what it has seen of one chat, and commands with ids
function line(b, chat) {
  const seen = [], waiting = new Map();
  let child = null, held = '', cutWhen = null;
  const me = {
    seen,
    cutWhen: (fn) => { cutWhen = fn; }, // (event or null, what is held of an unfinished one) => cut now?
    up: () => !!child,
    connect() {
      const mine = child = b.open(['node', '/opt/trial/trials/host.mjs', 'line']);
      let err = '';
      mine.stdin.on('error', () => {});
      mine.stderr.on('data', (d) => { err += d; });
      mine.on('exit', () => { if (child === mine) me.cut(err || 'the line ended'); });
      mine.stdout.setEncoding('utf8').on('data', (data) => {
        if (child !== mine) return;
        held += data;
        for (let at; child === mine && (at = held.indexOf('\n')) >= 0;) {
          const m = JSON.parse(held.slice(0, at));
          held = held.slice(at + 1);
          if (m.re) { waiting.get(m.re)?.ok(m); waiting.delete(m.re); } else { seen.push(m); if (cutWhen?.(m, '')) me.cut(); }
        }
        if (child === mine && held && cutWhen?.(null, held)) me.cut();
      });
    },
    cut(why = 'cut') {
      child?.kill('SIGKILL');
      child = null; held = ''; cutWhen = null;
      for (const w of waiting.values()) w.no(new Error(why));
      waiting.clear();
    },
    call: (command, id = crypto.randomUUID()) => new Promise((ok, no) => {
      if (!child) return no(new Error('no line'));
      const timer = setTimeout(no, 60_000, new Error(`no answer to ${Object.keys(command)[0]}`));
      waiting.set(id, { ok: (m) => { clearTimeout(timer); ok(m); }, no: (e) => { clearTimeout(timer); no(e); } });
      child.stdin.write(`${JSON.stringify({ id, ...command })}\n`);
    }),
    async back() { me.connect(); return me.call({ after: { chat, n: seen.at(-1)?.n || 0 } }); },
    // sends and waits for the reply's end
    async say(text) {
      const from = seen.length;
      const r = await me.call({ send: { chat, text } });
      if (!r.ok) throw new Error(r.error);
      await me.idle(from);
      return me.text(from);
    },
    idle: (from) => until('the reply to end', () => seen.slice(from).some((m) => m.event.type === 'state' && m.event.state === 'idle')),
    // the assistant's words among the events from `from` on, as the page would show them
    text(from) {
      const by = new Map();
      for (const { event: e } of seen.slice(from)) {
        if (e.type === 'delta') by.set(e.id, (by.get(e.id) || '') + e.text);
        if (e.type === 'item' && e.item.kind === 'assistant') by.set(e.item.id, e.item.text);
      }
      return [...by.values()].join('\n');
    },
  };
  return me;
}

async function trial(agent) {
  const home = fs.mkdtempSync(`/tmp/hbtrial-survive-${agent}-`), chat = `${agent}-1`;
  if (!process.getuid()) fs.chownSync(home, 1000, 1000); // run as root where nobody is 1000
  const b = await box({ name: `survive-${agent}`, memoryMb: 1536, cmd: ['node', '/opt/trial/trials/host.mjs'], args: ['-e', 'TRIAL_MODEL=1'],
    mounts: [{ from: home, to: HOME }, { from: `${root}/agents`, to: '/opt/trial/agents', readOnly: true }, { from: `${root}/trials`, to: '/opt/trial/trials', readOnly: true }] });
  const l = line(b, chat);
  const kept = () => fs.readFileSync(`${home}/.homebot/events/${chat}.jsonl`, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x));
  // what came down the line is what the box wrote down: in order, none twice, none missing
  const whole = () => { const k = kept(); return JSON.stringify(l.seen) === JSON.stringify(k) && k.every((m, i) => m.n === i + 1); };
  const open = () => l.call({ open: { chat, agent, cwd: HOME } });
  const connected = () => until('the host', async () => { try { if (!l.up()) l.connect(); return (await open()).ok; } catch { l.cut(); return false; } });
  const tried = async (name, fn) => {
    try { const [ok, detail] = await fn(); check(`${agent}: ${name}`, ok, detail); } catch (e) { check(`${agent}: ${name}`, false, e.message); }
    if (!l.up()) await l.back().catch(() => {}); // the next check starts with a line
  };
  try {
    await connected().catch((e) => l.cut(e.message));

    await tried('reply: cut after event 3, the rest comes in order, none twice, none missing', async () => {
      l.cutWhen((m) => m?.n >= 3);
      const from = l.seen.length;
      await l.call({ send: { chat, text: 'trial:slow 30' } }).catch(() => {}); // its answer may be cut off too
      await until('the cut', () => !l.up());
      const at = l.seen.at(-1).n;
      await until('three more events', () => kept().length >= at + 3); // some agents take long to begin
      const missed = kept().length - at;
      await l.back();
      await l.idle(from);
      const want = Array.from({ length: 30 }, (_, i) => `word${i + 1}`).join(' ');
      return [whole() && missed > 0 && l.text(from).includes(want), `cut after ${at}, ${missed} written while the line was down, ${l.seen.length} in all`];
    });

    await tried('half event: cut in the middle of one, it then arrives once and whole', async () => {
      let half = 0;
      l.cutWhen((m, part) => { if (part.length > 20_000) half = part.length; return !!half; });
      const from = l.seen.length;
      await l.call({ send: { chat, text: 'trial:big' } }).catch(() => {});
      await until('the cut', () => !l.up());
      await l.back();
      await l.idle(from);
      return [half > 0 && whole() && l.text(from).includes('x'.repeat(400_000)), `cut with ${half} characters of an unfinished event`];
    });

    let asked;
    await tried('approval: asked while the line is down, still open after it, "allow" runs the command', async () => {
      const from = l.seen.length, file = `${home}/ran`;
      await l.call({ send: { chat, text: `trial:run touch ${HOME}/ran && echo has-run` } });
      l.cut();
      const at = l.seen.at(-1)?.n || 0;
      const ask = await until('the question', () => kept().find((m) => m.n > at && m.event.type === 'ask'));
      await sleep(1000);
      const early = fs.existsSync(file);
      await l.back();
      await until('the question on the line', () => l.seen.some((m) => m.n === ask.n));
      asked = ask.event.ask.id;
      const r = await l.call({ answer: { chat, ask: asked, allow: true } });
      await l.idle(from);
      return [!early && r.ok && fs.existsSync(file) && l.text(from).includes('has-run') && whole(), `ran before the answer: ${early}; ${ask.event.ask.title}`];
    });

    await tried('answered twice: the second gets "already answered"', async () => {
      const r = await l.call({ answer: { chat, ask: asked, allow: true } });
      return [!!asked && r.ok === false && r.error === 'already answered', JSON.stringify(r)];
    });

    await tried('sent twice: the same id reaches the agent once', async () => {
      const id = crypto.randomUUID(), from = l.seen.length, send = { send: { chat, text: 'trial:note pineapple' } };
      const first = await l.call(send, id);
      l.cut(); await l.back(); // as Homebot would: it never saw the answer
      const second = await l.call(send, id);
      await l.idle(from);
      const said = await l.say('trial:count pineapple');
      return [first.ok && second.ok && said.includes('count=1'), said];
    });

    await tried('restart of the box: the chat resumes and knows what was said', async () => {
      l.cut();
      await b.stop(); await b.start();
      const before = l.seen.length;
      await until('the host', async () => { try { return (await l.back()).ok; } catch { l.cut(); return false; } });
      const r = await open();
      const said = await l.say('trial:count pineapple');
      return [r.ok && said.includes('count=1') && whole(), `${said}; ${before} events before, ${l.seen.length} after`];
    });
  } finally {
    if (process.env.TRIAL_LOGS) { l.cut(); fs.writeFileSync(`${process.env.TRIAL_LOGS}/survive-${agent}.log`, await b.logs()); fs.cpSync(`${home}/.homebot`, `${process.env.TRIAL_LOGS}/survive-${agent}`, { recursive: true }); }
    l.cut();
    await b.remove();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const only = process.argv.slice(2);
// each in its own box, side by side
const done = await Promise.allSettled(['claude', 'codex', 'opencode'].filter((a) => !only.length || only.includes(a)).map(trial));
for (const d of done) if (d.status === 'rejected') check('the trial itself', false, d.reason.stack);
await cleanUp();
