'use client';

// What the boundaries inside the frame (./ui/boundary) cannot catch: it replaces the whole page.
import { Button } from '@/components/ui/button';
import { Broken } from './ui/boundary';

export default function PageError() {
  return <main className="flex h-dvh"><title>Something went wrong · Homebot</title><Broken><Button onClick={() => window.location.reload()}>Reload</Button></Broken></main>;
}
