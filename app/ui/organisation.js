'use client';

// What holds for the whole organisation: how people sign in, whose agent accounts chats use, backups, and the
// workspaces' limits. What is kept, and exports, are under Data.
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Muted, Problem, Row, Rows } from './forms';
import { useSpaces, useWhy } from './me';
import { SpaceRules } from './workspaces';
import { agentApi } from '../../lib/chat';

const Heading = ({ children }) => <h3 className="mt-3 text-sm font-semibold">{children}</h3>;

export default function Organisation({ onAsk }) {
  const [data, setData] = useState();
  const [error, setError] = useState('');
  const spaces = useSpaces(), noServer = !!useWhy('server');
  const load = useCallback(async () => {
    try {
      const [two, people, accounts, status] = await Promise.all([agentApi('two-step'), agentApi('people'), agentApi('account/agents'), noServer ? null : agentApi('status')]);
      setData({ two, accounts, without: people.people.filter((p) => !p.twoStep && !p.suspended).length, backup: status?.checks.find((c) => c.name === 'backup') });
      setError('');
    } catch (e) { setError(e.message); }
  }, [noServer]);
  useEffect(() => { load(); }, [load]);
  const set = async (path, on) => {
    setError('');
    try { await agentApi(path, { on }); await load(); } catch (e) { setError(e.message); }
  };
  if (!data) return error ? <Problem onRetry={load}>{error}</Problem> : <Rows/>;
  const { two, accounts, without, backup } = data;
  const require = () => onAsk({
    title: two.required ? 'Stop requiring two-step sign-in?' : 'Require two-step sign-in?',
    text: two.required ? 'People keep theirs on, and may turn it off.' : `${without} ${without === 1 ? 'person has' : 'people have'} none yet and must set it up before doing anything else.`,
    action: two.required ? 'Stop requiring it' : 'Require it',
    run: () => set('two-step/require', !two.required),
  });
  return <div className="organisation flex flex-col gap-2">
    <Problem onRetry={load}>{error}</Problem>
    <Heading>Sign-in</Heading>
    <Row className="flex-wrap"><div className="min-w-0 flex-1 basis-40"><div className="font-medium">{two.required ? 'Everyone must use two-step sign-in' : 'Two-step sign-in is each person’s choice'}</div>
      <div className="text-xs text-muted-foreground">{without} without it. Passwords need at least 12 characters.</div></div>
      <Button size="sm" variant="outline" onClick={require}>{two.required ? 'Stop requiring it' : 'Require it for everyone'}</Button></Row>
    <Heading>Agent accounts</Heading>
    {accounts.on ? <label className="flex items-center gap-3 text-sm"><Switch checked={accounts.allowed} onCheckedChange={(on) => set('org/personal-signin', on)}/>Let chats use each person’s own Claude or Codex sign-in</label> : null}
    {accounts.on && <Muted>Read the providers’ terms first: they may not allow it. Shared model keys go under Secrets, for the organisation or a team.</Muted>}
    {!accounts.on && <Muted>Agents use this server’s own sign-ins.</Muted>}
    <Heading>Backups</Heading>
    {backup ? <Muted>{backup.ok === false ? [`${backup.title}.`, backup.todo, backup.detail].filter(Boolean).join(' ') : backup.detail || (backup.ok ? 'The last backup is in order.' : 'Backups are not checked on this server.')}</Muted>
      : <Muted>Backups run on the server; see Status.</Muted>}
    <Muted>How long things are kept, and exports, are under Data.</Muted>
    {spaces && <><Heading>Workspaces</Heading><SpaceRules admin onAsk={onAsk}/></>}
  </div>;
}
