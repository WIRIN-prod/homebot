'use client';

// show_diagram: Mermaid source, drawn by the file viewer's renderer (strict security); a parse error shows the source
import { MermaidBlock } from '../files';
import { need } from './index';

export default function Diagram({ data }) {
  need(typeof data.source === 'string');
  // shortcut: the theme is read when drawn, so toggling it redraws only with the next change; pass the theme down if that matters
  const theme = typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  return <figure className="ui-diagram flex min-w-0 flex-col gap-1 [&_.mermaid-wrap]:my-0">
    {data.title && <figcaption className="text-sm font-semibold">{String(data.title)}</figcaption>}
    <MermaidBlock source={data.source} theme={theme} strict/>
  </figure>;
}
