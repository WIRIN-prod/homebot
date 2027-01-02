// What to show for an answer that is an error: its sentence. The request's id, which finds its trace, log lines and audit row, is kept for
// "Copy error details" (app/ui/forms.js).
const requests = new Map(); // a sentence and the newest request it came from
export const said = (data, otherwise) => {
  const text = data?.error || otherwise;
  if (requests.size > 50) requests.clear();
  if (data?.request) requests.set(text, data.request); else requests.delete(text);
  return text;
};
export const requestOf = (text) => requests.get(text);
// too long to show at once
export const isLong = (m) => typeof m === 'string' && (m.length > 120 || m.includes('\n'));
