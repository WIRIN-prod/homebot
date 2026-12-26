// Homebot's own small uses of a model (the two chats on the board, commit messages, answers for apps): with Claude
// where it is set up, else with OpenCode.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fail } from './check.js';
import { documents, loaded, named, scrubber, secrets } from './opencode.js';
import { readyAgents } from './ready.js';
import { SET_UP } from './setup-text.js';
import { oneAnswer } from './spend.js';

export const noModel = () => Object.assign(fail(409, `Neither Claude nor OpenCode is set up. ${SET_UP}`), { setup: true });
const KEPT = 30_000; // how long "is Claude set up" is remembered
const inKeychain = () => { try { execFileSync('security', ['find-generic-password', '-s', 'Claude Code-credentials'], { stdio: 'ignore', timeout: 5000 }); return true; } catch { return false; } };

// what Claude needs to start and sign in; the service's own keys and settings stay behind
const CHILD_ENV = /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TZ|LANG|LC_\w+|XDG_\w+|(HTTPS?|NO|ALL)_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR)|ANTHROPIC_\w+|CLAUDE_\w+|AWS_\w+|GOOGLE_\w+|GCLOUD_\w+|CLOUD_ML_REGION|VERTEX_\w+)$/i;
const SIGN_IN = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport'];
// The CLI attaches the file an "@path" names. A prompt here holds other people's text (an app's, a diff), so no "@" starts one.
export const noMentions = (text) => String(text).replaceAll('@', '@\u200B');
const only = (vars) => Object.fromEntries(Object.entries(vars || {}).filter(([k]) => CHILD_ENV.test(k)));

// `spaced`: the agents in workspaces (space-agents.js); each question then uses the account of whoever it is for
export function createHelpers({ opencode = null, spaced = null, env = process.env, home = os.homedir(), platform = process.platform, keychain = inKeychain, now = Date.now } = {}) {
  // Installed comes with the Agent SDK, so this is about the sign-in. It never calls Claude: a used-up limit or a refusal
  // is no reason to quietly spend a paid key instead.
  let claude = null, until = 0;
  const claudeReady = () => {
    if (now() >= until) {
      claude = readyAgents({ env, home, platform: 'linux' }).includes('claude') || (platform === 'darwin' && keychain());
      until = now() + KEPT;
    }
    return claude;
  };
  const ready = () => (spaced ? ['claude', 'codex', 'opencode'] : [...(claudeReady() ? ['claude'] : []), ...readyAgents({ env, home, platform: 'linux', opencode }).filter((a) => a !== 'claude')]);
  const agent = () => (spaced || claudeReady() ? 'claude' : opencode?.installed() ? 'opencode' : '');
  let spent = null; // see onUsage
  let budget = null; // see onBudget

  // Your settings files are not loaded (they can allow tools and name MCP servers), so the sign-in part of them is handed over.
  const withClaude = (prompt, model, system, timeout, owner) => new Promise((resolve, reject) => {
    let settings = {};
    try { settings = JSON.parse(fs.readFileSync(path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json'), 'utf8')) || {}; } catch {}
    const signIn = Object.fromEntries(SIGN_IN.filter((k) => settings[k]).map((k) => [k, settings[k]]));
    const child = execFile(env.CLAUDE_BIN || 'claude',
      ['-p', '--output-format', 'json', '--model', model, '--tools', '', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands',
        ...(Object.keys(signIn).length ? ['--settings', JSON.stringify(signIn)] : []), ...(system ? [`--system-prompt=${system}`] : [])],
      { timeout, maxBuffer: 4_000_000, env: { ...only(env), ...only(settings.env) } }, (e, out) => {
        const answer = oneAnswer(String(out || ''));
        if (answer.rows.length) spent?.(owner, 'claude', 'server', answer.rows); // a failed question used what it used
        if (e || answer.error) reject(answer.error ? new Error(answer.error) : e);
        else resolve(answer.text);
      });
    child.stdin.on('error', () => {}); // it ended before reading; the callback above says why
    child.stdin.end(noMentions(prompt)); // never an argument: one that starts with "-" would be read as an option
  });

  // OpenCode's generate.text does not know the providers in your config files, so the question goes to a session that is
  // made for it, may use nothing, and is removed again. session.generate answers without writing anything into it.
  async function withOpencode(prompt, model, system, timeout, owner, oc = opencode, kind = 'server') {
    const signal = AbortSignal.timeout(timeout), location = { directory: oc.home };
    const c = await oc.client();
    const vouch = oc.guard || oc.home;
    await loaded(c, location, vouch);
    // "haiku" asks for a quick one: your small model, when you have set one
    const small = model === 'haiku' && (await documents(c, location, vouch)).findLast((d) => d.agents?.title?.model)?.agents.title.model;
    const found = (typeof small === 'string' && named(small)) || (await c.model.default({ location })).data;
    if (!found) throw noModel();
    const scrub = scrubber(await secrets(c, location, vouch));
    let sessionID;
    try {
      ({ id: sessionID } = await c.session.create({ location, model: { providerID: found.providerID, id: found.id }, permissions: [{ action: '*', resource: '*', effect: 'deny' }] }, { signal }));
      if (system) await c.experimental.session.instructions.entry.put({ sessionID, key: 'homebot', value: system }, { signal });
      let answer;
      try { answer = (await c.session.generate({ sessionID, prompt }, { signal })).text.trim(); }
      finally { // generate says nothing of what it used; the session may, else the question is kept with its cost unknown
        const t = await (async () => (await c.session.get({ sessionID })).tokens)().catch(() => null);
        spent?.(owner, 'opencode', kind, [{ model: `${found.providerID}/${found.id}`, input: t?.input, output: (t?.output || 0) + (t?.reasoning || 0),
          reasoning: t?.reasoning, cacheRead: t?.cache?.read, cacheWrite: t?.cache?.write }]);
      }
      return answer;
    } catch (e) { throw new Error(scrub(e.message)); }
    finally { if (sessionID) await c.session.remove({ sessionID }).catch(() => {}); }
  }

  return {
    agent,
    ready,
    // what a question used (spend.js): fn(owner, agent, account, rows)
    onUsage(fn) { spent = fn; },
    // fn(owner) throws where a budget has no room, else returns what gives its hold back
    onBudget(fn) { budget = fn; },
    // one question, one answer: no tools, no files, no session
    async ask(prompt, { model = 'sonnet', system = '', timeout, for: owner } = {}) {
      const done = await budget?.(owner);
      try {
        if (spaced) {
          try { return await spaced.askClaude(noMentions(prompt), { model, system, timeout, owner }); }
          catch (e) {
            if (e.status !== 409 && e.status !== 403) throw e; // no Claude account: theirs for OpenCode may do
            return await spaced.withOpencode(owner, (oc, kind) => withOpencode(prompt, model, system, timeout || 120_000, owner, oc, kind)).catch(() => { throw e; });
          }
        }
        const who = agent();
        if (!who) throw noModel();
        return await (who === 'claude' ? withClaude : withOpencode)(prompt, model, system, timeout, owner);
      } finally { done?.(); }
    },
  };
}
