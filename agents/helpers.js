// Homebot's own small uses of a model (the two chats on the board, commit messages, answers for apps): with Claude
// where it is set up, else with OpenCode.
import { execFile, execFileSync } from 'node:child_process';
import os from 'node:os';
import { fail } from './check.js';
import { documents, loaded, named, scrubber, secrets } from './opencode.js';
import { readyAgents } from './ready.js';
import { SET_UP } from './setup-text.js';

export const noModel = () => Object.assign(fail(409, `Neither Claude nor OpenCode is set up. ${SET_UP}`), { setup: true });
const KEPT = 30_000; // how long "is Claude set up" is remembered
const inKeychain = () => { try { execFileSync('security', ['find-generic-password', '-s', 'Claude Code-credentials'], { stdio: 'ignore', timeout: 5000 }); return true; } catch { return false; } };

export function createHelpers({ opencode = null, env = process.env, home = os.homedir(), platform = process.platform, keychain = inKeychain, now = Date.now } = {}) {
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
  const ready = () => [...(claudeReady() ? ['claude'] : []), ...readyAgents({ env, home, platform: 'linux', opencode }).filter((a) => a !== 'claude')];
  const agent = () => (claudeReady() ? 'claude' : opencode?.installed() ? 'opencode' : '');

  const withClaude = (prompt, model, system, timeout) => new Promise((resolve, reject) => execFile(env.CLAUDE_BIN || 'claude',
    ['-p', prompt, '--model', model, '--tools', '', '--no-session-persistence', ...(system ? ['--system-prompt', system] : [])],
    { timeout, maxBuffer: 4_000_000, env: { ...env, CLAUDECODE: '' } }, (e, out) => (e ? reject(e) : resolve(out.trim()))));

  // OpenCode's generate.text does not know the providers in your config files, so the question goes to a session that is
  // made for it, may use nothing, and is removed again. session.generate answers without writing anything into it.
  async function withOpencode(prompt, model, system, timeout) {
    const signal = AbortSignal.timeout(timeout), location = { directory: opencode.home };
    const c = await opencode.client();
    await loaded(c, location);
    // "haiku" asks for a quick one: your small model, when you have set one
    const small = model === 'haiku' && (await documents(c, location)).findLast((d) => d.agents?.title?.model)?.agents.title.model;
    const found = (typeof small === 'string' && named(small)) || (await c.model.default({ location })).data;
    if (!found) throw noModel();
    const scrub = scrubber(await secrets(c, location));
    let sessionID;
    try {
      ({ id: sessionID } = await c.session.create({ location, model: { providerID: found.providerID, id: found.id }, permissions: [{ action: '*', resource: '*', effect: 'deny' }] }, { signal }));
      if (system) await c.experimental.session.instructions.entry.put({ sessionID, key: 'homebot', value: system }, { signal });
      return (await c.session.generate({ sessionID, prompt }, { signal })).text.trim();
    } catch (e) { throw new Error(scrub(e.message)); }
    finally { if (sessionID) await c.session.remove({ sessionID }).catch(() => {}); }
  }

  return {
    agent,
    ready,
    // one question, one answer: no tools, no files, no session
    async ask(prompt, { model = 'sonnet', system = '', timeout }) {
      const who = agent();
      if (!who) throw noModel();
      return (who === 'claude' ? withClaude : withOpencode)(prompt, model, system, timeout);
    },
  };
}
