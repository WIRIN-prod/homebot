'use client';

// Browsing and reading the library.
import { arrows } from '../../lib/arrows';
import { said } from '@/lib/said';
import { Fragment, memo, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import useFade from './fade';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import hljs from 'highlight.js/lib/common'; // every language there is would be most of the download
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import powershell from 'highlight.js/lib/languages/powershell';
import { ArrowDownToLine, Copy, Eye, EyeOff, FileCode2, FileImage, File, FileText, Folder, FolderOpen, MoreHorizontal, Search, X } from 'lucide-react';
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Toggle } from '@/components/ui/toggle';
import { useIsMobile } from '@/hooks/use-mobile';
import { OUTSIDE, svgOutside } from '../../lib/diagram';
import { inSpace } from '../../lib/space';
import SpaceSwitch from './space-switch';
import { keptScroll } from '../../lib/keep';

hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('powershell', powershell);

export const FILE_ICON = { markdown: FileText, code: FileCode2, image: FileImage, file: File };
const langByExt = {
  '.js':'javascript','.jsx':'javascript','.mjs':'javascript','.cjs':'javascript','.ts':'typescript','.tsx':'tsx','.py':'python','.go':'go','.rs':'rust','.java':'java','.kt':'kotlin','.c':'c','.h':'c','.cpp':'cpp','.cc':'cpp','.hpp':'cpp','.cs':'csharp','.php':'php','.rb':'ruby','.swift':'swift','.sh':'bash','.bash':'bash','.zsh':'bash','.ps1':'powershell','.html':'xml','.htm':'xml','.css':'css','.scss':'scss','.json':'json','.jsonc':'json','.json5':'json','.yaml':'yaml','.yml':'yaml','.toml':'ini','.xml':'xml','.sql':'sql','.graphql':'graphql','.vue':'xml','.svelte':'xml','.astro':'xml','.diff':'diff','.patch':'diff','.md':'markdown','.mdx':'markdown','.rst':'plaintext','.txt':'plaintext','.log':'plaintext','.dockerfile':'dockerfile'
};

