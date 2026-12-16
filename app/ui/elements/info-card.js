'use client';

// show_card: a title, a short Markdown body, facts and links to the user's own files
import { useContext } from 'react';
import { FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { ElementContext, list, need } from './index';

export default function InfoCard({ data }) {
  const { open, markdown } = useContext(ElementContext);
  need(typeof data.title === 'string');
  const facts = list(data.facts), links = list(data.links).map((l) => ({ label: String(l?.label ?? ''), go: typeof l?.path === 'string' && open(l.path) }));
  return <Card size="sm" className="ui-card shadow-none">
    <CardHeader><CardTitle>{data.title}</CardTitle></CardHeader>
    {(data.body || facts.length > 0) && <CardContent className="flex flex-col gap-2">
      {typeof data.body === 'string' && <div className="chat-text">{markdown(data.body)}</div>}
      {facts.length > 0 && <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {facts.map((f, i) => <div key={i} className="contents"><dt className="text-muted-foreground">{String(f?.label ?? '')}</dt><dd className="wrap-anywhere">{String(f?.value ?? '')}</dd></div>)}
      </dl>}
    </CardContent>}
    {links.length > 0 && <CardFooter className="flex-wrap gap-2">
      {links.map((l, i) => l.go
        ? <Button key={i} variant="outline" size="xs" onClick={l.go}><FileText data-icon="inline-start"/>{l.label}</Button>
        : <span key={i} className="text-xs text-muted-foreground">{l.label}</span>)}
    </CardFooter>}
  </Card>;
}
