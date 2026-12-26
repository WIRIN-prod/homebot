// Which account an agent in a workspace uses, and the one place it reaches Homebot from there: its tools, and the
// model provider when the key is a team's or the organisation's, which is added here and never enters a workspace.
// Design: docs/superpowers/specs/2026-12-23-enterprise-design.md ("Agent accounts", "Secrets")
import { fail } from './check.js';
import { same } from './runner.js';
import { meter } from './spend.js';

export const VENDORS = { claude: ['anthropic'], codex: ['openai'], opencode: ['anthropic', 'openai'] };
export const KEY_NAMES = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' };
export const UPSTREAM = { anthropic: 'https://api.anthropic.com', openai: 'https://api.openai.com' };
const NAMED = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };

export function createAccounts({ db, secrets }) {
  // not set: allowed only where there is one person, as before there were accounts
  const personalAllowed = (who) => db.as(who, async (c) => {
    const { rows: [org] } = await c.query('select personal_signin as on from orgs where id = $1', [who.org]);
    return org?.on ?? (await c.query('select count(*)::int as n from users where removed is null')).rows[0].n <= 1;
  });

  return {
    personalAllowed,
    // `who` it is for; `team`: the chat's project's; `shared`: a team's workspace or app, where nobody's own is ever used
    async pick({ who, team = '', shared = false, agent, signedIn = false }) {
      const allowed = !shared && await personalAllowed(who);
      if (allowed && signedIn) return { kind: 'signin', label: 'Your own sign-in', keys: {}, proxy: {}, allowed };
      const owners = [...(shared ? [] : [['own-key', 'Your API key', { kind: 'person' }]]),
        ...(team ? [['team-key', 'The team’s API key', { kind: 'team', owner: team }]] : []), ['org-key', 'The organisation’s API key', { kind: 'org' }]];
      for (const [kind, label, owner] of owners) {
        const found = {}, kept = {};
        const secretOf = (vendor) => ({ ...owner, name: KEY_NAMES[vendor] });
        const read = (vendor) => secrets.read(who, secretOf(vendor), { actor: shared ? 'run' : 'person' });
        for (const vendor of VENDORS[agent]) {
          if (!await secrets.has(who, secretOf(vendor))) continue;
          const at = await secrets.stamp(who, secretOf(vendor));
          found[vendor] = await read(vendor);
          kept[vendor] = { at, value: found[vendor] };
        }
        if (!Object.keys(found).length) continue;
        // a person's own key goes to their workspace; a shared one stays here
        // a shared key, asked for again at each request: whoever left the team, or a removed key, stops at once
        const current = kind === 'own-key' ? null : async (vendor) => {
          const at = await secrets.stamp(who, secretOf(vendor));
          if (!at) return '';
          if (at !== kept[vendor].at) kept[vendor] = { at, value: await read(vendor) };
          return kept[vendor].value;
        };
        return { kind, label, keys: kind === 'own-key' ? found : {}, proxy: kind === 'own-key' ? {} : found, allowed, current };
      }
      // OpenCode keeps what was signed into in its own data, which only it can list
      if (allowed && agent === 'opencode') return { kind: 'signin', label: 'Your own sign-in', keys: {}, proxy: {}, allowed };
      if (signedIn && !shared) throw fail(403, `Using your own ${NAMED[agent]} sign-in from Homebot’s chats is switched off here. Add an API key, or ask an administrator.`);
      throw fail(409, shared ? `No team or organisation API key for ${NAMED[agent]}. An administrator can add one.` : `Connect your ${NAMED[agent]} account first: Account → Agent accounts.`);
    },
  };
}

// ---- what a workspace may ask ----

const TOOLS = /^\/api\/(terminal\/(run|read)|ui\/\w{1,40}|apps\/tool|tickets\/tool|workflows\/tool|ticket-draft\/tool)$/;
// only asking a model: a key opens far more at its provider than that
const MODEL = /^\/model\/(anthropic|openai)(\/v1\/(?:messages(?:\/count_tokens)?|models(?:\/[\w.:-]+)?|responses(?:\/compact)?|chat\/completions))(\?[\w=&.%-]*)?$/;
// what each provider is sent; anything else it offers under these paths reads what others stored
const asks = (method, vendor, path) => (path.startsWith('/v1/models') ? method === 'GET'
  : method === 'POST' && (vendor === 'anthropic' ? path.startsWith('/v1/messages') : !path.startsWith('/v1/messages')));
