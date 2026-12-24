'use client';

// Told once, at first sign-in: administrators can read your chats. The account page says it from then on.
import { useEffect, useState } from 'react';
import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { agentApi } from '../../lib/chat';

export const READS = 'Administrators of your organisation can read your chats, and the lead of a team can read the chats you have in that team’s projects. They cannot write or answer in them. Each reading is recorded in the audit log.';

export default function ReadsNotice() {
  const [open, setOpen] = useState(false);
  useEffect(() => { agentApi('account').then((a) => setOpen(!!a.tellReads), () => {}); }, []); // no accounts: nothing to tell
  const done = () => { setOpen(false); agentApi('account/notice', {}).catch(() => {}); }; // unsaved: it is said again next time
  return <AlertDialog open={open}>
    <AlertDialogContent className="reads-notice">
      <AlertDialogHeader><AlertDialogTitle>Who can read your chats</AlertDialogTitle><AlertDialogDescription>{READS}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogAction onClick={done}>I understand</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
