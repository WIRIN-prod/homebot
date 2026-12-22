// Editing a pipeline's steps. They are kept as the service returns them: the checks first, then the deploy steps, each in order.
const sorted = (steps) => [...steps.filter((s) => s.group === 'check'), ...steps.filter((s) => s.group === 'deploy')];

export function addStep(steps, group, name = '', command = '') {
  let id = 'step', n = 2;
  while (steps.some((s) => s.id === id)) id = `step-${n++}`;
  return sorted([...steps, { id, name, command, group, restarts: false }]);
}

export const setStep = (steps, id, change) => steps.map((s) => (s.id === id ? { ...s, ...change } : s));

// one up (-1) or down (1) among the steps of its own group
export function moveStep(steps, id, by) {
  const step = steps.find((s) => s.id === id), mine = steps.filter((s) => s.group === step.group), other = mine[mine.indexOf(step) + by];
  return other ? steps.map((s) => (s === step ? other : s === other ? step : s)) : steps;
}

// to the end of the other group; only a deploy step can restart Homebot
export function switchGroup(steps, id) {
  const step = steps.find((s) => s.id === id), group = step.group === 'check' ? 'deploy' : 'check';
  return sorted([...steps.filter((s) => s !== step), { ...step, group, restarts: false }]);
}
