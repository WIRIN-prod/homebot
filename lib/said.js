// What to show for an answer that is an error: with the request's id, which finds its trace, log lines and audit row.
export const said = (data, otherwise) => `${data?.error || otherwise}${data?.request ? ` (request ${data.request})` : ''}`;
