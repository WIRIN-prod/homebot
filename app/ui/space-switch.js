'use client';

// Which workspace you are in, and the way to another: shown only where there is more than your own. The file browser
// and Customize put it at the top, on a phone and on a desktop.
import { useSyncExternalStore } from 'react';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { chooseSpace, onSpace, space } from '../../lib/space';
import { useSpaces } from './me';

export const useSpace = () => useSyncExternalStore(onSpace, space, () => '');

export default function SpaceSwitch({ className = '', onChange }) {
  const chosen = useSpace();
  const spaces = useSpaces();
  if (!spaces || spaces.length < 2) return null;
  const items = spaces.map((s) => ({ value: s.id, label: s.label }));
  return <Select items={items} value={chosen} onValueChange={(next) => { if (next !== chosen && (!onChange || onChange(next) !== false)) chooseSpace(next); }}>
    <SelectTrigger size="sm" className={`space-switch max-w-56 ${className}`} aria-label="Workspace"><SelectValue/></SelectTrigger>
    <SelectContent><SelectGroup>{items.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}
