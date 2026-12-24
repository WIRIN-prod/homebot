// What to show for an answer that is an error: with the request's id, which finds its trace, log lines and audit row.
export const said = (data, otherwise) => `${data?.error || otherwise}${data?.request ? ` (request ${data.request})` : ''}`;
// too long to show at once; the id that `said` adds is not part of what was said
export const isLong = (m) => typeof m === 'string' && (m.replace(/ \(request [\w-]+\)$/, '').length > 120 || m.includes('\n'));