function niceBytes(value) {
  if (value == null) return '—';
  if (value < 1024) return `${value} B`;
  const units = ['KB','MB','GB']; let size = value / 1024, i = 0;
  while (size >= 1024 && i < units.length - 1) { size /= 1024; i += 1; }
  return `${size.toFixed(size < 10 ? 1 : 0)} ${units[i]}`;
}
function changed(value) {
  if (!value) return '—';
  const at = new Date(value), now = new Date();
  if (at.toDateString() === now.toDateString()) return `Today ${at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  return at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}
function ext(name) { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i).toLowerCase() : name.toLowerCase(); }
export function parentOf(value) { const i=value.lastIndexOf('/'); return i<0?'':value.slice(0,i); }
// `space`: whose workspace the file is in (lib/space.js); '' is your own
function fileUrl(path, space) { return inSpace(`/api/read?path=${encodeURIComponent(path)}`, space); }

function CodeViewer({ content, filename }) {
  const highlighted = useMemo(() => {
    try {
      const lang = langByExt[ext(filename)];
      if (lang && lang !== 'plaintext' && hljs.getLanguage(lang)) return hljs.highlight(content, { language: lang, ignoreIllegals: true }).value;
      return hljs.highlightAuto(content.slice(0, 350_000)).value + (content.length > 350_000 ? '\n<span class="hljs-comment">… remaining content omitted from highlighting</span>' : '');
    } catch { return content.replace(/[&<>"']/g, ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch])); }
  }, [content, filename]);
  return <pre tabIndex={0} className="source-code"><code className="hljs" dangerouslySetInnerHTML={{ __html: highlighted }}/></pre>;
}

// light or dark and the look, from <html>: a diagram already on the screen is drawn again when either changes
const watchLook = (changed) => { const o = new MutationObserver(changed); o.observe(document.documentElement, { attributeFilter: ['class', 'data-look'] }); return () => o.disconnect(); };
const lookNow = () => `${document.documentElement.classList.contains('dark') ? 'dark' : 'light'} ${document.documentElement.dataset.look || ''}`;
// Mermaid's own greys for VS Code; Graphite hands it the look's variables (solid colours only: it cannot read the others)
function mermaidTheme() {
  const dark = document.documentElement.classList.contains('dark');
  if (!document.documentElement.dataset.look) return { theme: dark ? 'dark' : 'neutral' };
  const css = getComputedStyle(document.documentElement), v = (name) => css.getPropertyValue(`--${name}`).trim();
  return { theme: 'base', themeVariables: { darkMode: dark, background: v('card'), primaryColor: v('secondary'), primaryTextColor: v('foreground'), primaryBorderColor: v('input'), secondaryColor: v('muted'), tertiaryColor: v('card'), lineColor: v('muted-foreground') } };
}

// strict: a diagram the model sent, whose source is checked too; your own files rely on the page's policy and the drawing check
export function MermaidBlock({ source, strict = false }) {
  const look = useSyncExternalStore(watchLook, lookNow, () => 'dark ');
  const node = useRef(null);
  const rawId = useId();
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    setError('');
    if (strict && OUTSIDE.test(source)) { setError('it points outside itself (an img: shape, a web address, url(), settings or a click)'); return; }
    (async () => {
      try {
        const { default: mermaid } = await import('mermaid');
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          suppressErrorRendering: true,
          ...mermaidTheme(),
          flowchart: { htmlLabels: false, useMaxWidth: true },
          sequence: { useMaxWidth: true },
        });
        const id = `homebot-diagram-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
        const rendered = await mermaid.render(id, source);
        // checked before it is shown: parsing it as a separate document runs and loads nothing
        const wrong = svgOutside(new DOMParser().parseFromString(rendered.svg, 'text/html'));
        if (wrong) throw new Error(`the drawing has ${wrong}, which could load something from outside`);
        if (!cancelled && node.current) node.current.innerHTML = rendered.svg;
      } catch (e) { if (!cancelled) setError(e.message || 'This diagram could not be rendered.'); }
    })();
    return () => { cancelled = true; if (node.current) node.current.replaceChildren(); };
  }, [source, look, rawId, strict]);
  return <div className="mermaid-wrap">{error?<><div className="p-3 text-xs text-destructive">Diagram source could not be rendered: {error}</div><CodeViewer content={source} filename="diagram.mmd"/></>:<div ref={node} className="mermaid-diagram"/>}</div>;
}

function parseDelimited(source, delimiter) {
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<source.length;i++){
    const ch=source[i];
    if(quoted){if(ch==='"'&&source[i+1]==='"'){cell+='"';i++}else if(ch==='"')quoted=false;else cell+=ch;continue}
    if(ch==='"'&&cell===''){quoted=true;continue}
    if(ch===delimiter){row.push(cell);cell='';continue}
    if(ch==='\n'||ch==='\r'){if(ch==='\r'&&source[i+1]==='\n')i++;row.push(cell);rows.push(row);row=[];cell='';continue}
    cell+=ch;
  }
  if(cell||row.length){row.push(cell);rows.push(row)}
  return rows.slice(0,1501).map(line=>line.slice(0,100));
}

const FRAME = 'h-[70dvh] w-full rounded-lg border bg-muted';

// a web page, rendered: its scripts run, walled off from Homebot. The internet is reached only if you ask.
function Page({ file }) {
  const [online, setOnline] = useState(false);
  return <div className="flex flex-col gap-2">
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <span>{online ? 'This page can now reach the internet.' : 'Fonts or styles from the internet are not loaded.'}</span>
      <Button variant="outline" size="xs" onClick={() => setOnline(!online)} aria-pressed={online}>{online ? 'Block the internet' : 'Load from the internet'}</Button>
    </div>
    <iframe key={String(online)} className="page-frame h-[75dvh] w-full rounded-lg border bg-white" src={inSpace(`/api/page?path=${encodeURIComponent(file.path)}${online ? '&online=1' : ''}`, file.space || '')} title={file.name} sandbox="allow-scripts"/>
  </div>;
}

