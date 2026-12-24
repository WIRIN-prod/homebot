'use client';

// Your own Claude, Codex and OpenCode accounts, signed in by the agent's own program in your workspace.
import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Problem, Row } from './forms';
import { useWhy } from './me';
import { agentApi, PROVIDERS } from '../../lib/chat';

const linked = (text) => text.split(/(https:\/\/[^\s"'<>]+)/).map((part, i) => (i % 2
  ? <a key={i} className="text-link underline" href={part} target="_blank" rel="noreferrer">{part}</a> : part));

export default function AgentAccounts({ heading: Heading }) {
  const [data, setData] = useState(null); // null: not here, or not for you
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const notAdmin = useWhy('providers');
  const load = useCallback(async () => {
    try { const found = await agentApi('account/agents'); setData(found.on ? found : null); }
    catch (e) { if (e.status !== 403) setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const waiting = Object.values(data?.running || {}).some((s) => !s.done);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [waiting, load]);
  const act = async (path, body) => {
    setBusy(true); setError('');
    try { await agentApi(path, body); await load(); return true; }
    catch (e) { setError(e.message); return false; }
    finally { setBusy(false); }
  };

  if (!data) return error ? <Problem>{error}</Problem> : null;
  return <>
    <Heading>Agent accounts</Heading>
    <p className="text-xs text-muted-foreground">A sign-in stays in your own workspace. It is used for your chats only, never in a team workspace or for anyone else. Anthropic’s terms are against using a claude.ai plan from a product built on its Agent SDK unless Anthropic agrees, and OpenAI’s terms are unclear here. Ask before relying on it, or use an API key.</p>
    {!data.allowed && <p className="text-xs" role="note">Chats here do not use personal sign-ins. An administrator can allow them.</p>}
    <Problem>{error}</Problem>
    {['claude', 'codex'].map((agent) => {
      const run = data.running[agent], signed = data.signedIn[agent] === true, open = run && (!run.done || run.failed);
      return <Row key={agent}>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-medium">{PROVIDERS[agent]}</span>
            {signed && <Badge variant="outline">Signed in</Badge>}
            <Button size="sm" variant={signed ? 'ghost' : 'outline'} disabled={busy} aria-label={`${signed ? 'Sign out of' : 'Sign in to'} ${PROVIDERS[agent]}`} onClick={() => act(`account/agents/${signed ? 'signout' : 'signin'}`, { agent })}>{signed ? 'Sign out' : 'Sign in'}</Button>
          </div>
          {open && <>
            <pre className="max-h-40 overflow-auto rounded-md bg-muted p-2 text-xs wrap-anywhere whitespace-pre-wrap">{linked(run.output)}</pre>
            {run.failed && <Problem>The sign-in did not finish. Try again.</Problem>}
            {!run.done && <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status"><Spinner/>Waiting for you to finish signing in</p>}
            {!run.done && agent === 'claude' && <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (await act('account/agents/code', { agent, code })) setCode(''); }}>
              <Input value={code} onChange={(e) => setCode(e.target.value)} aria-label="Code from the sign-in page" placeholder="Paste the code here" autoComplete="off"/>
              <Button type="submit" size="sm" disabled={busy || !code.trim()}>Send</Button>
            </form>}
          </>}
        </div>
      </Row>;
    })}
    <p className="text-xs text-muted-foreground">OpenCode has no sign-in here: it uses an API key.</p>
    {!notAdmin && <label className="flex items-center gap-2 text-sm"><Switch checked={data.allowed} disabled={busy} onCheckedChange={(on) => act('org/personal-signin', { on })}/>Let everyone’s chats use their own sign-in</label>}
  </>;
}
