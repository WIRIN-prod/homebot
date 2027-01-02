// The three agents inside workspaces (HOMEBOT_WORKSPACES=on): the same providers as on this server, with their
// processes started through the workspace's runner and what they read from files read there.
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { OpenCode } from '@opencode/client';
import { createAccounts, createBack, KEY_NAMES, UPSTREAM } from './agent-accounts.js';
import { fail } from './check.js';
import { claudeProvider, terminalEnv } from './claude.js';
import { codexEnvOverrides, codexProvider, rpc } from './codex.js';
import { opencodeProvider } from './opencode.js';
import { oneAnswer } from './spend.js';
import { BRIDGE } from './runner.js';

const HOME = '/home/homebot', CODE = '/opt/homebot/agents';
const AGENTS = ['claude', 'codex', 'opencode'];
const SIGN_IN = { claude: { in: ['auth', 'login', '--claudeai'], out: ['auth', 'logout'] }, codex: { in: ['login', '--device-auth'], out: ['logout'] } };
const BEFORE = 'This chat is from before workspaces: it can be read, not continued.';
// only what is about Claude: nothing else of this service's environment reaches a workspace
const claudeOnly = (env) => Object.fromEntries(Object.entries(env || {}).filter(([k, v]) => v !== undefined && /^(ANTHROPIC|CLAUDE|DISABLE|MCP|MAX|API)_/.test(k)));
const plain = (text) => text.replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '');

