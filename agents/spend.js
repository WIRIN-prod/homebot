// What each turn of an agent cost: one row in `usage` for each turn and model (each step for OpenCode, each request
// for a shared key, which the model proxy counts). Tokens are kept in one shape for all three: `input` without the
// cache, `output` with the reasoning, `reasoning` as the part of it that was.
// Design: docs/superpowers/specs/2026-12-23-enterprise-design.md ("Accounts, audit, cost, tracing, reliability")
import crypto from 'node:crypto';
import { fail } from './check.js';
import { PRICES } from './prices.js';

const KINDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h', 'reasoning'];
const n = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0); // much of this comes from a workspace
export const tokens = (u = {}) => Object.fromEntries(KINDS.map((k) => [k, n(u[k])]));
const spent = (c) => c.input + c.output + c.cacheRead + c.cacheWrite;
const each = (a, b, fn) => Object.fromEntries(KINDS.map((k) => [k, fn(a?.[k] || 0, b?.[k] || 0)]));

// a model as the price list names it
export const modelName = (model) => String(model || '').replace(/^(anthropic|openai)\//, '').replace(/\[.*\]$/, '').replace(/[-@]20(\d{6}|\d\d-\d\d-\d\d)$/, '');
const own = (list, name) => (Object.hasOwn(list, name) ? list[name] : null);
export const priceFor = (model, corrected = {}) => own(corrected, modelName(model)) || own(PRICES, modelName(model));

// `one`: the tokens are those of one request, so a price for long ones can be told; a turn's total cannot
// shortcut: turns are priced at the short rate; price them by step once the agents report each one
export function costOf(price, c, one = false) {
  if (!price) return null;
  const p = one && price.long && c.input + c.cacheRead + c.cacheWrite > price.long.over ? price.long : price;
  return (c.input * p.input + c.output * p.output + c.cacheRead * p.cacheRead + (c.cacheWrite - c.cacheWrite1h) * p.cacheWrite + c.cacheWrite1h * p.cacheWrite1h) / 1e6;
}

// ---- Claude: what its SDK reports ----

export const claudeCounts = (modelUsage) => {
  const by = {};
  for (const [id, u] of Object.entries(modelUsage || {})) {
    const model = modelName(id); // two spellings of one model are one
    by[model] = each(by[model], tokens({ input: u.inputTokens, output: u.outputTokens, reasoning: u.thinkingTokens, cacheRead: u.cacheReadInputTokens,
      cacheWrite: u.cacheCreationInputTokens, cacheWrite1h: u.cacheCreationEphemeral1hInputTokens }), (a, b) => a + b);
  }
  return by;
};
export const claudeUsage = (u) => tokens({ input: u?.input_tokens, output: u?.output_tokens, cacheRead: u?.cache_read_input_tokens,
  cacheWrite: u?.cache_creation_input_tokens, cacheWrite1h: u?.cache_creation?.ephemeral_1h_input_tokens });

// The SDK's `cumulative` totals by model run on from turn to turn, and a resumed chat may carry the earlier ones.
// `mark`: what of this chat is already counted. `first`: the process's first result. `turn`: this turn alone, without
// subagents, for when the totals cannot be told apart from history. `seen`: from the replies, when there is no total.
export function claudeRows({ id, cumulative, turn, seen, first, resumed }, mark) {
  const totals = Object.values(cumulative).some(spent);
  let used = seen, next = mark;
  if (totals) {
    const covers = Object.entries(mark || {}).every(([model, c]) => KINDS.every((k) => (cumulative[model]?.[k] || 0) >= c[k]));
    if (first && !resumed) used = cumulative;
    // shortcut: a resume without saved totals whose turn outgrows the mark is counted low, never twice
    else if (first) used = mark && covers ? since(cumulative, mark) : turn;
    else used = covers ? since(cumulative, mark) : cumulative; // /clear starts them again
    next = cumulative;
  } else {
    next = { ...mark };
    for (const [model, c] of Object.entries(seen)) next[model] = each(next[model], c, (a, b) => a + b);
  }
  return { mark: next, rows: Object.entries(used).filter(([, c]) => spent(c)).map(([model, c]) => ({ model, ...c, source: `claude:${id}:${model}` })) };
}
const since = (now, mark) => Object.fromEntries(Object.entries(now).map(([model, c]) => [model, each(c, mark?.[model], (a, b) => Math.max(a - b, 0))]));

// ---- the model proxy: a reply read as it is passed on ----

// `guess()`: what to count where the reply ends without saying all it used
export async function* meter(vendor, body, done, guess = null) {
  let model = '', id = '', found = null, text = '', whole = false;
  const read = (m) => {
    const r = m.message || m.response || m;
    model = r.model || model;
    id = r.id || id;
    const u = r.usage || m.usage;
    if (!u) return;
    // Anthropic's stream opens with the input alone; the output comes at the end
    if (vendor !== 'anthropic' || m.type !== 'message_start') whole = true;
    if (vendor === 'anthropic') {
      // a stream says the input at the start and the output at the end
      const next = claudeUsage(u);
      found = each(found, next, Math.max);
    } else {
      const cached = n(u.input_tokens_details?.cached_tokens ?? u.prompt_tokens_details?.cached_tokens), written = n(u.input_tokens_details?.cache_write_tokens);
      found = tokens({ input: n(u.input_tokens ?? u.prompt_tokens) - cached - written, cacheRead: cached, cacheWrite: written,
        output: u.output_tokens ?? u.completion_tokens, reasoning: (u.output_tokens_details || u.completion_tokens_details)?.reasoning_tokens });
    }
  };
  const lines = (last) => {
    if (last && text.startsWith('{')) { try { read(JSON.parse(text)); return; } catch {} } // not a stream: one reply, often over many lines
    const all = text.split('\n');
    text = last ? '' : all.pop();
    for (const line of all) {
      if (!line.startsWith('data:')) continue;
      try { read(JSON.parse(line.slice(5))); } catch {}
    }
  };
  const decoder = new TextDecoder();
  try {
    for await (const part of body) {
      text += decoder.decode(part, { stream: true });
      if (!text.startsWith('{')) lines(false); // a whole reply in one piece of JSON is read at its end
      if (text.length > 8_000_000) text = '';
      yield part;
    }
  } finally { // also when it was stopped part way
    lines(true);
    if (!whole && guess) {
      const least = tokens(guess());
      found = each(found, least, Math.max);
    }
    if (found || model) done({ id, model, ...found });
  }
}

// ---- the rows ----

const BY = { day: "to_char(at at time zone 'UTC', 'YYYY-MM-DD')", person: 'user_id', team: 'team_id', project: 'project', ticket: 'ticket', chat: 'chat', agent: 'agent', model: 'model' };
const text = (v, most = 200) => String(v || '').slice(0, most);
const PRICE = ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h'];
// for a model with no price: the highest listed, so that not knowing it is never the cheaper way
const DEAREST = Object.fromEntries(PRICE.map((k) => [k, Math.max(...Object.values(PRICES).map((p) => p[k] || 0))]));
// the most of one kind that one report from a workspace is believed for
const MOST = 50_000_000;

export function createSpend({ db }) {
  let chain = Promise.resolve();
  let recorded = null; // see onRecorded
  // one after another, so two reports of a chat never read the same mark
  const later = (work) => (chain = chain.then(work).catch((e) => console.error(`usage: ${e.message}`)));

  const corrections = async (c, org) => Object.fromEntries((await c.query('select model, price from prices where org_id = $1', [org])).rows.map((r) => [r.model, r.price]));

  // `bill`: { by, team, project, ticket, chat, agent, account }; with nobody known it is the owner's
  async function insert(c, bill, rows) {
    if (!rows.length) return;
    const by = bill.by || (await c.query('select user_id from homebot_first_owner()')).rows[0]?.user_id || null;
    const { rows: [{ org }] } = await c.query('select coalesce(homebot_org_of($1), homebot_default_org()) as org', [by]); // for the prices; the row is filed by its person
    if (!org) return; // no accounts yet: there is nobody to count it for
    const corrected = await corrections(c, org);
    for (const r of rows) {
      const trusted = r.request || r.imported; // counted here, not said by a workspace
      const counts = trusted ? tokens(r) : Object.fromEntries(Object.entries(tokens(r)).map(([k, v]) => [k, Math.min(v, MOST)]));
      const price = r.unsplit ? null : priceFor(r.model, corrected) || (r.request ? DEAREST : null);
      // what the agent works out itself (OpenCode, from its own price list) stands in for a price not listed here, up to
      // what the tokens would cost at the dearest
      const said = Number.isFinite(r.cost) && r.cost > 0 ? (trusted ? r.cost : Math.min(r.cost, costOf(DEAREST, counts))) : 0;
      const worked = (spent(counts) ? costOf(price, counts, r.request) : null) ?? (said || null);
      const cost = Number.isFinite(worked) ? worked : null;
      await c.query(`insert into usage (org_id, at, user_id, team_id, project, ticket, chat, agent, model, account,
          input, output, cache_read, cache_write, reasoning, unsplit, cost, sure, price, source, imported)
        values ($1, coalesce($2, now()), $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21) on conflict (org_id, source) do nothing`,
      [org, r.at || null, by, bill.team || null, text(bill.project), text(bill.ticket), text(bill.chat), bill.agent, text(modelName(r.model)), bill.account || '',
        counts.input, counts.output, counts.cacheRead, counts.cacheWrite, counts.reasoning, n(r.unsplit), cost, cost === null ? 'unknown' : 'estimate',
        cost !== null && price && spent(counts) ? price : null, text(r.source || crypto.randomUUID(), 300), !!r.imported]);
    }
  }

  const marked = async (c, key) => (await c.query('select counts from usage_marks where key = $1', [key])).rows[0]?.counts;
  const mark = (c, key, counts) => c.query('insert into usage_marks (key, counts) values ($1, $2) on conflict (key) do update set counts = $2', [key, JSON.stringify(counts)]);

  return {
    saved: () => chain,
    // fn(bill) after use is written: budgets.js
    onRecorded(fn) { recorded = fn; },
    add: (bill, rows) => later(async () => { await db.service((c) => insert(c, bill, rows)); await recorded?.(bill); }),
    // `session`: Claude's id of the chat; `skip`: the key is a shared one, which the proxy counts
    claude: (bill, session, report, skip = false) => later(async () => {
      await db.service(async (c) => {
        const key = `claude:${bill.by || ''}:${session}`; // a workspace names the session, so each person has their own
        const found = claudeRows(report, await marked(c, key));
        await mark(c, key, found.mark);
        if (!skip) await insert(c, bill, found.rows);
      });
      if (!skip) await recorded?.(bill);
    }),

    // what was used per day before turns were counted (usage-history.js), for the owner; taken in once
    // Read outside the queue: it takes minutes on a long history, and turns are recorded meanwhile.
    async bringIn(read) {
      try {
        const done = await db.service(async (c) => !!(await marked(c, 'history')) || !(await c.query('select user_id from homebot_first_owner()')).rows.length);
        if (done) return;
        const { days, problem } = await read();
        await later(() => db.service(async (c) => {
          const { rows: [{ first }] } = await c.query("select to_char(min(at) at time zone 'UTC', 'YYYY-MM-DD') as first from usage where not imported");
          for (const d of days.filter((x) => !first || x.day < first)) {
            for (const agent of ['claude', 'codex', 'opencode']) {
              if (!d[agent]) continue;
              await insert(c, { agent, account: 'server' }, [{ at: `${d.day}T12:00:00Z`, unsplit: d[agent], imported: true, source: `history:${agent}:${d.day}`,
                ...(agent === 'opencode' && !d.unpriced ? { cost: d.cost } : {}) }]);
            }
          }
          if (!problem) await mark(c, 'history', {});
        }));
      } catch (e) { console.error(`usage history: ${e.message}`); }
    },

    // what `who` may see, in all or split `by` (a way of BY, or two), from `since`, of some tickets or one chat. Money
    // is told apart by how sure it is; `unknown` counts the rows that have none. null: nothing of that kind.
    totals: (who, { by = '', since = 0, tickets = null, chat = '' } = {}) => db.as(who, async (c) => {
      const ways = [by].flat().filter(Boolean);
      if (!ways.every((w) => Object.hasOwn(BY, w))) throw fail(400, 'Unknown way of splitting usage.');
      const keys = ways.map((w, i) => `coalesce(${BY[w]}::text, '') as "${i ? 'key2' : 'key'}"`);
      return (await c.query(`select ${keys.join(', ') || `'' as key`}, count(*)::int as rows, sum(input)::float as input, sum(output)::float as output,
          sum(cache_read)::float as "cacheRead", sum(cache_write)::float as "cacheWrite", sum(reasoning)::float as reasoning, sum(unsplit)::float as unsplit,
          sum(cost)::float as cost, sum(cost) filter (where sure = 'exact')::float as exact, sum(cost) filter (where sure = 'estimate')::float as estimate,
          count(*) filter (where sure = 'unknown')::int as unknown
        from (select * from usage union all select * from homebot_team_usage(to_timestamp($1))) u
        where at >= to_timestamp($1) and ($2::text[] is null or ticket = any($2)) and ($3 = '' or chat = $3)
        group by ${ways.map((_, i) => i + 1).join(', ') || '1'} order by ${ways.map((_, i) => i + 1).join(', ') || '1'}`, [since / 1000, tickets, chat])).rows;
    }),

    // the price list in use, by model
    prices: (who) => db.as(who, async (c) => {
      const corrected = await corrections(c, who.org);
      return { ...PRICES, ...Object.fromEntries(Object.entries(corrected).map(([model, p]) => [model, { ...p, corrected: true }])) };
    }),
    setPrice: (who, b) => db.as(who, async (c) => {
      const model = modelName(b.model).trim();
      if (!model || model.length > 200) throw fail(400, 'Which model?');
      if (!(await c.query('select homebot_admin() as yes')).rows[0].yes) throw fail(403, 'Only an administrator can do that.');
      if (b.remove) return void await c.query('delete from prices where model = $1', [model]);
      if (!PRICE.every((k) => Number.isFinite(b[k]) && b[k] >= 0 && b[k] <= 100_000)) throw fail(400, 'Every price is a number of dollars for a million tokens, 0 or more.');
      const price = { ...Object.fromEntries(PRICE.map((k) => [k, b[k]])), source: text(b.source, 300) || 'Set by an administrator', asOf: new Date().toISOString().slice(0, 10) };
      await c.query('insert into prices (org_id, model, price, updated_by) values ($1, $2, $3, $4) on conflict (org_id, model) do update set price = $3, updated_by = $4',
        [who.org, model, JSON.stringify(price), who.user]);
    }),
  };
}

// ---- whose it is ----

const VENDOR = { claude: () => 'anthropic', codex: () => 'openai', opencode: (model) => String(model).split('/')[0] };
const given = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v));

