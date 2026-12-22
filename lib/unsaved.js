// Text that would be lost by leaving: whatever takes the person away asks mayLeave() first. One editor at a time.
let at = ''; // the address the text is at, to go back to when Back is declined

export const unsaved = (dirty) => { at = dirty ? location.href : ''; };
export const unsavedAt = () => at;
export function mayLeave() {
  if (at && !window.confirm('Leave without saving your changes to the config file?')) return false;
  at = '';
  return true;
}
