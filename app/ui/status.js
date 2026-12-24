'use client';

// How the server is doing, for administrators: each health check, and what is running now.
import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Muted, Problem, Row, Rows } from './forms';
import { agentApi } from '../../lib/chat';

const NOW = [['running', 'Agents running'], ['waiting', 'Agents waiting for someone'], ['queued', 'Messages in the queue'], ['connections', 'Database connections']];

export default function Status() {
  const [data, setData] = useState();
  const [error, setError] = useState('');
  const load = useCallback(() => agentApi('status').then((d) => { setData(d); setError(''); }, (e) => setError(e.message)), []);
  useEffect(() => { load(); const timer = setInterval(load, 30_000); return () => clearInterval(timer); }, [load]);

  if (!data) return error ? <Problem onRetry={load}>{error}</Problem> : <Rows/>;
  return <div className="flex flex-col gap-2">
    <Problem onRetry={load}>{error}</Problem>
    <Muted>{data.ready ? 'Homebot is ready.' : 'Homebot is not ready: something it needs is failing.'} Administrators are told once when a check fails, and once when it works again.</Muted>
    {data.checks.map((c) => <Row key={c.name} className="status-check">
      <div className="min-w-0 flex-1 wrap-anywhere">
        <p>{c.ok === false ? c.title : c.label}</p>
        {(c.detail || c.todo) && <p className="text-xs text-muted-foreground">{[c.detail, c.todo].filter(Boolean).join(' ')}</p>}
      </div>
      <Badge variant={c.ok === false ? 'destructive' : 'secondary'}>{c.ok === false ? 'Failing' : c.ok ? 'OK' : 'Not checked'}</Badge>
    </Row>)}
    {NOW.map(([key, label]) => <Row key={key}><span className="flex-1">{label}</span><span className="tabular-nums">{data.now[key]}</span></Row>)}
  </div>;
}
