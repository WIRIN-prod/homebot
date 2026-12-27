// What the Connectors page says about a row: whether it matches the search and filter, and how its connection is doing.
export function matches(row, q, agent) {
  if (agent && row.agent !== agent) return false;
  const text = [row.name, row.target, row.description].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

// status: what `claude mcp list` or OpenCode says of a server, if it was asked
export function connection(status, error) {
  if (!status || status === 'disabled' || /pending/i.test(status)) return { state: 'Not checked' };
  if (/^connected/i.test(status)) return { state: 'Connected' };
  if (/needs[ _]auth/i.test(status)) return { state: 'Sign-in needed' };
  return { state: 'Failed', reason: error || status.replaceAll('_', ' ') };
}
