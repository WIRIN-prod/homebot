'use client';

// "Are you sure?" in Homebot's own dialog. ask: { title, text, action, cancel, run, no } or null
import { useEffect, useState } from 'react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { asker } from '../../lib/unsaved';
import { useLast } from './forms';

// the safe button is first, so it has the focus; Esc is the same as pressing it
export function Confirm({ ask, onClose }) {
  const shown = useLast(ask);
  const close = () => { onClose(); shown?.no?.(); };
  return <AlertDialog open={!!ask} onOpenChange={(next) => !next && close()}>
    <AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>{shown?.title}</AlertDialogTitle><AlertDialogDescription>{shown?.text}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>{shown?.cancel || 'Cancel'}</AlertDialogCancel><AlertDialogAction onClick={() => { shown.run(); close(); }}>{shown?.action}</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

let show = () => {};
export const sure = (ask) => show(ask);

// the one dialog behind sure() and mayLeave(), mounted once by the shell
export function Sure() {
  const [ask, setAsk] = useState(null);
  useEffect(() => { show = setAsk; asker(setAsk); }, []);
  return <Confirm ask={ask} onClose={() => setAsk(null)}/>;
}
