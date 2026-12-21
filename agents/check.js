// What the service accepts from a request.
import fs from 'node:fs';
import path from 'node:path';

export const MODES = ['ask', 'edits', 'read', 'auto'];
export const modeFits = (provider, mode) => MODES.includes(mode) && (mode !== 'auto' || provider === 'claude'); // no bypass mode
export const EFFORT_RE = /^[a-z]{0,10}$/;
export const MODEL_RE = /^[\w.:-]{1,64}$/;
// what a board step keeps whatever it blocks: Homebot's own tools (ticket_report above all) and the search that may be needed to load them
export const KEEPS = (tool) => /^mcp__(homebot($|__|\()|\*)/i.test(tool) || /^ToolSearch\b/.test(tool);
export const fail = (status, message) => Object.assign(new Error(message), { status });
export const isFolder = (p) => typeof p === 'string' && path.isAbsolute(p) && (() => { try { return fs.statSync(p).isDirectory(); } catch { return false; } })();
