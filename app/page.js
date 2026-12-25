import { headers } from 'next/headers';
import { IDENTITY_HEADER, readIdentity } from '../lib/auth';
import Shell from './ui/shell';
import Login from './login';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const signedIn = readIdentity((await headers()).get(IDENTITY_HEADER));
  return signedIn ? <Shell user={signedIn.user} hostRoot={process.env.HOST_DOCS_ROOT || '/home/w1'} home={process.env.AGENT_HOME || ''} /> : <Login />;
}
