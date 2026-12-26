// Tells your phone when a chat needs you or has finished, through the same ntfy topic tmuxlab uses.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hide } from './hide.js';

const settingsFile = () => path.join(process.env.TMUXLAB_HOME || path.join(os.homedir(), '.config', 'tmuxlab'), 'settings.json');
export function topic() {
  try { const url = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).ntfy; return /^https?:\/\//.test(url) ? url : ''; } catch { return ''; }
}

export async function notify({ kind, title: heading, text: said }, send = fetch, url = topic()) {
  if (!url) return false;
  const title = hide(heading), text = hide(said || ''); // hidden before any cut, so no half of a secret is left
  const latin1 = (s) => String(s).replace(/[^\x20-\x7e]/g, '').slice(0, 100);
  const r = await send(url, { method: 'POST', body: text.slice(0, 300) || title,
    headers: { Title: latin1(kind === 'needs' ? `Needs you: ${title}` : kind === 'failed' ? `App failed: ${title}` : kind === 'broke' ? `Failed: ${title}` : `Done: ${title}`), Tags: kind === 'needs' ? 'raising_hand' : kind === 'failed' || kind === 'broke' ? 'warning' : 'white_check_mark', Priority: kind === 'done' ? '3' : '4' } });
  return r.ok;
}
