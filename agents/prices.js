// List prices in US dollars for a million tokens, standard tier, as the providers' own pages gave them on `asOf`.
// An administrator can correct one (spend.js); a row of usage keeps the price it was made with.
// shortcut: no fast, batch or regional rates, which no report from an agent tells apart
export const asOf = '2026-12-24';
const ANTHROPIC = 'https://platform.claude.com/docs/en/about-claude/pricing';
const OPENAI = 'https://developers.openai.com/api/docs/pricing';

// input, 5-minute cache write, 1-hour cache write, cache read, output
const rates = ([input, cacheWrite, cacheWrite1h, cacheRead, output]) => ({ input, cacheWrite, cacheWrite1h, cacheRead, output });
const price = (source, list, long) => ({ source, asOf, ...rates(list), ...(long ? { long: { over: long[0], ...rates(long.slice(1)) } } : {}) });
const claude = (list, long) => price(ANTHROPIC, list, long);
// OpenAI: input, cached input, output, and the 30-minute and 12-hour cache writes where it charges for them
const gpt = (input, cached, output, write = [input, input], long) =>
  price(OPENAI, [input, write[0], write[1], cached, output], long && [272_000, long[0], long[3]?.[0] ?? long[0], long[3]?.[1] ?? long[0], long[1], long[2]]);

export const PRICES = {
  'claude-fable-5-2': claude([8, 10, 16, 0.2, 40]),
  'claude-fable-5-1': claude([10, 12.5, 20, 0.25, 50]),
  'claude-fable-5': claude([10, 12.5, 20, 1, 50]),
  'claude-opus-5-6': claude([4, 5, 8, 0.2, 20]),
  'claude-opus-5-5': claude([4, 5, 8, 0.2, 20]),
  'claude-opus-5': claude([5, 6.25, 10, 0.5, 25]),
  'claude-opus-4-8': claude([5, 6.25, 10, 0.5, 25]),
  'claude-opus-4-7': claude([5, 6.25, 10, 0.5, 25]),
  'claude-opus-4-6': claude([5, 6.25, 10, 0.5, 25]),
  'claude-opus-4-5': claude([5, 6.25, 10, 0.5, 25]),
  'claude-sonnet-5-6': claude([2, 2.5, 4, 0.1, 10]),
  'claude-sonnet-5-5': claude([2, 2.5, 4, 0.1, 10]),
  'claude-sonnet-5': claude([2, 2.5, 4, 0.2, 10]),
  'claude-sonnet-4-6': claude([3, 3.75, 6, 0.3, 15]),
  'claude-sonnet-4-5': claude([3, 3.75, 6, 0.3, 15]),
  'claude-haiku-5-5': claude([0.1, 0.125, 0.2, 0.01, 0.5], [100_000, 0.5, 0.625, 1, 0.05, 2.5]),
  'claude-haiku-4-5': claude([1, 1.25, 2, 0.1, 5]),
  'gpt-6.3-astra': gpt(8, 0.4, 40, [10, 20], [16, 0.8, 60, [20, 40]]),
  'gpt-6.2-astra': gpt(8, 0.4, 40, [10, 20], [16, 0.8, 60, [20, 40]]),
  'gpt-6-astra': gpt(10, 1, 50, [12.5, 25], [20, 2, 75, [25, 50]]),
  'gpt-6.2-sol': gpt(2, 0.1, 10, [2.5, 5], [4, 0.2, 15, [5, 10]]),
  'gpt-6.1-sol': gpt(2, 0.1, 10, [2.5, 5], [4, 0.2, 15, [5, 10]]),
  'gpt-6-sol': gpt(2, 0.2, 10, [2.5, 5], [4, 0.4, 15, [5, 10]]),
  'gpt-6.1-terra': gpt(1, 0.05, 5, [1.25, 2.5], [2, 0.1, 7.5, [2.5, 5]]),
  'gpt-6-luna': gpt(0.1, 0.01, 0.5, [0.125, 0.25], [0.2, 0.02, 0.75, [0.25, 0.5]]),
  'gpt-5.6-sol': gpt(5, 0.5, 30, [6.25, 12.5], [10, 1, 45, [12.5, 25]]),
  'gpt-5.6-terra': gpt(2, 0.2, 12, [2.5, 5], [4, 0.4, 18, [5, 10]]),
  'gpt-5.6-luna': gpt(0.2, 0.02, 1.2, [0.25, 0.5], [0.4, 0.04, 1.8, [0.5, 1]]),
  'gpt-5.5': gpt(5, 0.5, 30, undefined, [10, 1, 45]),
  'gpt-5.5-pro': gpt(30, 30, 180, undefined, [60, 60, 270]),
  'gpt-5.4': gpt(2.5, 0.25, 15, undefined, [5, 0.5, 22.5]),
  'gpt-5.4-pro': gpt(30, 30, 180, undefined, [60, 60, 270]),
  'gpt-5.4-mini': gpt(0.75, 0.075, 4.5),
  'gpt-5.4-nano': gpt(0.2, 0.02, 1.25),
  'gpt-5.3-codex': gpt(1.75, 0.175, 14),
  'gpt-5.2': gpt(1.75, 0.175, 14),
  'gpt-5.2-pro': gpt(21, 21, 168),
  'gpt-5.1': gpt(1.25, 0.125, 10),
  'gpt-4.1': gpt(2, 0.5, 8),
  'gpt-4.1-mini': gpt(0.4, 0.1, 1.6),
  'gpt-4o': gpt(2.5, 1.25, 10),
  'gpt-4o-mini': gpt(0.15, 0.075, 0.6),
};
