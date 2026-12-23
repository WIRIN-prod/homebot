'use client';

import { useEffect, useState } from 'react';
import { Eye, EyeOff, FolderKanban } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
import { Spinner } from '@/components/ui/spinner';
import { forget } from '../lib/lock';

function Secret({ id, label, hint, error, ...props }) {
  const [visible, setVisible] = useState(false);
  return <Field data-invalid={error ? true : undefined}>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <InputGroup>
      <InputGroupInput id={id} type={visible ? 'text' : 'password'} aria-invalid={error ? true : undefined} required {...props}/>
      <InputGroupAddon align="inline-end">
        <InputGroupButton size="icon-xs" aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`} onClick={() => setVisible((v) => !v)}>{visible ? <EyeOff/> : <Eye/>}</InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
    {hint && <FieldDescription>{hint}</FieldDescription>}
  </Field>;
}

// each screen: its heading, what it says under it, and its button
const SCREENS = {
  setup: ['Create the first account', 'This account is the administrator. After this, the old passphrase no longer signs in.', 'Create account'],
  login: ['Sign in to Homebot', 'Your files stay on your server', 'Sign in'],
  forgot: ['Reset your password', 'We mail you a link that works for an hour.', 'Send link'],
  invite: ['Make your account', 'You are invited to this Homebot.', 'Create account'],
  reset: ['Set a new password', 'This signs you out everywhere.', 'Save password'],
};

const post = (url, body) => call(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function call(url, options) {
  const response = await fetch(url, options);
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Homebot’s agent service did not answer. Check that it is running.');
  return result;
}

// Sign-in, the first account, and (join) what an invitation or reset link opens: /join#invite=… or /join#reset=…
export default function Login({ join = false }) {
  const [screen, setScreen] = useState(null); // null until the agent service has said
  const [mail, setMail] = useState(false);
  const [token, setToken] = useState('');
  const [form, setForm] = useState({ passphrase: '', name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const field = (name) => ({ value: form[name], onChange: (e) => setForm((f) => ({ ...f, [name]: e.target.value })) });

  useEffect(() => {
    const [, kind, value] = (join && window.location.hash.match(/^#(invite|reset)=([\w-]+)$/)) || [];
    if (kind) {
      setToken(value); setScreen(kind);
      if (kind === 'invite') post('/api/auth/invitation', { token: value }).then((r) => setForm((f) => ({ ...f, email: r.email })), (e) => setError(e.message));
      return;
    }
    call('/api/auth/state').then((r) => { setMail(r.mail); setScreen(r.setUp ? 'login' : 'setup'); }, (e) => { setError(e.message); setScreen('login'); });
  }, [join]);

  const go = (next) => { setError(''); setNote(''); setScreen(next); };

  async function submit(event) {
    event.preventDefault();
    setBusy(true); setError(''); setNote('');
    try {
      if (screen === 'forgot') {
        await post('/api/auth/forgot', { email: form.email });
        setNote('If that address has an account, a link is on its way.'); setBusy(false);
      } else if (screen === 'reset') {
        await post('/api/auth/reset', { token, password: form.password });
        window.history.replaceState(null, '', '/');
        setForm((f) => ({ ...f, password: '' })); setScreen('login'); setNote('Password saved. Sign in with it.'); setBusy(false);
      } else if (screen === 'invite') {
        await post('/api/auth/join', { token, name: form.name, password: form.password });
        forget(localStorage); // what somebody else left in this browser
        window.location.replace('/');
      } else {
        await post(`/api/auth/${screen}`, form);
        if (join) window.location.replace('/'); else window.location.reload();
      }
    } catch (e) { setError(e.message); setBusy(false); }
  }

  const [title, description, action] = SCREENS[screen] || SCREENS.login;
  const choosing = screen === 'setup' || screen === 'invite' || screen === 'reset';
  const asking = screen === 'forgot' && !mail; // no mail server: only an administrator can help

  return <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-muted p-6">
    <div className="flex items-center gap-2 font-medium">
      <div className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground"><FolderKanban className="size-4"/></div>
      Homebot
    </div>
    <Card className="w-full max-w-sm">
      <CardHeader className="text-center">
        <CardTitle>{title}</CardTitle>
        <CardDescription>{asking ? 'Ask an administrator of this Homebot for a link to set a new password.' : description}</CardDescription>
      </CardHeader>
      <CardContent>
        {screen === null ? <div className="flex justify-center"><Spinner/></div> : <form onSubmit={submit}>
          <FieldGroup>
            {screen === 'setup' && <Secret id="passphrase" label="Library passphrase" hint="DOCS_PASSWORD in .env" autoComplete="off" autoFocus {...field('passphrase')}/>}
            {(screen === 'setup' || screen === 'invite') && <Field><FieldLabel htmlFor="name">Your name</FieldLabel><Input id="name" autoComplete="name" autoFocus={screen === 'invite'} {...field('name')}/></Field>}
            {screen !== 'reset' && !asking && <Field data-invalid={error ? true : undefined}>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input id="email" type="email" autoComplete="username" required readOnly={screen === 'invite'} autoFocus={screen === 'login' || screen === 'forgot'} aria-invalid={error ? true : undefined} {...field('email')}/>
            </Field>}
            {screen !== 'forgot' && <Secret id="password" label={screen === 'reset' ? 'New password' : 'Password'} error={error} autoComplete={choosing ? 'new-password' : 'current-password'} minLength={choosing ? 12 : undefined} hint={choosing ? 'At least 12 characters' : ''} {...field('password')}/>}
            {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
            {note && <Alert role="status"><AlertDescription>{note}</AlertDescription></Alert>}
            {!asking && <Button type="submit" disabled={busy}>{busy && <Spinner data-icon="inline-start"/>}{action}</Button>}
            {screen === 'login' && <Button type="button" variant="link" size="sm" onClick={() => go('forgot')}>Forgot your password?</Button>}
            {screen === 'forgot' && <Button type="button" variant="link" size="sm" onClick={() => go('login')}>Back to sign in</Button>}
            {join && (screen === 'invite' || screen === 'reset') && <Button type="button" variant="link" size="sm" onClick={() => window.location.replace('/')}>Go to Homebot</Button>}
          </FieldGroup>
        </form>}
      </CardContent>
    </Card>
  </main>;
}
