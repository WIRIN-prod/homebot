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
  // a link is a library file (opened here) or a web page the user may open; any other scheme is only its label
  const links = list(data.links).map((l) => {
    const path = typeof l?.path === 'string' ? l.path : '', label = typeof l?.label === 'string' ? l.label : path;
    if (/^https?:\/\//i.test(path)) return { label, web: path };
    return { label, go: !/^[a-z][\w+.-]*:/i.test(path) && path && open(path) };
  });
  const facts = list(data.facts);
  return <Card size="sm" className="ui-card shadow-none">
    <CardHeader><CardTitle>{data.title}</CardTitle></CardHeader>
    {(data.body || facts.length > 0) && <CardContent className="flex flex-col gap-2">
      {typeof data.body === 'string' && <div className="chat-text">{markdown(data.body)}</div>}
      {facts.length > 0 && <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {facts.map((f, i) => <div key={i} className="contents"><dt className="text-muted-foreground">{String(f?.label ?? '')}</dt><dd className="wrap-anywhere">{String(f?.value ?? '')}</dd></div>)}
      </dl>}
    </CardContent>}
    {links.length > 0 && <CardFooter className="flex-wrap gap-2">
      {links.map((l, i) => l.web ? <a key={i} href={l.web} target="_blank" rel="noopener noreferrer" className="text-xs text-link hover:underline">{l.label}</a> : l.go
        ? <Button key={i} variant="outline" size="xs" onClick={l.go}><FileText data-icon="inline-start"/>{l.label}</Button>
        : <span key={i} className="text-xs text-muted-foreground">{l.label}</span>)}
    </CardFooter>}
  </Card>;
}
