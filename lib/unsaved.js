// Text that would be lost by leaving: whatever takes the person away goes through mayLeave(). One editor at a time.
let dirty = false;
let asking = false;
let ask = () => {}; // the dialog (app/ui/confirm.js); with none, nothing is left

export const unsaved = (now) => { dirty = now; };
export const isUnsaved = () => dirty;
export const asker = (fn) => { ask = fn; };

// go() runs at once when nothing is unsaved, else only after "Leave"; while the question is open other moves are dropped
export function mayLeave(go, stay) {
  if (asking) return;
  if (!dirty) return go();
  asking = true;
  ask({ title: 'Leave without saving?', text: 'Your changes are not saved and will be lost.', action: 'Leave without saving', cancel: 'Stay',
    run: () => { asking = false; dirty = false; go(); },
    no: () => { if (asking) { asking = false; stay?.(); } } });
}
