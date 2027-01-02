const test = require('node:test');
const assert = require('node:assert/strict');

test('an app’s state and triggers in plain words', async () => {
  const { stateOf, startsBy } = await import('../lib/app-state.js');
  const up = { running: true };
  const say = (a) => stateOf({ ...up, ...a }).word;
  assert.equal(say({}), 'Ready · never run');
  assert.equal(say({ ui: true }), 'Ready');
  assert.equal(say({ last: { state: 'COMPLETED' } }), 'Ready');
  assert.equal(say({ asleep: true, running: false }), 'Sleeping');
  assert.equal(say({ starting: true, running: false }), 'Starting');
  assert.equal(say({ paused: true }), 'Off');
  assert.equal(say({ stopped: 'You stopped it.', running: false }), 'Off');
  assert.equal(say({ notMoved: true, active: false }), 'Off');
  assert.equal(say({ notMoved: true, active: true, running: undefined, last: { state: 'COMPLETED' } }), 'Ready');
  assert.deepEqual(stateOf({ ...up, last: { state: 'FAILED', message: 'boom' } }), { word: 'Failed', tone: 'failed', problem: 'boom' });
  assert.equal(stateOf({ running: false, stopped: 'Too much data.' }).problem, 'Too much data.');
  assert.equal(say({ running: false }), 'Failed');
  assert.equal(startsBy({ schedules: ['0 7 * * *'], hooked: true, ui: true }), 'Every day at 07:00 · Webhook · Its page');
  assert.equal(startsBy({}), 'By hand');
});

test('the approval card’s facts and a build in plain words', async () => {
  const { appFacts, buildWords } = await import('../lib/app-state.js');
  const facts = Object.fromEntries(appFacts({ description: 'Keeps a list', page: true, secrets: ['shop-key'], claude: true, access: ['The printer'] }));
  assert.equal(facts.Runs, 'When you use its page');
  assert.match(facts.Secrets, /shop-key/);
  assert.match(facts.Access, /not your home network · Claude.*The printer/);
  assert.equal(Object.fromEntries(appFacts({})).Secrets, 'None');
  assert.equal(buildWords('running').state, 'running');
  assert.match(buildWords('running').text, /trying it out/); // the stand-in builds too fast for the browser suite to see it
  assert.equal(buildWords('ok', '{\n "passed": true\n}').state, 'ok');
  assert.match(buildWords('ok', '{"passed": false, "output": "FAILED GET /api"}').text, /checks failed/);
  assert.match(buildWords('ok', 'Failed: no docker').text, /did not finish/);
});
