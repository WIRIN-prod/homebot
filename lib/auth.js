import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// __Host-: an app served from a name under Homebot's cannot set or replace it
export const COOKIE_NAME = '__Host-homebot_session';
const SESSION_SECONDS = 60 * 60 * 24 * 14;

function signature(expires) {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error('AUTH_SECRET is required');
  return createHmac('sha256', secret).update(expires).digest('hex');
}

export function createSession() {
  const expires = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
  const signed = `${expires}.${randomBytes(9).toString('base64url')}`; // each sign-in its own, so signing out ends that one
  return { value: `${signed}.${signature(signed)}`, maxAge: SESSION_SECONDS };
}

export function isValidSession(value) {
  if (!value || !process.env.AUTH_SECRET) return false;
  const [expires, nonce, supplied, extra] = value.split('.');
  if (!expires || !nonce || !supplied || extra !== undefined || Number(expires) < Math.floor(Date.now() / 1000)) return false;
  const expected = signature(`${expires}.${nonce}`);
  const a = Buffer.from(supplied, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function validPassword(candidate) {
  const password = process.env.DOCS_PASSWORD;
  if (!password || typeof candidate !== 'string') return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(password);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function requestIsAuthorized(request) {
  const header = request.headers.get('cookie') || '';
  const pair = header.split(';').map((item) => item.trim()).find((item) => item.startsWith(`${COOKIE_NAME}=`));
  return isValidSession(pair?.slice(COOKIE_NAME.length + 1));
}
