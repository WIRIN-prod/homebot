// Who a request is from, as told between Homebot's own parts. The agent service knows the sessions (agents/auth.js);
// Caddy asks it (/auth) and passes its signed answer on to the reader, after deleting anything a client sent by that name.
import { createHmac, timingSafeEqual } from 'node:crypto';

// __Host-: an app served from a name under Homebot's cannot set or replace it
export const COOKIE_NAME = '__Host-homebot_session';
export const SESSION_SECONDS = 60 * 60 * 24 * 14;
export const IDENTITY_HEADER = 'x-homebot-identity';
const IDENTITY_SECONDS = 60;

const signature = (text, secret) => createHmac('sha256', secret).update(`identity\n${text}`).digest('base64url');

export function signIdentity({ user, org, id, can }, secret = process.env.AUTH_SECRET, now = Date.now()) {
  if (!secret) throw new Error('AUTH_SECRET is required');
  const text = Buffer.from(JSON.stringify({ user, org, session: id, can, expires: Math.floor(now / 1000) + IDENTITY_SECONDS })).toString('base64url');
  return `${text}.${signature(text, secret)}`;
}

// { user, org, session, can, expires }, or null for anything not signed with the key or out of date
export function readIdentity(value, secret = process.env.AUTH_SECRET, now = Date.now()) {
  if (!value || !secret) return null;
  const [text, supplied, extra] = value.split('.');
  if (!supplied || extra !== undefined) return null;
  const a = Buffer.from(supplied), b = Buffer.from(signature(text, secret));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const who = JSON.parse(Buffer.from(text, 'base64url').toString());
  return who.expires >= Math.floor(now / 1000) ? who : null;
}

export const requestIsAuthorized = (request) => !!readIdentity(request.headers.get(IDENTITY_HEADER));

// A reader route and the permission it takes (agents/permissions.js; the agent service says what the role holds).
// 'public': anyone. A route that names none cannot be made.
export function route(permission, handler) {
  if (!permission || typeof handler !== 'function') throw new Error('A route needs a permission and a handler.');
  const refuse = (status, error) => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const guarded = async (request, context) => {
    if (permission !== 'public') {
      const who = readIdentity(request.headers.get(IDENTITY_HEADER));
      if (!who) return refuse(401, 'Sign in required.');
      if (!who.can?.includes(permission)) return refuse(403, 'Your role does not allow this. Ask an administrator.');
    }
    return handler(request, context);
  };
  return Object.assign(guarded, { permission });
}
