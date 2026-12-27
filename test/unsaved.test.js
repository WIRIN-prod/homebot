const test = require('node:test');
const assert = require('node:assert/strict');

test('leaving: at once with nothing unsaved, else only after Leave', async () => {
  const { mayLeave, unsaved, isUnsaved, asker } = await import('../lib/unsaved.js');
  const asked = [];
  asker((q) => asked.push(q));
  let went = 0, stayed = 0;
  const go = () => went++, stay = () => stayed++;

  mayLeave(go);
  assert.deepEqual([went, asked.length], [1, 0], 'no question, no tick in between');

  unsaved(true);
  mayLeave(go, stay);
  mayLeave(go, stay); // a second move while the question is open
  assert.deepEqual([went, asked.length], [1, 1]);
  assert.equal(asked[0].action, 'Leave without saving');
  assert.equal(asked[0].cancel, 'Stay');

  asked[0].no();
  assert.deepEqual([went, stayed, isUnsaved()], [1, 1, true], 'stay keeps the text');

  mayLeave(go, stay);
  asked[1].run();
  asked[1].no(); // the dialog closes after its action
  assert.deepEqual([went, stayed, isUnsaved()], [2, 1, false]);
});