function UniversalViewer({ file }) {
  const extension=ext(file.name);
  const raw=inSpace(`/api/raw?path=${encodeURIComponent(file.path)}`,file.space||'');
  if(extension==='.pdf') return <iframe className={FRAME} src={raw} title={file.name}/>
  if(['.mp4','.m4v','.webm','.mov','.ogv'].includes(extension)) return <video className="max-h-[70dvh] w-full rounded-lg" src={raw} controls preload="metadata"/>;
  if(['.mp3','.m4a','.wav','.ogg','.oga','.flac','.aac','.opus'].includes(extension)) return <audio className="w-full" src={raw} controls preload="metadata"/>;
  if(['.html','.htm'].includes(extension)) return <Page key={file.path} file={file}/>;
  if(['.csv','.tsv'].includes(extension)) {
    const rows=parseDelimited(file.content,extension==='.tsv'?'\t':',');
    return <div className="overflow-hidden rounded-lg border"><div className="border-b px-3 py-2 text-xs text-muted-foreground">{Math.max(0,rows.length-1)} rows · {rows[0]?.length||0} columns</div><div className="max-h-[70dvh] overflow-auto"><table className="csv-table"><thead><tr>{(rows[0]||[]).map((value,index)=><th key={index}>{value||`Column ${index+1}`}</th>)}</tr></thead><tbody>{rows.slice(1,1501).map((line,row)=><tr key={row}>{(rows[0]||[]).map((_,column)=><td key={column}>{line[column]||''}</td>)}</tr>)}</tbody></table></div></div>;
  }
  return <Empty className="border">
    <EmptyHeader><EmptyMedia variant="icon"><File/></EmptyMedia><EmptyTitle>{file.name}</EmptyTitle><EmptyDescription>{niceBytes(file.size)} · This format is available to download.</EmptyDescription></EmptyHeader>
    <EmptyContent><Button variant="outline" render={<a href={`${raw}&download=1`} download={file.name}/>} nativeButton={false}><ArrowDownToLine data-icon="inline-start"/>Download file</Button></EmptyContent>
  </Empty>;
}

// redrawn only for another file or theme, so images and diagrams are not rebuilt under your eyes
export const Preview = memo(function Preview({ file, onOpenFile, theme }) {
  const base = parentOf(file.path);
  const toRootPath = (value) => {
    try {
      const url = new URL(value, `https://local.invalid/${base ? `${base}/` : ''}`);
      return decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    } catch { return value; }
  };
  return <div className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={{
    a({ href = '', children, ...props }) {
      if (href.startsWith('#')) return <a href={href} {...props}>{children}</a>;
      if (/^(https?:|mailto:)/i.test(href)) return <a href={href} target="_blank" rel="noreferrer" {...props}>{children}</a>;
      const target = toRootPath(href.split('#')[0]);
      const fileLike = /\.[a-z\d]{1,12}$/i.test(target) || /(^|\/)(README|LICENSE|Dockerfile|Makefile)$/i.test(target);
      if (fileLike) return <a href="#" onClick={(event)=>{event.preventDefault();onOpenFile(target)}} {...props}>{children}</a>;
      return <a href="#" onClick={(event)=>{event.preventDefault();onOpenFile(target,true)}} {...props}>{children}</a>;
    },
    img({ src = '', alt = '', ...props }) {
      if (/^(https?:|data:)/i.test(src)) return <img src={src} alt={alt} loading="lazy" {...props}/>;
      const target = toRootPath(src);
      return <img src={inSpace(`/api/asset?path=${encodeURIComponent(target)}`, file.space || '')} alt={alt} loading="lazy" {...props}/>;
    },
    table({children,...props}){return <div className="table-wrap"><table {...props}>{children}</table></div>},
    pre({children,...props}){const child=Array.isArray(children)?children[0]:children;const classes=child?.props?.className||'';if(/language-mermaid/.test(classes)){const source=String(child.props.children||'').replace(/\n$/,'');return <MermaidBlock source={source}/>};return <pre tabIndex={0} {...props}>{children}</pre>},
  }}>{file.content}</ReactMarkdown></div>;
}, (a, b) => a.file === b.file && a.theme === b.theme);

