'use client';

// What your role may do, as the agent service last said (/api/workspace). Screens use it to say why something is
// off; the server decides whatever a screen shows.
import { useSyncExternalStore } from 'react';

let me = null; // null: nobody has said, so nothing is hidden
const listeners = new Set();
export function setMe(next = null) {
  if (JSON.stringify(next) === JSON.stringify(me)) return;
  me = next;
  for (const tell of listeners) tell();
}
const subscribe = (tell) => { listeners.add(tell); return () => listeners.delete(tell); };

// why you may not, in words; '' when you may
export const useWhy = (permission) => useSyncExternalStore(subscribe, () => me?.why[permission] || '', () => '');

export const Refused = ({ children }) => <p className="refused p-4 text-center text-sm text-muted-foreground" role="note">{children}</p>;