export function createSpaceAgents({ upstream = { anthropic: process.env.HOMEBOT_ANTHROPIC_URL || UPSTREAM.anthropic, openai: process.env.HOMEBOT_OPENAI_URL || UPSTREAM.openai } } = {}) {
  let deps = null; // the server's: connect()
  const pool = new Map(), signins = new Map();

  // whose a chat is -> its workspace, and whose keys it may use
  async function where(owner) {
    if (!deps) throw fail(503, 'Workspaces are not ready.');
    if (!owner?.by) throw fail(409, BEFORE);
    const org = await deps.orgOf(owner.by);
    if (!org) throw fail(403, 'Whoever this is for may no longer use Homebot.');
    const who = { org, user: owner.by };
    const team = owner.work ? deps.projectTeam(owner.work) : null;
    const space = deps.spaces.of(who, team ? { project: owner.work, team } : null);
    return { who, space, team: team || owner.team || (owner.project && deps.projectTeam(owner.project)) || '', shared: !!(team || owner.shared) };
  }
  const placeOf = (name, id) => deps.placeOf(`${name}:${id}`);

  async function account(agent, owner) {
    const at = await where(owner);
    const signedIn = agent !== 'opencode' && !at.shared && (await at.space.signedIn())[agent] === true;
    // what the organisation and the team give every agent: added here, so nobody in the workspace can change it
    const given = await deps.defaults?.(at.who, at.team) || { rules: '', mcp: {} };
    return { ...at, given, account: await deps.accounts.pick({ who: at.who, team: at.team, shared: at.shared, agent, signedIn }) };
  }
  // `use`: whose the requests are, for what a shared key spends
  const backFor = (space, account, token, use) => createBack({ token, keys: account.proxy, current: account.current, upstream, self: deps.self, mine: (pass) => deps.mine(pass, space.id),
    spent: use && ((counts) => deps.spent?.({ ...use, kind: account.kind }, counts)),
    full: use && ((session) => deps.full?.({ ...use, kind: account.kind }, session)) });
  const paid = (use) => ({ kind: use.kind, proxied: Object.keys(use.proxy) });

  // ---- Claude: one process for each chat ----

  // what a pipe's requests are billed by: the person, and the team and project its key was picked for
  const payer = (owner, team) => ({ ...owner, team: team || '' });

  async function claudeMachine(cwd, setup, owner, noChat = false) {
    const { space, account: use, given, team } = await account('claude', owner);
    // asking about usage opens no chat, so nothing of a folder is read for it
    const found = noChat ? { denies: [], mcp: {}, memory: {}, commands: [] } : await space.claudeSetup(cwd, setup);
    const token = crypto.randomBytes(24).toString('base64url');
    const pipe = await space.pipe(backFor(space, use, token, { agent: 'claude', owner: payer(owner, team) }));
    const env = use.keys.anthropic ? { ANTHROPIC_API_KEY: use.keys.anthropic }
      : use.proxy.anthropic ? { ANTHROPIC_API_KEY: token, ANTHROPIC_BASE_URL: `${pipe.url}/model/anthropic` } : {};
    return {
      account: use.label, paid: paid(use), given, untrusted: found.untrusted,
      options: { env, settingsDelivery: 'initialize', pathToClaudeCodeExecutable: '/usr/local/bin/claude', spawnClaudeCodeProcess: (o) => pipe.spawn({ cmd: 'claude', args: o.args, cwd: o.cwd, env: claudeOnly(o.env) }) },
      tools: (terminal, kind) => ({ type: 'stdio', command: 'node', args: [`${CODE}/terminal-mcp.js`], env: terminalEnv({ ...terminal, url: pipe.url, kind }) }),
      denies: (command) => deps.denied(found.denies, command), mcp: () => found.mcp, memory: found.memory, commands: () => found.commands,
      // a picture attached to a message, read from the workspace's own files
      async picture(file) {
        const found = await space.library({ kind: 'asset', path: path.posix.relative(HOME, file) });
        if (!found.body) return null;
        const parts = [];
        let size = 0;
        for await (const part of found.body) { if ((size += part.length) > 5_000_000) return null; parts.push(part); if (size >= found.size) break; }
        return Buffer.concat(parts).toString('base64');
      },
      done: () => pipe.close(),
    };
  }
  const claude = claudeProvider(undefined, { home: HOME, machine: claudeMachine });

  // ---- Codex and OpenCode: one server for each workspace and account, gone with its last chat ----

  async function codexServer(space, use, shared, given, owner) {
    const token = crypto.randomBytes(24).toString('base64url');
    const sandbox = (await space.runtime()) === 'runsc';
    const key = use.keys.openai || (use.proxy.openai && token);
    const set = (k, v) => ['-c', `${k}=${JSON.stringify(v)}`];
    // not its sign-in but a key: a provider of its own, at the provider itself or at this workspace's way to Homebot
    const own = key ? [...set('model_provider', 'homebot'), ...set('model_providers.homebot.name', 'Homebot'),
      ...set('model_providers.homebot.base_url', use.keys.openai ? `${UPSTREAM.openai}/v1` : '{back}/model/openai/v1'),
      ...set('model_providers.homebot.env_key', 'HOMEBOT_MODEL_KEY'), ...set('model_providers.homebot.wire_api', 'responses')] : [];
    for (const [name, s] of Object.entries(given.mcp)) {
      const at = `mcp_servers.${name}`;
      own.push(...(s.url ? [...set(`${at}.url`, s.url), ...Object.entries(s.headers).flatMap(([k, v]) => set(`${at}.http_headers.${k}`, v))]
        : [...set(`${at}.command`, s.command), ...set(`${at}.args`, s.args), ...Object.entries(s.env).flatMap(([k, v]) => set(`${at}.env.${k}`, v))]));
    }
    let pipe = null;
    const getPipe = async () => (pipe ||= await space.pipe(backFor(space, use, token, { agent: 'codex', owner })));
    const server = rpc(async () => {
      await getPipe();
      const child = pipe.spawn({ cmd: 'codex', args: ['app-server', ...own], env: key ? { HOMEBOT_MODEL_KEY: key } : {} });
      child.stderr.resume();
      await child.started;
      return child;
    });
    server.sdkWorker = async () => {
      await getPipe();
      const child = pipe.spawn({ cmd: 'node', args: [`${CODE}/codex-sdk-runner.js`], env: key ? { HOMEBOT_MODEL_KEY: key } : {} });
      child.stderr.resume();
      await child.started;
      return child;
    };
    server.sdkConfig = async ({ terminal, setup }) => {
      await getPipe();
      const config = own.filter((_, i) => i % 2 === 1).map((entry) => entry.replaceAll('{back}', pipe.url));
      const rules = [given.rules, setup?.system].filter(Boolean).join('\n\n');
      if (rules) config.push(`developer_instructions=${JSON.stringify(rules)}`);
      if (terminal) {
        config.push(`mcp_servers.homebot.command=${JSON.stringify('node')}`, `mcp_servers.homebot.args=${JSON.stringify([`${CODE}/terminal-mcp.js`])}`,
          ...codexEnvOverrides({ ...terminal, url: pipe.url }), 'mcp_servers.homebot.default_tools_approval_mode="approve"', 'mcp_servers.homebot.tool_timeout_sec=86400');
      }
      return config;
    };
    server.sandbox = sandbox;
    server.rules = given.rules;
    const close = () => { server.close(); pipe?.close(); };
    return { provider: codexProvider(server), close, note: sandbox ? '' : ' · Codex’s own sandbox is off here; the workspace’s walls are what protect you' };
  }

  function opencodeAt(space, use, shared, given = { rules: '', mcp: {} }, owner = null) {
    const token = crypto.randomBytes(24).toString('base64url'), password = crypto.randomBytes(32).toString('base64url');
    const listeners = new Set(), abort = new AbortController();
    let pipe = null, starting = null;
    // each server's own, beside the one the plugin's key files are in: two servers must not take each other's address
    const bridge = BRIDGE.replace(/\.json$/, `-${token.slice(0, 8)}.json`);
    async function start() {
      pipe = await space.pipe(backFor(space, use, token, owner && { agent: 'opencode', owner }));
      const providers = Object.fromEntries(Object.keys(KEY_NAMES).filter((v) => use.keys[v] || use.proxy[v])
        .map((v) => [v, { settings: use.keys[v] ? { apiKey: use.keys[v] } : { apiKey: token, baseURL: `{back}/model/${v}/v1` } }]));
      const child = pipe.spawn({
        cmd: 'opencode', args: ['serve', '--hostname', '127.0.0.1', '--port', '{port}', '--log-level', 'fatal'], cwd: HOME,
        write: [{ file: bridge, text: JSON.stringify({ url: '{back}' }) }],
        env: { OPENCODE_PASSWORD: password, OPENCODE_DISABLE_FREE_MODELS: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
          OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugins: [{ package: `${CODE}/opencode-plugin`, options: { file: `${HOME}/${bridge}` } }], providers,
            ...(Object.keys(given.mcp).length ? { mcp: { servers: Object.fromEntries(Object.entries(given.mcp).map(([name, s]) => [name,
              s.url ? { type: 'remote', url: s.url, headers: s.headers } : { type: 'local', command: [s.command, ...s.args], environment: s.env }])) } } : {}) }) },
      });
      child.stdout.resume(); // never copied anywhere: it can repeat a key
      child.stderr.resume();
      await child.started;
      const headers = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` };
      const client = OpenCode.make({ baseUrl: 'http://opencode.workspace', headers, fetch: (input, init) => pipe.fetch(input, init) });
      // it answers before it is ready, at first with a refusal
      for (const until = Date.now() + 60_000; ;) {
        try { await client.server.info({ signal: AbortSignal.timeout(5000) }); break; } catch (e) {
          if (Date.now() > until || pipe.closed) throw fail(503, `OpenCode did not start in the workspace: ${e.message}`);
          await new Promise((ok) => setTimeout(ok, 200));
        }
      }
      // what was signed into with a subscription is for its owner alone, and only where that is switched on
      if ((shared || !use.allowed) && (await client.credential.list()).some((c) => c.value?.type === 'oauth')) {
        throw fail(403, 'This workspace’s OpenCode holds a subscription sign-in, which may not be used here. Remove it first.');
      }
      let connected;
      const first = new Promise((ok) => { connected = ok; });
      (async () => {
        try {
          for await (const e of client.event.subscribe({ signal: abort.signal })) {
            if (e.type === 'server.connected') connected();
            for (const fn of listeners) try { fn(e); } catch (err) { console.error(err); }
          }
        } catch (e) { if (!abort.signal.aborted) console.error(`OpenCode events: ${e.message}`); }
      })();
      let timer;
      await Promise.race([first, new Promise((ok) => { timer = setTimeout(ok, 5000); })]);
      clearTimeout(timer);
      return client;
    }
    const oc = {
      home: HOME, bridge: true, installed: () => true, rules: given.rules,
      client: () => (starting ||= start().catch((e) => { starting = null; pipe?.close(); throw e; })),
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      async guard(directory) {
        const found = await space.openCodeGuard(directory);
        if (found) throw fail(409, `${found} has its own OpenCode settings, plugins or commands, which can run code or see your keys. Check them, then trust the folder in Settings → OpenCode settings.`);
      },
      writeKey: (session, key) => space.openCodeKey(session, key),
      removeKey: (session) => { space.openCodeKey(session, null).catch(() => {}); },
      image: (file) => pathToFileURL(file).href,
    };
    return { oc, provider: opencodeProvider(oc), close() { abort.abort(); pipe?.close(); }, note: '' };
  }

  // the server for this owner's chats, for as long as `use` runs (and, for a chat, until it closes: `hold`)
  async function served(agent, owner) {
    const { space, account: use, team, shared, given } = await account(agent, owner);
    // changed defaults are a new server: the old one goes with its last chat
    // a shared key is billed by the server's pipe, so a server is for one person, team, project and app
    const project = Object.keys(use.proxy).length ? owner.work || owner.project || '' : '';
    const key = [agent, space.id, use.kind, team, owner.by, project, owner.app || '', JSON.stringify(given)].join(':');
    if (!pool.has(key)) {
      const of = { by: owner.by, team: team || '', project, ...(shared && owner.work ? { work: owner.work } : {}), ...(owner.app ? { app: owner.app } : {}) };
      const made = Promise.resolve(agent === 'codex' ? codexServer(space, use, shared, given, of) : opencodeAt(space, use, shared, given, of))
        .then((server) => Object.assign(server, { users: 0, label: use.label + server.note, paid: paid(use) }));
      pool.set(key, made);
      made.catch(() => pool.delete(key));
    }
    const made = pool.get(key), server = await made;
    server.users++;
    return { server, done() { if (--server.users === 0 && pool.get(key) === made) { pool.delete(key); server.close(); } } };
  }
  async function using(agent, owner, fn) {
    const { server, done } = await served(agent, owner);
    try { return await fn(server.provider, server); } finally { done(); }
  }

  // OpenCode for the set-up screens: the workspace's own files and sign-ins, no chat's keys. Gone when unused.
  const managed = new Map();
  function manage(space) {
    let m = managed.get(space.id);
    if (!m) managed.set(space.id, m = opencodeAt(space, { keys: {}, proxy: {}, allowed: true }, false));
    clearTimeout(m.timer);
    m.timer = setTimeout(() => unmanage(space), 900_000);
    m.timer.unref?.();
    return m;
  }
  function unmanage(space) {
    const m = managed.get(space.id);
    if (!m) return;
    managed.delete(space.id);
    clearTimeout(m.timer);
    m.close();
  }

  // ---- what the hub asks of a provider ----

  function provider(name, more) {
    return {
      copies: true, // the database's copy is written as each reply ends: a sleeping workspace is not woken to read one
      list: async () => deps.listed(name),
      // shortcut: only what Homebot started; chats begun in a workspace's own terminal come with #120
      all: async () => [],
      version: async () => undefined,
      ...more,
    };
  }
  const shared = (name) => provider(name, {
    history: async (id) => using(name, await placeOf(name, id), (p) => p.history(id)),
    fork: async (id, before, cwd) => using(name, await placeOf(name, id), (p) => p.fork(id, before, cwd)),
    catalog: (cwd, owner) => using(name, owner, (p) => p.catalog(cwd)),
    usage: async (owner) => (owner && name === 'codex' ? using(name, owner, (p) => p.usage()) : []),
    async open(args) {
      const { server, done } = await served(name, args.owner || await placeOf(name, args.id));
      try {
        args.emit({ type: 'account', label: server.label, ...server.paid });
        const session = await server.provider.open(args);
        let open = true;
        return { ...session, close() { if (!open) return; open = false; session.close(); done(); } };
      } catch (e) { done(); throw e; }
    },
  });

  const providers = {
    claude: provider('claude', {
      async history(id) { return (await where(await placeOf('claude', id))).space.claudeHistory(id); },
      async fork(id, before, cwd) { return (await where(await placeOf('claude', id))).space.claudeFork(id, before, cwd); },
      catalog: (cwd, owner) => claude.catalog(cwd, owner),
      usage: async (owner) => (owner ? claude.usage(owner) : []),
      open: async (args) => claude.open({ ...args, owner: args.owner || await placeOf('claude', args.id) }),
    }),
    codex: shared('codex'),
    opencode: shared('opencode'),
  };

  // ---- one question, one answer (helpers.js): titles, commit messages, apps that ask ----

  async function askClaude(prompt, { model, system, timeout, owner }) {
    const { space, account: use, team } = await account('claude', owner);
    const token = crypto.randomBytes(24).toString('base64url');
    const pipe = await space.pipe(backFor(space, use, token, { agent: 'claude', owner: payer(owner, team) }));
    try {
      const env = use.keys.anthropic ? { ANTHROPIC_API_KEY: use.keys.anthropic }
        : use.proxy.anthropic ? { ANTHROPIC_API_KEY: token, ANTHROPIC_BASE_URL: `${pipe.url}/model/anthropic` } : {};
      const child = pipe.spawn({ cmd: 'claude', env, args: ['-p', '--output-format', 'json', '--model', model, '--tools', '', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands',
        ...(system ? [`--system-prompt=${system}`] : [])] });
      let out = '', err = '';
      child.stdout.setEncoding('utf8').on('data', (d) => { if (out.length < 4_000_000) out += d; });
      child.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-500); });
      await child.started;
      child.stdin.end(prompt);
      const timer = setTimeout(() => pipe.close(), timeout || 120_000);
      const [code] = await new Promise((ok) => child.once('exit', (...a) => ok(a)));
      clearTimeout(timer);
      const answer = oneAnswer(out);
      if (!use.proxy.anthropic) deps.question?.(owner, 'claude', use.kind, answer.rows);
      if (code !== 0 || answer.error) throw fail(502, plain(err || answer.error || out).slice(0, 300) || 'Claude did not answer.');
      return answer.text;
    } finally { pipe.close(); }
  }

  // ---- a person's own sign-in, run by the agent's own program in their workspace ----

  const signin = {
    async status(who) {
      const found = await deps.spaces.of(who).signedIn();
      const running = Object.fromEntries(Object.keys(SIGN_IN).map((a) => [a, signins.get(`${who.user}:${a}`)]).filter(([, s]) => s)
        .map(([a, s]) => [a, { output: plain(s.output).slice(-3000), done: s.done, failed: s.failed }]));
      return { signedIn: found, running, allowed: await deps.accounts.personalAllowed(who) };
    },
    async start(who, agent) {
      if (!Object.hasOwn(SIGN_IN, agent)) throw fail(400, 'Only Claude and Codex are signed in here. For OpenCode, add an API key.');
      signins.get(`${who.user}:${agent}`)?.end();
      const pipe = await deps.spaces.of(who).pipe();
      const child = pipe.spawn({ cmd: agent, args: SIGN_IN[agent].in, env: { BROWSER: 'true' } });
      const s = { output: '', done: false, failed: false, child, end: () => { clearTimeout(timer); pipe.close(); } };
      const timer = setTimeout(() => pipe.close(), 15 * 60_000);
      timer.unref?.();
      for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d) => { s.output = (s.output + d).slice(-8000); });
      child.once('exit', (code) => { s.done = true; s.failed = code !== 0; clearTimeout(timer); pipe.close(); });
      signins.set(`${who.user}:${agent}`, s);
      await child.started;
    },
    // what the sign-in asks to be pasted: it goes to that program and nowhere else
    code(who, agent, code) {
      const s = signins.get(`${who.user}:${agent}`);
      if (!s || s.done) throw fail(409, 'That sign-in is over. Start it again.');
      if (typeof code !== 'string' || !code.trim() || code.length > 4000 || /[\x00-\x1f\x7f]/.test(code)) throw fail(400, 'Paste the code.');
      s.child.stdin.write(`${code.trim()}\n`);
    },
    async out(who, agent) {
      if (!Object.hasOwn(SIGN_IN, agent)) throw fail(400, 'Unknown agent.');
      this.forget(who.user, agent);
      const pipe = await deps.spaces.of(who).pipe();
      try {
        const child = pipe.spawn({ cmd: agent, args: SIGN_IN[agent].out });
        child.stdout.resume(); child.stderr.resume();
        await child.started;
        await new Promise((ok) => child.once('exit', ok));
      } finally { pipe.close(); }
    },
    forget(user, only) {
      for (const agent of only ? [only] : Object.keys(SIGN_IN)) { signins.get(`${user}:${agent}`)?.end(); signins.delete(`${user}:${agent}`); }
    },
  };

  return {
    providers,
    signin,
    manage, unmanage,
    askClaude,
    // OpenCode for one question, for when there is no Claude account
    withOpencode: async (owner, fn) => using('opencode', owner, (p, server) => fn(server.oc, server.paid.proxied.length ? 'proxied' : server.paid.kind)),
    // `spaces`: places.js; `accounts`: createAccounts; `placeOf(key)`: { by, work }; `listed(agent)`: the chats kept;
    // `mine(pass, id)`: whether that chat key is a chat of that workspace; `self()`: this service's address
    connect(given) { deps = given; },
    close() {
      for (const [key, made] of pool) { pool.delete(key); made.then((s) => s.close(), () => {}); }
      for (const s of signins.values()) s.end();
      for (const m of managed.values()) { clearTimeout(m.timer); m.close(); }
      managed.clear();
    },
  };
}
export { createAccounts, AGENTS };
