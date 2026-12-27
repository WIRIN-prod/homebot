'use client';

// show_diagram: Mermaid source, drawn by the file viewer's renderer (strict security); a parse error shows the source
import { MermaidBlock } from '../files';
import { need } from './index';

export default function Diagram({ data }) {
  need(typeof data.source === 'string');
  return <figure className="ui-diagram flex min-w-0 flex-col gap-1 [&_.mermaid-wrap]:my-0">
    {data.title && <figcaption className="text-sm font-semibold">{String(data.title)}</figcaption>}
    <MermaidBlock source={data.source} strict/>
  </figure>;
}
