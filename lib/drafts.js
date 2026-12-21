// Unsent text in a chat's message box, kept per session in localStorage so it survives page changes and reloads.
const key = (id) => `homebot-draft-${id}`;
export const DRAFT_MAX = 100_000; // characters; a huge paste must not fill the browser's storage

export function readDraft(id) { try { return localStorage.getItem(key(id)) || ''; } catch { return ''; } }
// empty text removes it; storage that is full or blocked loses the draft, never the typing
export function keepDraft(id, text) {
  try { if (text) localStorage.setItem(key(id), text.slice(0, DRAFT_MAX)); else localStorage.removeItem(key(id)); } catch {}
}
export const dropDraft = (id) => keepDraft(id, '');
