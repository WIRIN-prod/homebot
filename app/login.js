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

// Sign-in, and on a Homebot with no account yet, the making of the first one.
export default function Login() {
  const [setUp, setSetUp] = useState(null); // null until the agent service has said
  const [form, setForm] = useState({ passphrase: '', name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const field = (name) => ({ value: form[name], onChange: (e) => setForm((f) => ({ ...f, [name]: e.target.value })) });

  async function call(url, options) {
    const response = await fetch(url, options);
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Homebot’s agent service did not answer. Check that it is running.');
    return result;
  }
  useEffect(() => { call('/api/auth/state').then((r) => setSetUp(r.setUp), (e) => { setError(e.message); setSetUp(true); }); }, []);

  async function submit(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      await call(`/api/auth/${setUp ? 'login' : 'setup'}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(form) });
      window.location.reload();
    } catch (e) { setError(e.message); setBusy(false); }
  }

  return <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-muted p-6">
    <div className="flex items-center gap-2 font-medium">
      <div className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground"><FolderKanban className="size-4"/></div>
      Homebot
    </div>
    <Card className="w-full max-w-sm">
      <CardHeader className="text-center">
        <CardTitle>{setUp === false ? 'Create the first account' : 'Sign in to Homebot'}</CardTitle>
        <CardDescription>{setUp === false ? 'This account is the administrator. After this, the old passphrase no longer signs in.' : 'Your files stay on your server'}</CardDescription>
      </CardHeader>
      <CardContent>
        {setUp === null ? <div className="flex justify-center"><Spinner/></div> : <form onSubmit={submit}>
          <FieldGroup>
            {!setUp && <Secret id="passphrase" label="Library passphrase" hint="DOCS_PASSWORD in .env" autoComplete="off" autoFocus {...field('passphrase')}/>}
            {!setUp && <Field><FieldLabel htmlFor="name">Your name</FieldLabel><Input id="name" autoComplete="name" {...field('name')}/></Field>}
            <Field data-invalid={error ? true : undefined}>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input id="email" type="email" autoComplete="username" required autoFocus={setUp} aria-invalid={error ? true : undefined} {...field('email')}/>
            </Field>
            <Secret id="password" label="Password" error={error} autoComplete={setUp ? 'current-password' : 'new-password'} minLength={setUp ? undefined : 12} hint={setUp ? '' : 'At least 12 characters'} {...field('password')}/>
            {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
            <Button type="submit" disabled={busy}>{busy && <Spinner data-icon="inline-start"/>}{setUp ? 'Sign in' : 'Create account'}</Button>
          </FieldGroup>
        </form>}
      </CardContent>
    </Card>
  </main>;
}
