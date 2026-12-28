'use client';

// ⋯ → Usage on a phone: the 5-hour and weekly meters with reset times for each provider, and the token history.
import { useContext } from 'react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { OpenCosts } from '../costs';
import { Meters, useUsage } from '../usage';
import UsageHistory from '../usage-history';
import { METERED, PROVIDERS } from '../../../lib/chat';

function ProviderMeters({ provider }) {
  const { got, now } = useUsage(provider);
  return <section className="flex flex-col px-2">
    <h3 className="px-2 text-xs font-semibold">{PROVIDERS[provider]}</h3>
    {got ? <Meters provider={provider} got={got} now={now} compact/> : <p className="p-2 text-xs text-muted-foreground">Not known yet.</p>}
  </section>;
}

export default function UsageSheet({ open, onClose, providers }) {
  const openCosts = useContext(OpenCosts);
  return <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
    <SheetContent side="bottom" className="usage-sheet max-h-[85dvh] overflow-auto pb-[calc(1rem+env(safe-area-inset-bottom))]">
      <SheetHeader><SheetTitle>Usage</SheetTitle><SheetDescription>What is left of each window, and when it resets.</SheetDescription></SheetHeader>
      {open && providers.filter((p) => METERED.includes(p)).map((p) => <ProviderMeters key={p} provider={p}/>)}
      <OpenCosts.Provider value={() => { onClose(); openCosts(); }}><UsageHistory/></OpenCosts.Provider>
    </SheetContent>
  </Sheet>;
}
