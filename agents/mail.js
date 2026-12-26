// Mail through the SMTP server named in .env. Without one there is no mailer, and links are passed on by hand.
import nodemailer from 'nodemailer';

// Built from the address's parts, never handed over whole: its query could name another way of sending, such as a program.
export function mailOptions(url) {
  const at = new URL(url);
  if (!['smtp:', 'smtps:'].includes(at.protocol) || !at.hostname) throw new Error('SMTP_URL starts with smtp:// or smtps://.');
  // a link in a mail opens an account: never sent in the clear, except to this machine. ?requireTLS=false in the address says otherwise.
  const host = at.hostname.replace(/^\[|\]$/g, '');
  const local = ['localhost', '127.0.0.1', '::1'].includes(host);
  return {
    host,
    ...(at.port ? { port: Number(at.port) } : {}),
    secure: at.protocol === 'smtps:',
    ...(at.username ? { auth: { user: decodeURIComponent(at.username), pass: decodeURIComponent(at.password) } } : {}),
    requireTLS: !local && at.searchParams.get('requireTLS') !== 'false',
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  };
}

export function createMail({ url, from } = {}) {
  if (!url) return null;
  const transport = nodemailer.createTransport(mailOptions(url));
  const sender = from || decodeURIComponent(new URL(url).username);
  // the address as an object, so it is one recipient whatever it contains
  return ({ to, subject, text }) => transport.sendMail({ from: sender, to: { name: '', address: to }, subject, text });
}

// the organisation's secret SMTP_URL, when .env has none
export async function storedMail(db, secrets, from) {
  const [org] = await db.query('select org_id from homebot_first_owner()');
  if (!org) return null;
  return createMail({ url: await secrets.get(org.org_id, { kind: 'org', owner: org.org_id, name: 'SMTP_URL' }), from });
}

// where links point: the configured address (the first of HOMEBOT_SITES), never anything a request says
export function siteAddress(value) {
  const first = String(value || 'https://homebot.local:18443').split(',')[0].trim();
  return new URL(first.includes('://') ? first : `https://${first}`).origin;
}
