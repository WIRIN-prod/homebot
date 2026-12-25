// One-time sign-in to a remote MCP server that uses OAuth, for apps that run without you.
//   node scripts/mcp-login.mjs start  <mcp-url> <secret-name>   prints a link to open and sign in at
//   node scripts/mcp-login.mjs finish <secret-name> "<address you land on>"
// The refresh token goes straight into the Prefect secret <secret-name>; it is never printed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApps } from '../agents/apps.js';

const REDIRECT = 'http://localhost:8765/callback'; // nothing listens there: the address bar is how the code comes back
const [, , step, a, b, c] = process.argv;
const stateDir = path.join(os.homedir(), '.config', 'homebot', 'mcp-login'); // private: it holds the sign-in's verifier
const stateFile = (name) => path.join(stateDir, `${name}.json`);
// What the server sends must not drive the terminal.
process.on('uncaughtException', (err) => { console.error(String(err.message).replace(/[\p{Cc}\p{Cf}]/gu, ' ')); process.exit(1); });
const b64 = (buf) => buf.toString('base64url');
// Codes and tokens travel to these addresses: https only, and never on to wherever they point next.
const https = (address, what) => { const u = new URL(address); if (u.protocol !== 'https:') throw new Error(`The ${what} address is not https.`); return u; };
const json = async (url, init) => { const r = await fetch(url, { ...init, redirect: 'error' }); const t = await r.text(); if (!r.ok) throw new Error(`${url}: ${r.status} ${t.slice(0, 300)}`); return JSON.parse(t); };

if (step === 'start') {
  const url = https(a, 'MCP server');
  const meta = await json(`${url.origin}/.well-known/oauth-authorization-server`);
  https(meta.token_endpoint, 'token');
  const client = await json(https(meta.registration_endpoint, 'registration').href, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Homebot app', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) });
  const verifier = b64(crypto.randomBytes(32)), state = b64(crypto.randomBytes(12));
  const signIn = https(meta.authorization_endpoint, 'sign-in');
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(stateFile(b), JSON.stringify({ meta, client_id: client.client_id, verifier, state, resource: a }), { mode: 0o600 });
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, state, code_challenge: b64(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', resource: a })) signIn.searchParams.set(k, v);
  console.log(`Open this, sign in, then copy the address you end up on (the page itself will not load):\n${signIn.href}`);
} else if (step === 'finish') {
  const saved = JSON.parse(fs.readFileSync(stateFile(a), 'utf8'));
  const back = new URL(b);
  if (back.searchParams.get('state') !== saved.state) throw new Error('That address belongs to a different sign-in. Run start again.');
  const code = back.searchParams.get('code');
  if (!code) throw new Error(`No code in that address: ${back.searchParams.get('error_description') || back.searchParams.get('error') || 'sign-in did not finish'}`);
  const tok = await json(https(saved.meta.token_endpoint, 'token').href, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: saved.client_id, code_verifier: saved.verifier, resource: saved.resource }) });
  if (!tok.refresh_token) throw new Error('The server gave no refresh token, so an unattended app cannot stay signed in.');
  await createApps().setSecret(a, JSON.stringify({ client_id: saved.client_id, token_endpoint: saved.meta.token_endpoint, refresh_token: tok.refresh_token, resource: saved.resource }));
  fs.rmSync(stateFile(a), { force: true });
  console.log(`Signed in. Stored as the secret “${a}” (access token lasts ${Number(tok.expires_in) || '?'} s; the app renews it).`);
} else { console.log('Usage: start <mcp-url> <secret-name> | finish <secret-name> "<address>"'); process.exit(1); }
