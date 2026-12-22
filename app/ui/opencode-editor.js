'use client';

// The whole OpenCode config file as text, for every setting the forms do not have. Keys arrive as masks and are put back on save.
import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCw, Undo2 } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Muted, Problem, Rows } from './forms';
import { agentApi, shortened } from '../../lib/chat';
import { unsaved } from '../../lib/unsaved';

const NEW = '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
const textOf = (file) => (file.exists ? file.text : NEW);
const lineOf = (text, offset) => text.slice(0, offset).split('\n').length;

export default function OpencodeEditor({ project, onAsk }) {
  const [file, setFile] = useState(); // as last read: what the text is compared with and saved against
  const [text, setText] = useState('');
  const [checked, setChecked] = useState({ text: null, problems: [] });
  const [disk, setDisk] = useState(''); // the file's revision now
  const [note, setNote] = useState('');
  const [restart, setRestart] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [jump, setJump] = useState(null);
  const box = useRef(null);
  const settings = useRef([]);
  const dirty = !!file && text !== textOf(file);
  const changed = !!file && !!disk && disk !== file.revision;

  const show = useCallback((d) => {
    if (d.settings) settings.current = d.settings;
    setFile(d); setText(textOf(d)); setDisk(d.revision); setChecked({ text: textOf(d), problems: d.problem ? [d.problem] : [] });
  }, []);
  const load = useCallback(async () => {
    setError('');
    try { show(await agentApi(`config/opencode?project=${encodeURIComponent(project)}`)); } catch (e) { setError(e.message); }
  }, [project, show]);
  useEffect(() => { load(); }, [load]);

  // checked a moment after typing stops, and again now and then, to notice a change made elsewhere
  useEffect(() => {
    if (!file) return;
    let stale = false;
    const run = () => agentApi('config/opencode/check', { project, text }).then((d) => {
      if (stale) return;
      setChecked({ text, problems: d.problems }); setDisk(d.revision);
    }, (e) => !stale && setError(e.message));
    const soon = setTimeout(run, 400), again = setInterval(run, 4000);
    return () => { stale = true; clearTimeout(soon); clearInterval(again); };
  }, [file, text, project]);
  useEffect(() => { if (changed && !dirty && !busy) load(); }, [changed, dirty, busy, load]);

  useEffect(() => {
    unsaved(dirty);
    if (!dirty) return;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => { window.removeEventListener('beforeunload', warn); unsaved(false); };
  }, [dirty, text]);

  const goTo = useCallback((offset) => {
    const el = box.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(offset, offset);
    el.scrollTop = (lineOf(el.value, offset) - 1) * parseFloat(getComputedStyle(el).lineHeight) - el.clientHeight / 3;
    el.scrollLeft = 0;
    el.scrollIntoView({ block: 'nearest' });
  }, []);
  useEffect(() => { if (jump !== null) { goTo(jump); setJump(null); } }, [jump, goTo]);

  async function act(path, body, done) {
    setBusy(true); setError(''); setNote('');
    try {
      const d = await agentApi(path, body);
      show(d); setRestart(d.restart || []); setNote(done);
    } catch (e) {
      setError(e.message);
      await agentApi('config/opencode/check', { project, text }).then((d) => setDisk(d.revision), () => {});
    } finally { setBusy(false); }
  }
  async function choose(key) {
    setError(''); setNote('');
    try {
      const d = await agentApi('config/opencode/add', { project, text, key });
      setText(d.text); setJump(d.at);
    } catch (e) { setError(e.message); }
  }

  if (!file) return error ? <Problem onRetry={load}>{error}</Problem> : <Rows n={5}/>;
  const checking = checked.text !== text;
  const shown = (p) => shortened(p, '');
  return <div className="opencode-editor flex flex-col gap-2">
    <Muted>{file.exists ? 'Editing' : 'Not written yet. Saving makes'} <code className="font-mono break-all">{shown(file.file)}</code>{project ? ', which may be committed with the project.' : '.'} Saved keys show as dots and are kept.</Muted>
    {file.others.length > 0 && <div className="other-files text-xs text-muted-foreground">
      Also read {project ? 'for this project' : 'by every project'}:
      <ul>{file.others.map((f) => <li key={f} className="font-mono break-all">{shown(f)}</li>)}</ul>
      Where two files set the same thing, the project’s wins over the one for all projects, and /etc/opencode wins over both.
    </div>}
    {changed && dirty && <Alert variant="destructive" className="changed-elsewhere">
      <AlertTitle>This file was changed elsewhere</AlertTitle>
      <AlertDescription>
        <p>Your text is still here and nothing was saved.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => onAsk({ title: 'Load the new file?', text: 'Your unsaved text is dropped.', action: 'Load', run: load })}>Load the new file</Button>
          <Button size="sm" variant="outline" onClick={() => { setFile({ ...file, revision: disk, undo: false }); setError(''); }}>Keep my text</Button>
        </div>
        <p className="mt-2">Keeping it lets you save over the other change.</p>
      </AlertDescription>
    </Alert>}
    <Textarea ref={box} aria-label="Config file" aria-invalid={checked.problems.length > 0} wrap="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off"
      className="field-sizing-fixed h-[50dvh] min-h-48 resize-y font-mono text-xs leading-5 md:text-xs" value={text} onChange={(e) => { setText(e.target.value); setNote(''); }}/>
    {checked.problems.length > 0 && <ul className="config-problems flex flex-col gap-1 text-xs text-destructive" aria-label="Mistakes">
      {checked.problems.map((p, i) => {
        const line = Number(p.match(/^Line (\d+)/)?.[1]);
        return <li key={i}><button type="button" className="text-left break-words hover:underline" onClick={() => line && goTo(text.split('\n').slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0))}>{p}</button></li>;
      })}
    </ul>}
    {!checked.problems.length && file.warnings.length > 0 && !dirty && <Muted>{file.warnings.join(' ')}</Muted>}
    <Problem>{error}</Problem>
    <div className="flex flex-wrap items-center justify-end gap-2">
      <span className="mr-auto text-xs text-muted-foreground" role="status">{note || (checking ? 'Checking…' : dirty ? 'Not saved yet' : '')}</span>
      <Button size="sm" variant="ghost" disabled={busy || dirty || !file.undo} title="Put the file back as it was before the last save"
        onClick={() => onAsk({ title: 'Undo the last save?', text: `${shown(file.file)} goes back to how it was before.`, action: 'Undo', run: () => act('config/opencode/undo', { project, revision: file.revision }, 'Undone. Open chats use it at your next message.') })}><Undo2 data-icon="inline-start"/>Undo last save</Button>
      <Button size="sm" variant="ghost" disabled={busy || !dirty} onClick={() => onAsk({ title: 'Drop your changes?', text: 'The text goes back to the saved file.', action: 'Drop', run: load })}>Discard</Button>
      <Button size="sm" disabled={busy || !dirty || changed || checking || checked.problems.length > 0}
        onClick={() => act('config/opencode', { project, text, revision: file.revision }, 'Saved. Open chats use it at your next message.')}>Save</Button>
    </div>
    {restart.length > 0 && <Alert className="restart-needed">
      <AlertTitle>A restart may be needed</AlertTitle>
      <AlertDescription>
        <p>You changed {restart.join(', ')}. If it does not take effect at your next message, restart OpenCode.</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => onAsk({ title: 'Restart OpenCode?', text: 'Replies that are running in OpenCode chats stop.', action: 'Restart', run: () => agentApi('opencode/restart', {}).then(() => { setRestart([]); setNote('OpenCode restarted.'); }, (e) => setError(e.message)) })}><RotateCw data-icon="inline-start"/>Restart OpenCode</Button>
      </AlertDescription>
    </Alert>}
    <details className="all-settings rounded-xl border bg-card px-4 py-2 text-sm shadow-xs">
      <summary className="cursor-pointer font-medium">All settings</summary>
      <p className="mt-1 text-xs text-muted-foreground">Choose one to add it to the text, or to jump to it.</p>
      <ul className="mt-2 flex max-h-72 flex-col overflow-auto">
        {settings.current.map((s) => <li key={s.name}><button type="button" className="w-full rounded-md px-2 py-1.5 text-left hover:bg-accent" onClick={() => choose(s.name)}>
          <span className="flex items-center gap-1.5"><code className="font-mono text-xs font-semibold">{s.name}</code>{s.old && <Badge variant="outline">old</Badge>}</span>
          <span className="block text-xs text-muted-foreground">{s.description}</span>
        </button></li>)}
      </ul>
    </details>
  </div>;
}
