'use client';

// The kept versions of an app, newest first, and going back to one.
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { agentApi } from '../../lib/chat';
import { when } from './apps';

export default function Versions({ app, busy, act, onOpenChat }) {
  const [asked, setAsked] = useState(null); // the version to go back to
  const [copy, setCopy] = useState(false);
  const ask = (v) => { setCopy(false); setAsked(v); };
  const go = () => { const { version } = asked; setAsked(null); act('back', () => agentApi(`apps/${app.id}/back`, { version, data: copy ? 'copy' : 'keep' })); };
  const choices = asked && [
    [false, 'Keep today’s data', 'Nothing the app saved is lost. The older code has to cope with it.'],
    ...(asked.copy ? [[true, `Use the data from ${when(asked.copy)}`, 'The copy from before the update. Everything the app saved since then is replaced; Homebot keeps a copy of today’s data.']] : []),
  ];
  return <section className="app-versions flex flex-col gap-1" aria-label="Versions">
    <ul>{app.versions.map((v) => <li key={v.version} className="app-version-row flex flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 text-sm">
      <div className="min-w-48 flex-1">
        <p className="flex items-center gap-1.5 font-medium">Version {v.version}{v.running && <Badge variant="secondary">running</Badge>}</p>
        <p className="break-words">{v.reason}</p>
        <p className="text-xs text-muted-foreground">{when(v.at)}{v.chat && <>{' · '}<Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => onOpenChat(v.chat.id)}>{v.chat.title}</Button></>}</p>
      </div>
      {!v.running && <Button size="sm" variant="outline" disabled={busy === 'back'} onClick={() => ask(v)}>{v.version < app.version ? 'Go back' : 'Use this'}</Button>}
    </li>)}</ul>
    {busy === 'back' && <p role="status" className="text-sm text-muted-foreground">Starting that version…</p>}
    <Dialog open={!!asked} onOpenChange={(open) => !open && setAsked(null)}>
      <DialogContent className="max-h-[90dvh] overflow-auto">
        {asked && <>
          <DialogHeader><DialogTitle>Run version {asked.version}?</DialogTitle><DialogDescription>{asked.reason}</DialogDescription></DialogHeader>
          <fieldset className="flex flex-col gap-3"><legend className="sr-only">Which data</legend>
            {choices.map(([value, label, note]) => <label key={label} className="flex items-start gap-2">
              <input type="radio" name="data" className="mt-1" checked={copy === value} onChange={() => setCopy(value)}/>
              <span><span className="block font-medium">{label}</span><span className="text-muted-foreground">{note}</span></span></label>)}
          </fieldset>
          {!asked.copy && <p className="text-muted-foreground">There is no copy of the data from that version.</p>}
          <DialogFooter><Button variant="outline" onClick={() => setAsked(null)}>Cancel</Button><Button onClick={go}>Run version {asked.version}</Button></DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  </section>;
}
