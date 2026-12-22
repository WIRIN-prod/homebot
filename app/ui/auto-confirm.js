'use client';

// OpenCode's Auto runs every command it is not denied, and nothing checks them: the first time, you say you mean it.
import { useState } from 'react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { needsAutoOk } from '../../lib/chat';

const KEY = 'homebot-opencode-auto-ok';

// [guard(provider, mode, apply), the dialog to draw]
export default function useAutoConfirm() {
  const [wanted, setWanted] = useState(null);
  const guard = (provider, mode, apply) => {
    let ok = false;
    try { ok = !!localStorage.getItem(KEY); } catch {}
    if (needsAutoOk(provider, mode, ok)) setWanted(() => apply); else apply();
  };
  const dialog = <AlertDialog open={!!wanted} onOpenChange={(open) => !open && setWanted(null)}>
    <AlertDialogContent className="auto-confirm">
      <AlertDialogHeader>
        <AlertDialogTitle>Let OpenCode run commands without asking?</AlertDialogTitle>
        <AlertDialogDescription>OpenCode has no safety check and no sandbox. In Auto it runs every command with your full rights on this server, except what your OpenCode settings deny.</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction onClick={() => { try { localStorage.setItem(KEY, '1'); } catch {} wanted(); setWanted(null); }}>Use Auto</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
  return [guard, dialog];
}