const PAGE = 300; // rows of a folder drawn at a time
const CELL = 'px-2 py-2 whitespace-nowrap text-muted-foreground @max-lg:hidden';
const BROWSER_VIEWED = ['.pdf','.mp4','.m4v','.webm','.mov','.ogv','.mp3','.m4a','.wav','.ogg','.oga','.flac','.aac','.opus','.html','.htm','.docx','.xlsx','.pptx'];

async function list(path, hidden, space) {
  const response = await fetch(inSpace(`/api/files?path=${encodeURIComponent(path)}&hidden=${hidden}`, space), { cache: 'no-store' });
  const body = await response.json();
  if (!response.ok) throw new Error(said(body, 'Could not open this folder.'));
  return body.entries || [];
}

// path = the folder to browse; filePath = the file to read, if any
export default function Files({ path: folderPath, filePath, hidden, theme, onNavigate, onToggleHidden, onSearch, onOpened, toast, actions, nav, onClose, space = '', switcher = false }) {
  const [view, setView] = useState({ loading: true, entries: [], file: null, error: '' });
  const [sourceMode, setSourceMode] = useState(false);
  const [filter, setFilter] = useState('');
  const [attempt, setAttempt] = useState(0);
  const body = useRef(null);
  const phone = useIsMobile();
  const [shown, setShown] = useState(PAGE);
  const path = filePath ? parentOf(filePath.replace(/\/$/, '')) : folderPath;

  const here = `${path}\n${filePath}`;
  useEffect(() => {
    let stale = false;
    setView((old) => ({ ...old, loading: true, error: '', file: null })); setSourceMode(false); setFilter(''); setShown(PAGE);
    (async () => {
      const entries = await list(path, hidden, space);
      if (!filePath) return { entries, file: null };
      const wanted = filePath.replace(/\/$/, '');
      const meta = entries.find((entry) => entry.path === wanted);
      if (meta?.kind === 'folder') { onNavigate({ path: wanted }); return { entries, file: null }; } // a link that turned out to be a folder
      if (!meta) throw Object.assign(new Error('This file is not here any more. It may have been moved, renamed or deleted.'), { missing: true });
      let file = { ...meta, content: '' };
      if (meta.kind !== 'image' && !BROWSER_VIEWED.includes(ext(filePath)) && ['markdown','code'].includes(meta.kind)) {
        const response = await fetch(fileUrl(filePath, space), { cache: 'no-store' });
        file = await response.json();
        if (!response.ok) throw new Error(said(file, 'Could not open this file.'));
      }
      file.space = space; // what the viewers build their addresses with
      return { entries, file };
    })().then(({ entries, file }) => { if (stale) return; setView({ loading: false, entries, file, error: '', at: here }); if (file) onOpened(filePath); },
      (e) => { if (!stale) setView({ loading: false, entries: [], file: null, error: e.message, missing: !!e.missing }); });
    return () => { stale = true; };
  }, [path, filePath, hidden, space, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  const { loading, entries, file, error, missing } = view;
  useFade([[body, view.at]]); // another folder or file fades in; the header stays
  // a folder's list comes back where it was, once it is this folder's list that is showing
  const listed = !filePath && !loading && !error && view.at === here;
  const filteredEntries = useMemo(() => entries.filter((item) => item.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase())), [entries, filter]);
  const crumbs = path ? path.split('/').filter(Boolean) : [];
  const copy = async (value, message = 'Copied to clipboard') => { try { await navigator.clipboard.writeText(value); toast(message); } catch { toast('Clipboard unavailable'); } };
  const openLinked = (target, folder = false) => onNavigate(folder ? { path: target } : { file: target });
  function downloadCurrent() { if(!file)return;const a=document.createElement('a');a.href=inSpace(`/api/raw?path=${encodeURIComponent(file.path)}&download=1`,file.space);a.download=file.name;a.click(); }

  return <div className="file-workspace flex size-full min-h-0 min-w-0 flex-col bg-background">
    <header className="@container flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b px-2 py-1.5">
      {nav}
      <Breadcrumb className="min-w-0 flex-1 basis-56 max-md:basis-28">
        <BreadcrumbList className="flex-nowrap overflow-x-auto no-scrollbar">
          <BreadcrumbItem><BreadcrumbLink render={<button type="button" onClick={()=>onNavigate({path:''})}/>}>Files</BreadcrumbLink></BreadcrumbItem>
          {crumbs.map((crumb,index)=>{const crumbPath=crumbs.slice(0,index+1).join('/');const last=!file&&index===crumbs.length-1;return <Fragment key={crumbPath}><BreadcrumbSeparator/><BreadcrumbItem className="shrink-0">{last?<BreadcrumbPage>{crumb}</BreadcrumbPage>:<BreadcrumbLink render={<button type="button" onClick={()=>onNavigate({path:crumbPath})}/>}>{crumb}</BreadcrumbLink>}</BreadcrumbItem></Fragment>;})}
          {file&&<><BreadcrumbSeparator/><BreadcrumbItem className="shrink-0"><BreadcrumbPage>{file.name}</BreadcrumbPage></BreadcrumbItem></>}
        </BreadcrumbList>
      </Breadcrumb>
      {!file && <InputGroup className="order-last w-full @3xl:order-none @3xl:w-56"><InputGroupInput placeholder="Filter this folder" aria-label="Filter this folder" value={filter} onChange={e=>setFilter(e.target.value)}/><InputGroupAddon><Search/></InputGroupAddon></InputGroup>}
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {switcher && <SpaceSwitch onChange={() => { onNavigate({ path: '' }); }}/>}
        {phone ? <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="sm"/>}><MoreHorizontal data-icon="inline-start"/>Actions</DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60"><DropdownMenuGroup>
            {actions?.(path).map(([label, , Icon, run]) => <DropdownMenuItem key={label} onClick={run}><Icon/>{label}</DropdownMenuItem>)}
            <DropdownMenuItem onClick={onToggleHidden}>{hidden ? <EyeOff/> : <Eye/>}{hidden ? 'Hide hidden files' : 'Show hidden files'}</DropdownMenuItem>
          </DropdownMenuGroup></DropdownMenuContent>
        </DropdownMenu> : <>
          {actions?.(path).map(([label, text, Icon, run]) => <Button key={label} variant="outline" size="sm" onClick={run} aria-label={label} title={label}><Icon data-icon="inline-start"/><span className="@max-3xl:hidden">{text}</span></Button>)}
          <Toggle size="sm" pressed={hidden} onPressedChange={onToggleHidden} aria-label="Hidden files" title="Show hidden files">{hidden ? <Eye/> : <EyeOff/>}</Toggle></>}
        {onClose && <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close files" title="Close files"><X/></Button>}
      </div>
    </header>

    <div ref={body} className="flex min-h-0 flex-1 flex-col"><div ref={keptScroll(listed ? `files:${space}:${path}` : '')} className="min-h-0 flex-1 overflow-auto">
      {!file?<section className="@container flex w-full flex-col">
        {!loading && !error && <div className="flex items-center gap-3 border-b bg-card px-4 py-3">
          <Folder className="size-5 shrink-0 text-primary"/><h1 className="min-w-0 flex-1 truncate font-semibold">{path?.split('/').filter(Boolean).pop() || 'Files'}</h1>
          <span className="text-xs tabular-nums text-muted-foreground">{filteredEntries.length} {filteredEntries.length === 1 ? 'item' : 'items'}</span>
        </div>}
        {error&&<Alert variant="destructive" className="m-3 w-auto"><AlertDescription>{error}</AlertDescription><AlertAction>{missing ? <Button variant="outline" size="sm" onClick={()=>onNavigate({path})}>Open the folder</Button> : <Button variant="outline" size="sm" onClick={()=>setAttempt((n)=>n+1)}>Try again</Button>}</AlertAction></Alert>}
        {loading?<div className="flex flex-col gap-2 p-3">{Array.from({length:8},(_,i)=><Skeleton className="h-8" key={i}/>)}</div>:filteredEntries.length?<table className="file-grid w-full table-fixed text-sm">
          <thead className="border-b text-left text-xs text-muted-foreground"><tr><th className="py-2 pr-2 pl-4 font-semibold">Name</th><th className="w-24 px-2 py-2 font-semibold @max-lg:hidden">Size</th><th className="w-36 px-2 py-2 font-semibold @max-lg:hidden">Changed</th></tr></thead>
          <tbody onKeyDown={arrows('button')}>{filteredEntries.slice(0, shown).map(item=>{
            const Icon=item.kind==='folder'?Folder:(FILE_ICON[item.kind]||FileText);
            return <tr key={item.path} className="file-card cursor-pointer border-b hover:bg-accent" onClick={()=>onNavigate(item.kind==='folder'?{path:item.path}:{file:item.path})}>
              {/* the button is for the keyboard; a click anywhere in the row reaches the same handler */}
              <td className="py-2.5 pr-2 pl-4 @max-lg:py-3"><button type="button" className="flex w-full cursor-pointer items-center gap-2.5 text-left"><Icon className="size-4 shrink-0" aria-hidden="true"/><span className="truncate" title={item.name}>{item.name}</span></button></td>
              <td className={CELL}>{niceBytes(item.size)}</td>
              <td className={CELL}>{changed(item.modified)}</td>
            </tr>;
          })}</tbody>
          {filteredEntries.length > shown && <tfoot><tr><td colSpan={3} className="p-3 text-center"><Button variant="outline" size="sm" onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, filteredEntries.length - shown)} more of {filteredEntries.length}</Button></td></tr></tfoot>}
        </table>:!error&&<Empty className="m-3 border">
          <EmptyHeader><EmptyMedia variant="icon"><FolderOpen/></EmptyMedia><EmptyTitle>{filter?'Nothing matches that filter':'This folder is empty'}</EmptyTitle><EmptyDescription>{filter?'Try a shorter name or clear the filter.':'There is nothing to preview here.'}</EmptyDescription></EmptyHeader>
          <EmptyContent>{filter?<Button variant="outline" size="sm" onClick={()=>setFilter('')}>Clear filter</Button>:<Button variant="outline" size="sm" onClick={onSearch}><Search data-icon="inline-start"/>Search files</Button>}</EmptyContent>
        </Empty>}
      </section>:<section className="mx-auto w-full max-w-4xl p-4 md:p-6">
        <Card>
          <CardHeader>
            <CardTitle className="wrap-anywhere">{file.name}</CardTitle>
            <CardDescription className="wrap-anywhere">{parentOf(file.path)||'Files'} · {niceBytes(file.size)}</CardDescription>
            <CardAction className="flex gap-1">
              {file.kind==='markdown'&&<Tabs value={sourceMode?'source':'read'} onValueChange={(v)=>setSourceMode(v==='source')}><TabsList><TabsTrigger value="read">Read</TabsTrigger><TabsTrigger value="source">Source</TabsTrigger></TabsList></Tabs>}
              {file.content&&<Button variant="outline" size="icon" onClick={()=>copy(file.content,'File content copied')} aria-label="Copy file contents" title="Copy file contents"><Copy/></Button>}
              <Button variant="outline" size="icon" onClick={downloadCurrent} aria-label="Download this file" title="Download this file"><ArrowDownToLine/></Button>
              <Button variant="ghost" size="icon" onClick={()=>copy(file.path,'Path copied')} aria-label="Copy file path" title="Copy file path"><FileText/></Button>
            </CardAction>
          </CardHeader>
          <CardContent className="min-w-0">
            {loading?<div className="flex flex-col gap-3"><Skeleton className="h-4 w-full"/><Skeleton className="h-4 w-5/6"/><Skeleton className="h-4 w-2/3"/></div>:file.kind==='image'?<img className="mx-auto max-w-full rounded-lg" src={inSpace(`/api/asset?path=${encodeURIComponent(file.path)}`, file.space)} alt={file.name}/>:file.kind==='markdown'?(sourceMode?<CodeViewer content={file.content} filename={file.name}/>:<Preview file={file} onOpenFile={openLinked} theme={theme}/>):file.kind==='code'&&!['.html','.htm','.csv','.tsv'].includes(ext(file.name))?<CodeViewer content={file.content} filename={file.name}/>:<UniversalViewer file={file}/>}
          </CardContent>
        </Card>
      </section>}
    </div></div>
  </div>;
}
