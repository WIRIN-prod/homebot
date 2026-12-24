const test = require('node:test');
const assert = require('node:assert/strict');

test('estimated and unknown cost are told apart and never added to the exact', async () => {
  const { costParts, budgetState } = await import('../lib/costs.js');
  assert.deepEqual(costParts({ exact: 1, estimate: 2, unknown: 3 }).map((p) => p.text), ['$1.00', '≈ $2.00 estimated', '3 records of unknown cost']);
  assert.deepEqual(costParts({ exact: null, estimate: null, unknown: 0 }), []);
  assert.deepEqual(budgetState({ money: 10, tokens: 100, warnAt: 80, used: { money: 1, tokens: 90 } }), { percent: 90, state: 'Nearly used up' });
  assert.equal(budgetState({ money: 10, tokens: null, warnAt: 80, used: { money: 10, tokens: 5 } }).state, 'Used up');
});
