// Up and Down move through a list's own buttons: onKeyDown={arrows('.row')} on what holds them. Home and End go to its ends.
export const arrows = (selector) => (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented || !e.target.matches?.(selector)) return;
  const all = [...e.currentTarget.querySelectorAll(selector)].filter((x) => x.getClientRects().length);
  const at = all.indexOf(e.target), to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: all.length - 1 }[e.key];
  if (to === undefined || !all[to]) return;
  e.preventDefault();
  all[to].focus();
};
