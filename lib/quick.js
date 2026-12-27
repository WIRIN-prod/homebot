// Quick commands: saved terminal commands and chat messages. The service checks them when saved, the screens
// again before typing one.
export const QUICK_MAX = 30;
// control characters, line separators, and the marks that make a line read other than it runs
const HIDDEN = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

export const oneLine = (text) => typeof text === 'string' && !HIDDEN.test(text);

// what is wrong with one, in words; '' when nothing is
export function quickProblem({ label, kind, text } = {}) {
  if (typeof label !== 'string' || !label.trim() || label.trim().length > 40 || !oneLine(label)) return 'Give it a label of up to 40 characters.';
  if (kind !== 'terminal' && kind !== 'chat') return 'Choose a terminal command or a chat message.';
  if (typeof text !== 'string' || !text.trim() || text.length > 1000) return 'Write the command or message, up to 1000 characters.';
  if (kind === 'terminal' && !oneLine(text)) return 'A terminal command is one line, without control characters.';
  if (kind === 'chat' && !oneLine(text.replace(/[\n\t]/g, ' '))) return 'The message cannot hold control characters.';
  return '';
}