// Puts each report beside the person, team, project and ticket it was made for, as the service knows them.
export function createBilling({ spend, hub, workspace, tasks = null, projectTeam = () => '' }) {
  function billOf(chat) {
    const session = chat.key ? workspace.sessionOf?.(chat.key) : null;
    const owner = { ...given(chat.owner), ...given(chat.key && workspace.chatOwner?.(chat.key)) };
    // kept on the chat, as a session that is closed no longer says which project it was in
    const bill = (chat.bill = { ...chat.bill, ...given({ by: owner.by, team: owner.team, project: session?.project || owner.work || owner.project, ticket: session?.ticket || tasks?.ticketOf?.(chat.key) }) });
    // whoever sent the message being answered pays for it, also in a colleague's ticket chat
    const sender = chat.sender || (chat.key && hub.senderOf?.(chat.key));
    return { by: '', project: '', ticket: '', ...bill, ...(sender ? { by: sender } : {}), team: projectTeam(bill.project) || bill.team || '' };
  }
  // whose a request at the model proxy is. `use`: the account and what its pipe was opened for: the person, and the
  // team and project whose key it may hold. A workspace can say anything, so what a request says it is from only
  // names the chat, and only one of that person's with that same team and project.
  function proxied({ agent, kind, owner = {} }, session) {
    const pinned = { team: owner.team || '', project: owner.work || owner.project || '' };
    const fits = (key, chat = { key, owner: { by: owner.by } }) => {
      if ((workspace.chatOwner?.(key)?.by || chat.owner?.by) !== owner.by) return null;
      const bill = billOf(chat);
      return bill.team === pinned.team && bill.project === pinned.project ? bill : null;
    };
    let key = /^[\w-]{1,100}$/.test(session || '') ? `${agent}:${session}` : '';
    let bill = key && workspace.chatOwner?.(key)?.by === owner.by ? fits(key) : null; // a named chat is one already kept
    // shortcut: an agent that names no chat is counted to one only while that person has just one replying
    if (!bill) {
      const all = hub.replying(agent).filter((c) => fits(c.key, c));
      key = all.length === 1 ? all[0].key : '';
      if (key) bill = fits(key, all[0]);
    }
    bill ||= { ...billOf({ key: '', owner }), ...pinned };
    return { ...bill, by: bill.by || owner.by, chat: key || (owner.app ? `app:${owner.app}` : ''), agent, account: kind };
  }
  return {
    // a chat's turn (hub.js). With a shared key the proxy counts, and what the agent says of that provider is left out.
    turn(chat, event) {
      const bill = { ...billOf(chat), chat: chat.key, agent: chat.provider, account: chat.paid?.kind || 'server' };
      const shared = (model) => !!chat.paid?.proxied?.includes(VENDOR[chat.provider]?.(model));
      if (event.claude) return void spend.claude(bill, event.session || chat.key.slice(7), event.claude, shared());
      const rows = (event.rows || []).filter((r) => !shared(r.model));
      if (rows.length) spend.add(bill, rows);
    },
    // one question (helpers.js). `owner`: who it was for; `app`: the app that asked
    question({ by, team, project, app } = {}, agent, account, rows) {
      if (account === 'proxied') return; // the proxy counted it
      spend.add({ by, team: team || projectTeam(project), project, chat: app ? `app:${app}` : '', agent, account }, rows);
    },
    // one request the model proxy passed on
    request(use, { session, id, ...counts }) {
      spend.add(proxied(use, session), [{ ...counts, source: `proxy:${id || crypto.randomUUID()}`, request: true }]);
    },
    proxied,
    billOf,
  };
}

// what `claude -p --output-format json` prints: the answer and what it used. Anything else is the answer itself.
export function oneAnswer(out) {
  let result;
  try { result = JSON.parse(out); } catch {}
  if (result?.type !== 'result') return { text: out.trim(), rows: [] };
  const rows = Object.entries(claudeCounts(result.modelUsage)).map(([model, c]) => ({ model, ...c, source: `claude:${result.uuid || crypto.randomUUID()}:${model}` }));
  return { text: String(result.result || '').trim(), rows, error: result.is_error ? String(result.result || result.subtype || 'Claude did not answer.') : '' };
}
