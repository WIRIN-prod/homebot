'use client';

// What still stands between you and an OpenCode chat: it is not installed, or it has no model provider yet.
import { useEffect, useRef, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { agentApi } from '../../lib/chat';

// onReady: it was just installed, so models can be read now
export default function OpencodeSetup({ provider, cwd, onReady, onCustomize, className = '' }) {
  const [status, setStatus] = useState(null);
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);
  const was = useRef(false); // seen not installed
  const on = provider === 'opencode';

  useEffect(() => {
    if (!on) return;
    let stale = false, timer;
    const look = () => agentApi('opencode/status').then((s) => {
      if (stale) return;
      setStatus(s);
      if (s.state === 'missing' || s.state === 'installing') { was.current = true; timer = setTimeout(look, s.state === 'installing' ? 1000 : 5000); } // it may be set up from another screen
      else if (was.current && s.state !== 'failed') { was.current = false; onReady?.(); }
    }, () => {}); // the stand-in agents have no server to set up
    look();
    return () => { stale = true; clearTimeout(timer); };
  }, [on, round]); // eslint-disable-line react-hooks/exhaustive-deps

  const installed = status?.state === 'stopped' || status?.state === 'running';
  useEffect(() => {
    setEmpty(false);
    if (!on || !installed || !cwd) return;
    let stale = false;
    // the only entry without a value is "Default", so nothing else means no provider
    agentApi(`catalog?provider=opencode&cwd=${encodeURIComponent(cwd)}`).then((c) => { if (!stale) setEmpty(!c.models.some((m) => m.value)); }, () => {});
    return () => { stale = true; };
  }, [on, installed, cwd]);

  async function setUp() {
    setError('');
    try {
      // failed: either the download did not work, or the installed server would not start
      if (status.state === 'failed') await agentApi('opencode/restart', {}).catch(() => agentApi('opencode/install', {}));
      else await agentApi('opencode/install', {});
      was.current = true;
      setRound((n) => n + 1);
    } catch (e) { setError(e.message); }
  }

  if (!on) return null;
  const box = (title, text, action) => <Alert className={`opencode-setup flex flex-wrap items-center gap-2 ${className}`} role="status">
    <div className="min-w-64 flex-1">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{text}{error && <span className="block text-destructive">{error}</span>}</AlertDescription>
    </div>
    {action}
  </Alert>;
  if (status?.state === 'missing') return box('OpenCode is not installed', <>Homebot already has OpenCode&apos;s official client, but the client only talks to a running OpenCode server. This download is that server: about 270 MB, once. It is kept in <code className="wrap-anywhere">~/.local/share/homebot/opencode</code> on this server.</>, <Button size="sm" className="max-md:h-11" onClick={setUp}>Set up OpenCode</Button>);
  if (status?.state === 'installing') return box('Setting up OpenCode', status.message, <Progress className="w-full" value={status.progress} aria-label="Download"/>);
  if (status?.state === 'failed') return box('OpenCode did not start', status.message, <Button size="sm" className="max-md:h-11" onClick={setUp}>Try again</Button>);
  if (empty) return box('No model provider yet', 'OpenCode needs a provider and its key before it can answer. Add one in the provider settings.',
    onCustomize && <Button size="sm" variant="outline" className="max-md:h-11" onClick={() => onCustomize('providers')}>Provider settings</Button>);
  return null;
}