const PASSED = /^(accept|content-type|user-agent|anthropic-.+|openai-.+|session_id|conversation_id|originator|x-app|x-stainless-.+)$/;
const json = (status, error) => ({ status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ type: 'error', error: { type: 'homebot', message: error } })) });

// `token`: what a shared key is stood in for by, in this one process. `keys`: the shared keys, by vendor.
// `mine(pass)`: whether that chat key is of a chat in this workspace. `self()`: where the agent service listens
// `full(session)`: why a budget lets no more through, or ''
// `current(vendor)`: the key as it is now, or '' once whoever this is for may no longer use it
// `spent(used)`: told what each request to a model used, which is counted here where the workspace cannot change it
export function createBack({ token, keys = {}, mine, self, upstream = UPSTREAM, spent = null, full = null, current = null }) {
  return async ({ method, url, headers, body, signal }) => {
    const bearer = String(headers.authorization || '').replace(/^Bearer /, '');
    if (method === 'POST' && TOOLS.test(url)) {
      if (!await mine(bearer)) return json(401, 'Wrong key.');
      const r = await fetch(`${self()}${url}`, { method, headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body, signal });
      return { status: r.status, headers: { 'content-type': r.headers.get('content-type') || 'application/json' }, body: Buffer.from(await r.arrayBuffer()) };
    }
    const [, vendor, path, query = ''] = url.match(MODEL) || [];
    if (!vendor || !asks(method, vendor, path) || !Object.hasOwn(keys, vendor)) return json(404, 'Homebot does not pass that on.');
    if (!same(headers['x-api-key'] || bearer, token)) return json(401, 'Wrong key.');
    const session = headers['x-claude-code-session-id'] || headers.session_id || headers['session-id'] || headers.conversation_id;
    const key = current ? await current(vendor) : keys[vendor];
    if (!key) return json(403, 'This API key may no longer be used here.');
    const why = method === 'POST' && !path.endsWith('count_tokens') ? await full?.(session) : '';
    if (why) return json(403, why);
    let asked = null, given = body;
    if (method === 'POST') {
      try { asked = JSON.parse(body); } catch {}
      if (!asked || typeof asked !== 'object' || Array.isArray(asked)) return json(400, 'Send the request as a JSON object.');
      // its reply would say nothing of what it used
      if (asked.background) return json(400, 'Background requests are not passed on.');
      if (vendor === 'openai') {
        if (path === '/v1/chat/completions') {
          asked.store = false;
          if (asked.stream) asked.stream_options = { ...asked.stream_options, include_usage: true };
        }
        given = JSON.stringify(asked); // what is sent is what was checked
      }
    }
    const sent = Object.fromEntries(Object.entries(headers).filter(([k]) => PASSED.test(k)));
    if (vendor === 'anthropic') sent['x-api-key'] = key;
    else sent.authorization = `Bearer ${key}`;
    const billed = spent && method === 'POST' && !path.endsWith('count_tokens');
    // for a reply that does not say what it used: the request's length, and all the output it asked for
    const guess = () => ({ input: Math.ceil(Buffer.byteLength(body) / 3),
      output: Math.min(Number(asked.max_tokens || asked.max_output_tokens || asked.max_completion_tokens) || 4096, 128_000) });
    const counts = (used) => spent({ ...used, model: used.model || String(asked.model || ''), session });
    let r;
    try { r = await fetch(`${upstream[vendor]}${path}${query}`, { method, headers: sent, body: method === 'GET' ? undefined : given, signal, redirect: 'error' }); }
    catch (e) {
      if (billed && signal?.aborted) counts(guess()); // given up on while the provider was still answering
      return json(502, `The model provider could not be reached: ${e.cause?.code || e.name}.`);
    }
    // fetch has already undone any compression
    const got = Object.fromEntries([...r.headers].filter(([k]) => !['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'set-cookie'].includes(k)));
    // asking which models there are, or how long a text is, costs nothing
    if (!billed || !r.ok || !r.body) return { status: r.status, headers: got, body: r.body };
    const counted = meter(vendor, r.body, counts, guess);
    counted.cancel = () => r.body.cancel().catch(() => {});
    return { status: r.status, headers: got, body: counted };
  };
}
