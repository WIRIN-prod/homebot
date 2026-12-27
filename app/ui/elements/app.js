'use client';

// An app being built in this chat: the build in plain words, then what is still missing and Open.
import { useCallback, useEffect, useState } from 'react';
import { CircleAlert, CircleCheck, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker';
import { Spinner } from '@/components/ui/spinner';
import { addresses, MissingSecrets } from '../app-forms';
import { Problem } from '../forms';
import { agentApi } from '../../../lib/chat';
import { buildWords } from '../../../lib/app-state';
import { need } from './index';

const Say = ({ state, children }) => <Marker className="app-build text-sm" role="status">
  <MarkerIcon>{state === 'running' ? <Spinner/> : state === 'ok' ? <CircleCheck className="text-success"/> : <CircleAlert className="text-destructive"/>}</MarkerIcon>
  <MarkerContent>{children}</MarkerContent></Marker>;

export function AppBuild({ data }) {
  need(typeof data.id === 'string');
  const { state, text } = buildWords(data.status, data.output);
  return <div className="flex flex-col gap-1"><Say state={state}>{text}</Say>
    {state === 'failed' && <details className="pl-6 text-xs text-muted-foreground"><summary className="cursor-pointer">What it said</summary><pre className="mt-1 max-h-40 overflow-auto font-mono whitespace-pre-wrap wrap-anywhere">{data.output}</pre></details>}</div>;
}

export function AppReady({ data }) {
  need(typeof data.id === 'string');
  const made = data.status === 'ok' && data.output?.startsWith('{');
  const [app, setApp] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => agentApi(`apps/${data.id}`).then((a) => { setApp(a); setError(''); }, (e) => setError(e.message)), [data.id]);
  useEffect(() => { if (made) load(); }, [made, load]);
  if (data.status === 'running') return <Say state="running">Waiting for your yes, then creating it.</Say>;
  if (!made) return <Say state="failed">{data.output === 'The user said no.' ? 'Not created. Say what you would like different.' : `It was not created: ${String(data.output || '').replace(/^Failed: /, '')} Ask the agent to try again.`}</Say>;
  if (!app) return error ? <Problem onRetry={load}>{error}</Problem> : <Say state="running">Getting it ready.</Say>;
  const missing = (app.secrets || []).filter((s) => !app.secretsSet.includes(s));
  return <Card size="sm" className="app-ready shadow-none" role="group" aria-label={`${app.name} is ready`}>
    <CardHeader><CardTitle>{app.name} {missing.length ? 'needs a secret first' : 'is ready'}</CardTitle></CardHeader>
    <CardContent className="flex flex-col gap-2 text-sm">
      {app.description && <p className="text-muted-foreground">{app.description}</p>}
      {missing.length > 0 && <MissingSecrets app={app} missing={missing} onSaved={load}/>}
      <Problem onRetry={load}>{error}</Problem>
    </CardContent>
    <CardFooter className="flex-wrap gap-2">
      {app.ui && !missing.length && <Button size="sm" className="app-open" nativeButton={false} render={<a href={addresses(app).port} target="_blank" rel="noopener noreferrer"/>}>Open<ExternalLink data-icon="inline-end"/></Button>}
      <Button size="sm" variant="ghost" nativeButton={false} render={<a href={`/?app=${encodeURIComponent(data.id)}`}/>}>See how it works</Button>
    </CardFooter>
  </Card>;
}
