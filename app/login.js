'use client';

import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, FolderKanban } from 'lucide-react';
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
import { Spinner } from '@/components/ui/spinner';
import { forget } from '../lib/lock';
import TwoStepSetup, { authCall } from './ui/two-step-setup';

function Secret({ id, label, hint, error, ...props }) {
  const [visible, setVisible] = useState(false);
  return <Field data-invalid={error ? true : undefined}>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <InputGroup>
      <InputGroupInput id={id} type={visible ? 'text' : 'password'} aria-describedby={error ? 'auth-error' : undefined} aria-invalid={error ? true : undefined} required {...props}/>
      <InputGroupAddon align="inline-end">
        <InputGroupButton size="icon-xs" aria-pressed={visible} aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`} onClick={() => setVisible((v) => !v)}>{visible ? <EyeOff/> : <Eye/>}</InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
    {hint && <FieldDescription>{hint}</FieldDescription>}
  </Field>;
}

// each screen: its heading, what it says under it, and its button
const SCREENS = {
  setup: ['Create the first account', 'This account is the administrator. After this, the setup passphrase no longer works.', 'Create account'],
  login: ['Sign in to Homebot', 'Your files stay on your server', 'Sign in'],
  forgot: ['Reset your password', 'We mail you a link that works for an hour.', 'Send link'],
  invite: ['Make your account', 'You are invited to this Homebot.', 'Create account'],
  reset: ['Set a new password', 'This signs you out everywhere.', 'Save password'],
  code: ['Two-step sign-in', 'Type the code from your authenticator app.', 'Verify'],
  second: ['Set up two-step sign-in', 'Your organisation requires it.', ''],
  dead: ['This link does not work', 'It works once, and only for a while. Ask whoever sent it for a new one.', 'Go to sign in'],
};
const STEPS = { code: 'code', setup: 'second' }; // what a sign-in still owes: its screen

// Sign-in, the first account, and (join) what an invitation or reset link opens: /join#invite=… or /join#reset=…
export default function Login({ join = false }) {
  const [screen, setScreen] = useState(null); // null until the agent service has said
  const [mail, setMail] = useState(false);
  const [token, setToken] = useState('');
  const [form, setForm] = useState({ passphrase: '', name: '', email: '', password: '', code: '' });
  const errorBox = useRef(null);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState(false); // the error is about what you typed: only then are the fields red
  const [round, setRound] = useState(0); // Try again, where opening the screen failed
  const [stuck, setStuck] = useState(false);
  const fail = (e) => { setError(e.message); setTyped(!!e.typed); };
  const wrong = typed ? error : '';
  useEffect(() => { if (error) errorBox.current?.focus(); }, [error]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const field = (name) => ({ value: form[name], onChange: (e) => setForm((f) => ({ ...f, [name]: e.target.value })) });

  useEffect(() => {
    const [, kind, value] = (join && window.location.hash.match(/^#(invite|reset)=([\w-]+)$/)) || [];
    if (kind) {
      setToken(value);
      if (kind !== 'invite') return setScreen(kind);
      setScreen(null);
      authCall('/api/auth/invitation', { token: value }).then((r) => { setForm((f) => ({ ...f, email: r.email })); setScreen(kind); }, (e) => { fail(e); setStuck(!e.typed); setScreen('dead'); });
      return;
    }
    authCall('/api/auth/state', undefined, 'GET').then((r) => { setMail(r.mail); setScreen(STEPS[r.step] || (r.setUp ? 'login' : 'setup')); }, (e) => { fail(e); setStuck(true); setScreen('login'); });
  }, [join, round]); // eslint-disable-line react-hooks/exhaustive-deps
  const retry = () => { setError(''); setStuck(false); setRound((n) => n + 1); };

  const go = (next) => { setError(''); setNote(''); setScreen(next); };
  const enter = () => { if (join) window.location.replace('/'); else window.location.reload(); };
  // gives up a half-finished sign-in
  const leave = () => authCall('/api/auth/logout').then(() => { setForm((f) => ({ ...f, code: '' })); go('login'); }, fail);
  const second = screen === 'code' || screen === 'second';

  async function submit(event) {
    event.preventDefault();
    setBusy(true); setError(''); setNote(''); setStuck(false);
    try {
      if (screen === 'forgot') {
        await authCall('/api/auth/forgot', { email: form.email });
        setNote('If that address has an account, a link is on its way.'); setBusy(false);
      } else if (screen === 'reset') {
        await authCall('/api/auth/reset', { token, password: form.password });
        window.history.replaceState(null, '', '/');
        setForm((f) => ({ ...f, password: '' })); setScreen('login'); setNote('Password saved. Sign in with it.'); setBusy(false);
      } else if (screen === 'invite') {
        await authCall('/api/auth/join', { token, name: form.name, password: form.password });
        forget(localStorage); // what somebody else left in this browser
        window.location.replace('/');
      } else {
        const { step } = await authCall(screen === 'code' ? '/api/auth/two-step' : `/api/auth/${screen}`, form);
        if (STEPS[step]) { setForm((f) => ({ ...f, password: '', passphrase: '' })); setScreen(STEPS[step]); setBusy(false); } else enter();
      }
    } catch (e) { fail(e); setBusy(false); }
  }

  const [title, description, action] = SCREENS[screen] || SCREENS.login;
  const choosing = screen === 'setup' || screen === 'invite' || screen === 'reset';
  const asking = screen === 'forgot' && !mail; // no mail server: only an administrator can help

  const problem = error && <Alert ref={errorBox} role="alert" tabIndex={-1} id="auth-error" variant="destructive"><AlertDescription>{error}</AlertDescription>
    {!typed && <AlertAction><Button type={stuck ? 'button' : 'submit'} size="sm" variant="outline" className="text-foreground" onClick={stuck ? retry : undefined}>Try again</Button></AlertAction>}</Alert>;

  return <main className="auth-screen flex min-h-dvh flex-col items-center justify-center gap-6 bg-muted p-6">
    {/* the screen's heading only: never the address it was opened for */}
    <title>{title.includes('Homebot') ? title : `${title} · Homebot`}</title>
    <div className="auth-brand flex items-center gap-2 font-medium">
      <div className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground"><FolderKanban className="size-4"/></div>
      Homebot
      <div className="auth-copy"><strong>Your workspace, on your server.</strong><p>Manage projects, run agents and review their work in one place.</p></div>
    </div>
    <Card className="auth-form w-full max-w-sm">
      <CardHeader className="text-center">
        <CardTitle><h1>{stuck && screen === 'dead' ? 'Make your account' : title}</h1></CardTitle>
        <CardDescription>{stuck && screen === 'dead' ? '' : asking ? 'Ask an administrator of this Homebot for a link to set a new password.' : description}</CardDescription>
      </CardHeader>
      <CardContent>
        {screen === null ? <div className="flex justify-center"><Spinner/></div> : screen === 'second' ? <div className="flex flex-col gap-3">
          <TwoStepSetup onDone={enter}/>
          {problem}
          <Button type="button" variant="link" size="sm" onClick={leave}>Sign out</Button>
        </div> : screen === 'dead' ? <div className="flex flex-col gap-3">
          {problem}
          {!stuck && <Button type="button" onClick={() => window.location.replace('/')}>{action}</Button>}
        </div> : <form onSubmit={submit}>
          <FieldGroup>
            {screen === 'setup' && <Secret id="passphrase" label="Setup passphrase" hint="The DOCS_PASSWORD value from the .env file on your server" autoComplete="off" autoFocus {...field('passphrase')}/>}
            {(screen === 'setup' || screen === 'invite') && <Field><FieldLabel htmlFor="name">Your name</FieldLabel><Input id="name" autoComplete="name" autoFocus={screen === 'invite'} {...field('name')}/></Field>}
            {screen !== 'reset' && !asking && !second && <Field data-invalid={wrong ? true : undefined}>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input id="email" type="email" autoComplete="username" required readOnly={screen === 'invite'} autoFocus={screen === 'login' || screen === 'forgot'} aria-describedby={error ? 'auth-error' : undefined} aria-invalid={wrong ? true : undefined} {...field('email')}/>
            </Field>}
            {screen === 'code' && <Field data-invalid={wrong ? true : undefined}>
              <FieldLabel htmlFor="code">Code</FieldLabel>
              <Input id="code" autoComplete="one-time-code" required autoFocus aria-describedby={error ? 'auth-error' : undefined} aria-invalid={wrong ? true : undefined} {...field('code')}/>
              <FieldDescription>Or one of your recovery codes.</FieldDescription>
            </Field>}
            {screen !== 'forgot' && !second && <Secret id="password" label={screen === 'reset' ? 'New password' : 'Password'} error={wrong} autoComplete={choosing ? 'new-password' : 'current-password'} minLength={choosing ? 12 : undefined} hint={choosing ? 'At least 12 characters' : ''} {...field('password')}/>}
            {problem}
            {note && <Alert role="status"><AlertDescription>{note}</AlertDescription></Alert>}
            {!asking && <Button busy={busy} type="submit" disabled={busy}>{action}</Button>}
            {screen === 'login' && <Button type="button" variant="link" size="sm" onClick={() => go('forgot')}>Forgot your password?</Button>}
            {screen === 'forgot' && <Button type="button" variant="link" size="sm" onClick={() => go('login')}>Back to sign in</Button>}
            {screen === 'code' && <Button type="button" variant="link" size="sm" onClick={leave}>Back to sign in</Button>}
            {join && (screen === 'invite' || screen === 'reset') && <Button type="button" variant="link" size="sm" onClick={() => window.location.replace('/')}>Go to Homebot</Button>}
          </FieldGroup>
        </form>}
      </CardContent>
    </Card>
  </main>;
}
