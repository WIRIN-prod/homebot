// Which agents have something to work with here, so a new chat does not start on one that does not.
// It only looks at what is on disk and in the environment: no agent is started.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLAUDE_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'];
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

export function readyAgents({ env = process.env, home = os.homedir(), platform = process.platform, opencode = null } = {}) {
  const claude = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), codex = env.CODEX_HOME || path.join(home, '.codex');
  let settings = {};
  try { settings = JSON.parse(read(path.join(claude, 'settings.json'))) || {}; } catch {}
  return [
    // shortcut: macOS keeps Claude's sign-in in the keychain, so there it always counts; ask `claude auth status` if that misleads
    (platform === 'darwin' || fs.existsSync(path.join(claude, '.credentials.json')) || settings.apiKeyHelper || CLAUDE_ENV.some((k) => env[k] || settings.env?.[k])) && 'claude',
    (env.OPENAI_API_KEY || fs.existsSync(path.join(codex, 'auth.json')) || /^\s*model_provider\s*=/m.test(read(path.join(codex, 'config.toml')))) && 'codex',
    opencode?.installed() && 'opencode',
  ].filter(Boolean);
}
