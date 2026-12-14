// Tokens used per day, read from the agents' own history files. Counts only; the cost depends on the plan, so none is guessed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const DAY = 86_400_000;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

function* files(dir, since) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p, since);
    else if (e.name.endsWith('.jsonl') && fs.statSync(p).mtimeMs >= since) yield p;
  }
}

async function eachLine(file, fn) {
  for await (const line of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) fn(line);
}

const cache = new Map(); // reading every history file is slow, so a minute-old answer will do
export async function usageHistory(days = 30, home = os.homedir()) {
  const hit = cache.get(`${home}\n${days}`);
  if (hit && Date.now() - hit.at < 300_000) return hit.value;
  const value = await read(days, home);
  cache.set(`${home}\n${days}`, { at: Date.now(), value });
  return value;
}

async function read(days, home) {
  const since = Date.now() - days * DAY;
  const out = { claude: new Map(), codex: new Map() };
  const add = (who, d, tokens) => { const m = out[who]; m.set(d, (m.get(d) || 0) + tokens); };
  for (const file of files(path.join(home, '.claude', 'projects'), since)) {
    const seen = new Set();
    await eachLine(file, (line) => {
      if (!line.includes('"usage"')) return;
      try {
        const j = JSON.parse(line); const u = j.message?.usage; const at = Date.parse(j.timestamp);
        if (!u || !(at >= since) || seen.has(j.message.id)) return;
        seen.add(j.message.id); // a reply is written once per content block
        add('claude', day(at), (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0));
      } catch {}
    });
  }
  for (const file of files(path.join(home, '.codex', 'sessions'), since)) {
    let last = 0, at = fs.statSync(file).mtimeMs;
    await eachLine(file, (line) => {
      if (!line.includes('total_token_usage')) return;
      try { const t = JSON.parse(line).payload?.info?.total_token_usage; if (t) last = (t.input_tokens || 0) - (t.cached_input_tokens || 0) + (t.output_tokens || 0); } catch {}
    });
    if (last) add('codex', day(at), last);
  }
  const dates = [...new Set([...out.claude.keys(), ...out.codex.keys()])].sort();
  return { days: dates.map((d) => ({ day: d, claude: out.claude.get(d) || 0, codex: out.codex.get(d) || 0 })), note: 'Tokens read, written and cached-written; cached reads are not counted.' };
}
