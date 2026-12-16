'use client';

// show_image: pictures with captions; a tap opens one full screen
import { useContext, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ElementContext, need } from './index';

export default function ImageViewer({ data }) {
  const { image } = useContext(ElementContext);
  const [open, setOpen] = useState(null);
  need(Array.isArray(data.images) && data.images.every((i) => typeof i?.src === 'string'));
  // only known fields, type-checked: a stored item is the model's raw input and may carry keys of its own
  const shown = data.images.map(({ src, caption }) => ({ caption: typeof caption === 'string' ? caption : '', ...image(src), name: src.startsWith('data:') ? 'picture' : src.split('/').pop() }));
  return <div className="flex flex-wrap gap-2">
    {shown.map((i, at) => <figure key={at} className="flex max-w-full flex-col gap-1">
      {i.url
        ? <button type="button" className="ui-image w-fit max-w-full cursor-zoom-in overflow-hidden rounded-md border bg-muted" onClick={() => setOpen(i)} aria-label={`Open ${i.caption || i.name} full screen`}>
          <img src={i.url} alt={i.caption || i.name} className="max-h-72 max-w-full object-contain" style={{ minWidth: 48, minHeight: 48 }}/>
        </button>
        // not a file Homebot can show here (outside the library, or a web address): said, never fetched
        : <span className="ui-image-off flex w-fit max-w-full items-center gap-2 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
          <ImageOff className="size-4 shrink-0"/>
          {i.link ? <a href={i.link} target="_blank" rel="noopener noreferrer" className="text-link wrap-anywhere">{i.caption || i.link}</a> : <span className="wrap-anywhere">{i.caption ? `${i.caption} (${i.name})` : i.name}: can’t be shown here</span>}
        </span>}
      {i.url && i.caption && <figcaption className="text-xs text-muted-foreground">{i.caption}</figcaption>}
    </figure>)}
    <Dialog open={!!open} onOpenChange={(next) => !next && setOpen(null)}>
      <DialogContent className="max-h-[calc(100dvh-1rem)] max-w-[calc(100%-1rem)] place-items-center sm:max-w-[min(92vw,1400px)]">
        <DialogTitle className={open?.caption ? 'pr-8' : 'sr-only'}>{open?.caption || open?.name}</DialogTitle>
        {open && <img src={open.url} alt={open.caption || open.name} className="max-h-[calc(100dvh-6rem)] max-w-full min-w-[min(100%,12rem)] object-contain"/>}
      </DialogContent>
    </Dialog>
  </div>;
}
