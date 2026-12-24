// How the cost screens write figures. Money of different sureness is written side by side, never as one sum.
export const tokensText = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
export const money = (n) => (n > 0 && n < 0.01 ? 'under $0.01' : `$${n.toFixed(2)}`);

// `f`: { exact, estimate, unknown } as the service gives them; each part says which it is in words, not by colour
export const costParts = ({ exact = null, estimate = null, unknown = 0 }) => [
  ...(exact === null ? [] : [{ kind: 'exact', text: money(exact) }]),
  ...(estimate === null ? [] : [{ kind: 'estimate', text: `≈ ${money(estimate)} estimated` }]),
  ...(unknown ? [{ kind: 'unknown', text: `${unknown} ${unknown === 1 ? 'record' : 'records'} of unknown cost` }] : []),
];

// how far a budget is: the larger of its money and token shares, in words
export function budgetState(b) {
  const share = Math.max(b.money ? b.used.money / b.money : 0, b.tokens ? b.used.tokens / b.tokens : 0);
  const percent = Math.floor(share * 100);
  return { percent, state: share >= 1 ? 'Used up' : percent >= b.warnAt ? 'Nearly used up' : '' };
}
