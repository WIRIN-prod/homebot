'use client';

// Adding Homebot to an authenticator app, and the recovery codes that come with it. Used on the sign-in screen, when the
// organisation requires two-step, and in the settings.
import { said } from '@/lib/said';
import { useEffect, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import qrcode from 'qrcode-generator';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

export async function authCall(url, body, method = 'POST') {
  const response = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) })
    .catch(() => { throw new Error('Can’t reach Homebot. Check your connection.'); });
  const result = await response.json().catch(() => ({}));
  // typed: the server read what was sent and refused it, so it is not the server or the way to it that failed
  if (!response.ok) throw Object.assign(new Error(said(result, 'Homebot’s agent service did not answer. Check that it is running.')), { typed: response.status < 500 && response.status !== 429 });
  return result;
}

const qrImage = (text) => {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createDataURL(5, 20); // black on white in either theme, as cameras expect
};

export function RecoveryCodes({ codes, onDone }) {
  const [copied, setCopied] = useState(false);
  return <div className="flex flex-col gap-3">
    <p className="text-sm">Save these recovery codes somewhere safe. Each signs you in once if you lose your phone, and they are not shown again.</p>
    <ul aria-label="Recovery codes" className="grid grid-cols-1 gap-1 rounded-lg border bg-muted p-3 text-center font-mono text-sm select-all sm:grid-cols-2">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
    <Button type="button" variant="outline" onClick={() => navigator.clipboard.writeText(codes.join('\n')).then(() => setCopied(true), () => {})}><Copy data-icon="inline-start"/>{copied ? 'Copied' : 'Copy'}</Button>
    <Button type="button" onClick={onDone}>I have saved them</Button>
  </div>;
}

export default function TwoStepSetup({ onDone }) {
  const [key, setKey] = useState(null); // { secret, uri }
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const asked = useRef(false); // asking twice would replace the key that is on screen
  const start = () => { setError(''); authCall('/api/auth/two-step/start').then(setKey, (e) => setError(e.message)); };
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    start();
  }, []);

  async function submit(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try { setCodes((await authCall('/api/auth/two-step/confirm', { code })).codes); } catch (e) { setError(e.message); }
    setBusy(false);
  }

  if (codes) return <RecoveryCodes codes={codes} onDone={onDone}/>;
  const problem = error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>;
  if (!key) return problem ? <div className="flex flex-col gap-3">{problem}<Button type="button" variant="outline" onClick={start}>Try again</Button></div> : <div className="flex justify-center"><Spinner/></div>;
  return <form onSubmit={submit}>
    <FieldGroup className="gap-3">
      <p className="text-sm">Scan this with an authenticator app, then type the code it shows.</p>
      <img src={qrImage(key.uri)} alt="QR code for your authenticator app" className="mx-auto size-48 rounded-lg"/>
      <Field>
        <FieldLabel htmlFor="two-step-key">Or type this key into the app</FieldLabel>
        <Input id="two-step-key" readOnly className="font-mono" value={key.secret.match(/.{1,4}/g).join(' ')} onFocus={(e) => e.target.select()}/>
      </Field>
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor="two-step-code">Code from the app</FieldLabel>
        <Input id="two-step-code" inputMode="numeric" autoComplete="one-time-code" required aria-invalid={error ? true : undefined} value={code} onChange={(e) => setCode(e.target.value)}/>
        <FieldDescription>6 digits</FieldDescription>
      </Field>
      {problem}
      <Button busy={busy} type="submit" disabled={busy}>Turn on</Button>
    </FieldGroup>
  </form>;
}
