'use client';

// A filter that is still there when you come back, in this browser tab.
import { useCallback, useState } from 'react';
import { read, write } from '../../lib/keep';

export function useKept(name, initial) {
  const [value, set] = useState(() => read(name) ?? initial);
  return [value, useCallback((next) => { set(next); write(name, next); }, [name])];
}
